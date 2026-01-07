import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions';
import { SYSTEM_CONFIG } from '../config/system';
import { redis } from '../redis/client'; // Import Redis

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const COMMISSION_RATE = SYSTEM_CONFIG.FEES.COMMISSION_RATE;
// const SETTLEMENT_CHUNK_SIZE = SYSTEM_CONFIG.TIMEOUTS.SETTLEMENT_CHUNK_SIZE;
const TREASURY_USER_ID = SYSTEM_CONFIG.FEES.TREASURY_USER_ID;


function resolveBalance(userData: admin.firestore.DocumentData, mode: 'REAL' | 'VIRTUAL') {
  const candidates = mode === 'REAL'
    ? ['balanceMicro', 'balance', 'main_balance']
    : ['virtualBalanceMicro', 'virtual_balance'];

  let current = 0;
  for (const field of candidates) {
    if (typeof userData[field] === 'number') {
      current = userData[field];
      break;
    }
  }

  return { fields: candidates, current };
}


/**
 * Core settlement logic shared by manual and automatic triggers
 */
export async function settleEventInternal(
  eventId: string, 
  winner: 'home' | 'away' | 'draw',
  isAuto: boolean = false,
  options: { bypassAiCheck?: boolean } = {}
) {
  logger.info('settleInternal:start', { eventId, winner, isAuto, options });

  // 🚨 CRITICAL FIX: FREEZE MARKET IMMEDIATELY & PREVENT DOUBLE SETTLEMENT
  // Use a transaction to ensure atomic check-and-set of the status.
  try {
    await db.runTransaction(async (t) => {
      const ref = db.collection('events').doc(eventId);
      const doc = await t.get(ref);
      
      if (!doc.exists) {
        throw new Error(`Event ${eventId} not found`);
      }
      
      const data = doc.data();
      // If already settled or currently settling, abort.
      // FIX: Include 'COMPLETED' in the check to prevent re-settlement after completion.
      // RELAXED: Allow 'SETTLING' to allow retries if the process crashed.
      // We rely on transactional idempotency in refundUnmatchedBets and processFills.
      if (data?.status === 'SETTLED' || data?.status === 'COMPLETED') {
        throw new Error('EVENT_ALREADY_SETTLED_OR_SETTLING');
      }
      
      t.update(ref, {
        marketClosed: true,
        status: 'SETTLING', // Intermediate status
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      
      // AUDIT LOG
      const auditRef = db.collection('debug_audit').doc();
      t.set(auditRef, {
          type: 'SETTLEMENT_START',
          eventId,
          timestamp: admin.firestore.FieldValue.serverTimestamp()
      });
    });
  } catch (e: any) {
    if (e.message === 'EVENT_ALREADY_SETTLED_OR_SETTLING') {
      logger.info('settleInternal:ALREADY_PROCESSING', { eventId });
      await db.collection('debug_audit').add({
          type: 'SETTLEMENT_BLOCKED',
          eventId,
          reason: 'ALREADY_PROCESSING',
          timestamp: admin.firestore.FieldValue.serverTimestamp()
      });
      return { success: true, message: 'Event already settled or processing' };
    }
    throw e;
  }
  
  // Clean up Redis keys NOW (Before processing refunds)
  // This ensures cancelBetV2 (which relies on Redis) fails immediately if attempted during settlement.
  await cleanupEventRedis(eventId);
  logger.info('settleInternal:MARKET_FROZEN', { eventId });

  // 0. VERIFICACIÓN DE SEGURIDAD (Solo para liquidación automática)
  if (isAuto && !options.bypassAiCheck) {
    const settingsDoc = await db.collection('settings').doc('system').get();
    const aiEnabled = settingsDoc.data()?.aiVerificationEnabled ?? false;

    if (aiEnabled) {
      const eventDoc = await db.collection('events').doc(eventId).get();
      const eventData = eventDoc.data();
      
      // Si no tiene datos de verificación o verified es falso, ABORTAR.
      if (!eventData?.verificationData?.verified) {
        const errorMsg = `⛔ Liquidación automática abortada: Evento ${eventId} no verificado por IA.`;
        logger.error(errorMsg);
        throw new Error(errorMsg);
      }
      
      logger.info(`✅ Verificación IA confirmada para evento ${eventId}`);
    }
  }

  // Obtener todos los fills pendientes
  // FASE 2: Implementación de Paginación/Loop para evitar OOM (Out of Memory)
  // En lugar de cargar TODOS los fills en memoria, cargamos y procesamos en bucles hasta que no queden más.
  
  let hasMoreFills = true;
  let totalSettled = 0;
  let totalPayoutsMicro = 0;
  const BATCH_LIMIT = 500; // Límite seguro por iteración de lectura

  while (hasMoreFills) {
    // 1. Leer un lote de fills pendientes
    const fillsSnap = await db.collection('fills')
      .where('eventId', '==', eventId)
      .where('status', '==', 'open')
      .limit(BATCH_LIMIT)
      .get();

    logger.info('settleInternal:fillsQuery', { eventId, count: fillsSnap.size, empty: fillsSnap.empty });

    if (fillsSnap.empty) {
      hasMoreFills = false;
      break;
    }

    const fills = fillsSnap.docs.map(d => ({ id: d.id, ...d.data() as any }));

    // =================================================================================
    // FASE 3: SETTLEMENT (SYNCHRONOUS - RESTORED)
    // =================================================================================
    
    const chunk = fills; // Alias for compatibility with existing logic

      // Acumular deltas por usuario y modo (REAL/VIRTUAL)
      const deltas: Record<string, Record<'REAL' | 'VIRTUAL', number>> = {};
      const userIds = new Set<string>();

    // Identificar todos los usuarios involucrados en este chunk
    for (const fill of chunk) {
      if (fill.makerUserId) userIds.add(fill.makerUserId);
      if (fill.takerUserId) userIds.add(fill.takerUserId);
      // COMPATIBILIDAD: Asegurar que leemos usuarios si están en campos legacy/alternativos
      if (fill.sideBackUserId) userIds.add(fill.sideBackUserId);
      if (fill.sideLayUserId) userIds.add(fill.sideLayUserId);
    }
    if (TREASURY_USER_ID) userIds.add(TREASURY_USER_ID);

    await db.runTransaction(async (txn) => {
      // 1. LEER todos los usuarios primero (Read-Before-Write rule)
      const userDocs: Record<string, admin.firestore.DocumentSnapshot> = {};
      for (const uid of Array.from(userIds)) {
        if (!uid) continue; // Skip empty IDs
        const ref = db.collection('users').doc(uid);
        userDocs[uid] = await txn.get(ref);
      }

      // 1.5 LEER todos los fills frescos primero (Read-Before-Write rule)
      const freshFills: Record<string, admin.firestore.DocumentSnapshot> = {};
      for (const fill of chunk) {
          const freshFillRef = db.collection('fills').doc(fill.id);
          freshFills[fill.id] = await txn.get(freshFillRef);
      }

      for (const fill of chunk) {
        // 🛡️ IDEMPOTENCY CHECK (VULNERABILITY #3 FIX)
        // Verificar que el fill siga abierto dentro de la transacción
        const freshFillSnap = freshFills[fill.id];
        
        if (!freshFillSnap.exists || freshFillSnap.data()?.status !== 'open') {
            logger.warn(`⚠️ Settlement skipped for fill ${fill.id}: Already processed or invalid status.`);
            continue;
        }

        // COMPATIBILIDAD: Mapear campos nuevos (acceptBetV2) a viejos
        const matchedStakeMicro = fill.matchedStakeMicro || fill.stakeMicro || 0;
        
        // 🔒 STRICT MODE V2: No fallbacks. makerUserId must be present.
        let makerUserId = fill.makerUserId;
        let takerUserId = fill.takerUserId || fill.sideLayUserId;
        let currentMakerSide = fill.makerSide || 'BACK';

        // COMPATIBILIDAD LEGACY: Si no hay makerUserId pero hay sideBack/sideLay
        if (!makerUserId && fill.sideBackUserId && fill.sideLayUserId) {
            makerUserId = fill.sideBackUserId;
            takerUserId = fill.sideLayUserId;
            currentMakerSide = 'BACK'; // Forzamos BACK para que backUserId sea makerUserId (sideBack)
        }
        
        // Si faltan datos críticos, loguear error crítico y saltar para no corromper el settlement
        if (!makerUserId || !takerUserId) {
          logger.error('settleInternal:CRITICAL_MISSING_USER', { 
            fillId: fill.id, 
            makerUserId, 
            takerUserId,
            fill 
          });
          
          // 💀 DEAD LETTER QUEUE: Mover a colección de fallos para revisión manual
          const failedRef = db.collection('failed_settlements').doc(fill.id);
          txn.set(failedRef, {
            fillId: fill.id,
            eventId,
            reason: 'Missing makerUserId or takerUserId',
            fillData: fill,
            failedAt: admin.firestore.FieldValue.serverTimestamp()
          });
          
          // Marcar fill como 'failed_settlement' para que no se reintente infinitamente
          const fillRef = db.collection('fills').doc(fill.id);
          txn.update(fillRef, { 
            status: 'failed_settlement',
            settlementError: 'Missing User IDs'
          });

          continue;
        }

        // Validar existencia de usuarios en snapshot
        if (!userDocs[makerUserId]?.exists || !userDocs[takerUserId]?.exists) {
           logger.error('settleInternal:USER_NOT_FOUND_IN_DB', { fillId: fill.id, makerUserId, takerUserId });
           
           // 💀 DEAD LETTER QUEUE
           const failedRef = db.collection('failed_settlements').doc(fill.id);
           txn.set(failedRef, {
             fillId: fill.id,
             eventId,
             reason: 'User document not found in DB',
             makerExists: userDocs[makerUserId]?.exists,
             takerExists: userDocs[takerUserId]?.exists,
             failedAt: admin.firestore.FieldValue.serverTimestamp()
           });

           const fillRef = db.collection('fills').doc(fill.id);
           txn.update(fillRef, { 
             status: 'failed_settlement',
             settlementError: 'User Not Found'
           });
           
           continue;
        }

        const {
          odds,
          selection,
          mode
        } = fill;
        
        // Usar el makerSide calculado arriba (puede ser forzado por compatibilidad)
        const makerSide = currentMakerSide;

        // Determinar ganador
        const isBackWinner = selection === winner;
        const backUserId = makerSide === 'BACK' ? makerUserId : takerUserId;
        const layUserId = makerSide === 'BACK' ? takerUserId : makerUserId;

        const winnerUserId = isBackWinner ? backUserId : layUserId;
        const loserUserId = isBackWinner ? layUserId : backUserId;

        // Calcular payout (CORREGIDO: Lógica asimétrica para Back vs Lay)
        const liabilityMicro = Math.round(matchedStakeMicro * (odds - 1));
        
        let grossWinMicro = 0;      // Ganancia bruta (lo que ganó del otro)
        let returnStakeMicro = 0;   // Devolución de su propio riesgo (Stake para Back, Liability para Lay)

        if (isBackWinner) {
          // Gana BACK: Recupera su Stake + Gana la Liability del Lay
          returnStakeMicro = matchedStakeMicro;
          grossWinMicro = liabilityMicro;
        } else {
          // Gana LAY: Recupera su Liability + Gana el Stake del Back
          returnStakeMicro = liabilityMicro;
          grossWinMicro = matchedStakeMicro;
        }

        const commissionMicro = Math.round(grossWinMicro * COMMISSION_RATE);
        const netWinMicro = grossWinMicro - commissionMicro;
        const totalPayoutMicro = returnStakeMicro + netWinMicro;

        // Inicializar deltas
        if (!deltas[winnerUserId]) deltas[winnerUserId] = { REAL: 0, VIRTUAL: 0 };
        if (!deltas[loserUserId]) deltas[loserUserId] = { REAL: 0, VIRTUAL: 0 };

        // CORRECCIÓN: Normalizar mode a mayúsculas para coincidir con las claves de deltas
        const modeKey = (mode || 'REAL').toUpperCase() as 'REAL' | 'VIRTUAL';

        // Asignar pago al ganador
        if (deltas[winnerUserId][modeKey] !== undefined) {
          deltas[winnerUserId][modeKey] += totalPayoutMicro;
        } else {
          // Fallback por seguridad
          logger.warn(`Modo desconocido: ${mode}, usando REAL por defecto`);
          deltas[winnerUserId]['REAL'] += totalPayoutMicro;
        }

        totalPayoutsMicro += netWinMicro;

        // 💰 ASIGNAR COMISIÓN AL TREASURY (INSTANTÁNEO)
        // Se acumula en deltas y se aplica en la misma transacción (Atomicidad Bancaria)
        if (TREASURY_USER_ID) {
            if (!deltas[TREASURY_USER_ID]) deltas[TREASURY_USER_ID] = { REAL: 0, VIRTUAL: 0 };
            deltas[TREASURY_USER_ID][modeKey] += commissionMicro;
        } else {
            logger.error('settleInternal:TREASURY_ID_MISSING', { fillId: fill.id, commissionMicro });
        }

        // Registrar comisión en ledger
        const commLedgerRef = db.collection('commissionLedger').doc();
        txn.set(commLedgerRef, {
          id: commLedgerRef.id,
          fromEvent: eventId,
          toTreasury: TREASURY_USER_ID,
          amountMicro: commissionMicro,
          currency: modeKey === 'REAL' ? 'USDT' : 'vUSDT',
          commissionRate: COMMISSION_RATE,
          grossWinMicro,
          fillId: fill.id,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          description: 'Comisión por settlement (Instant)'
        });

        // Actualizar fill a settled
        const fillRef = db.collection('fills').doc(fill.id);
        txn.update(fillRef, {
          status: 'settled',
          settledAt: admin.firestore.FieldValue.serverTimestamp(),
          winner: winnerUserId,
          loser: loserUserId,
          grossWinMicro,
          commissionMicro,
          netWinMicro
        });

        // Registrar en ledger para auditoría
        const ledgerRef = db.collection('ledger').doc();
        txn.set(ledgerRef, {
          id: ledgerRef.id,
          userId: winnerUserId,
          type: 'settlement_payout',
          amountMicro: totalPayoutMicro, // FIX: Log full payout (Stake + Profit)
          mode,
          fillId: fill.id,
          eventId,
          outcome: winner,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          description: `Payout por settlement (${winner})`
        });

        // 5. ACTUALIZAR ESTADO DE LAS APUESTAS ORIGINALES (BETS)
        // Esto es crucial para que el frontend muestre "GANADA/PERDIDA" en lugar de "matched"
        // CORRECCIÓN: Usar los nombres de campo correctos (makerBetId, takerBetId)
        // El sistema V2 usa makerBetId y takerBetId
        const betMakerId = fill.makerBetId || fill.betId_maker || fill.betBackId;
        const betTakerId = fill.takerBetId || fill.betId_taker || fill.betLayId;

        // Calcular resultados para Maker y Taker
        let makerResult: 'won' | 'lost';
        let makerProfit = 0;
        let makerPayout = 0;

        let takerResult: 'won' | 'lost';
        let takerProfit = 0;
        let takerPayout = 0;

        if (isBackWinner) {
            // Back wins
            if (makerSide === 'BACK') {
                makerResult = 'won';
                makerProfit = netWinMicro; 
                makerPayout = matchedStakeMicro + netWinMicro;
                
                takerResult = 'lost';
                takerProfit = -liabilityMicro;
                takerPayout = 0;
            } else { // Maker is LAY
                makerResult = 'lost';
                makerProfit = -liabilityMicro;
                makerPayout = 0;

                takerResult = 'won';
                takerProfit = netWinMicro;
                takerPayout = matchedStakeMicro + netWinMicro;
            }
        } else {
            // Lay wins
            if (makerSide === 'BACK') {
                makerResult = 'lost';
                makerProfit = -matchedStakeMicro;
                makerPayout = 0;

                takerResult = 'won';
                takerProfit = netWinMicro; 
                takerPayout = liabilityMicro + netWinMicro;
            } else { // Maker is LAY
                makerResult = 'won';
                makerProfit = netWinMicro;
                makerPayout = liabilityMicro + netWinMicro;

                takerResult = 'lost';
                takerProfit = -matchedStakeMicro;
                takerPayout = 0;
            }
        }

        if (betMakerId) {
          const betRef = db.collection('bets').doc(betMakerId);
          txn.update(betRef, { 
            status: 'settled', 
            eventResult: winner,
            result: makerResult,
            settledAt: admin.firestore.FieldValue.serverTimestamp(),
            profitMicro: admin.firestore.FieldValue.increment(makerProfit),
            payoutMicro: admin.firestore.FieldValue.increment(makerPayout)
          });
        }
        if (betTakerId) {
          const betRef = db.collection('bets').doc(betTakerId);
          txn.update(betRef, { 
            status: 'settled', 
            eventResult: winner,
            result: takerResult,
            settledAt: admin.firestore.FieldValue.serverTimestamp(),
            profitMicro: admin.firestore.FieldValue.increment(takerProfit),
            payoutMicro: admin.firestore.FieldValue.increment(takerPayout)
          });
        }
      }

      // Aplicar deltas acumulados a usuarios
      for (const [userId, byMode] of Object.entries(deltas)) {
        const userSnap = userDocs[userId];
        const userRef = db.collection('users').doc(userId);

        if (!userSnap || !userSnap.exists) {
          if (userId === TREASURY_USER_ID) {
              // Auto-create Treasury User if missing
              logger.info('settleInternal:CreatingTreasuryUser', { userId });
              txn.set(userRef, {
                  id: userId,
                  username: 'Treasury',
                  email: 'treasury@fairmatch.io',
                  role: 'admin',
                  balanceMicro: byMode.REAL || 0,
                  virtualBalanceMicro: byMode.VIRTUAL || 0,
                  virtualBalance: (byMode.VIRTUAL || 0) / 1000000,
                  treasuryEarnedUSDT: (byMode.REAL || 0) / 1000000,
                  treasuryEarnedUSDTMicro: byMode.REAL || 0,
                  treasuryEarnedVUSDT: (byMode.VIRTUAL || 0) / 1000000,
                  treasuryEarnedVUSDTMicro: byMode.VIRTUAL || 0,
                  createdAt: admin.firestore.FieldValue.serverTimestamp(),
                  updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
              continue; // Skip the update loop since we just set it
          }
          logger.warn('settleInternal:userNotFound', { userId, eventId });
          continue;
        }

        const userData = userSnap.data()!;

        for (const mode of ['REAL', 'VIRTUAL'] as const) {
          const delta = byMode[mode];
          if (!delta) continue;

          const { fields } = resolveBalance(userData, mode);
          
          // Prepare updates
          const updates: Record<string, admin.firestore.FieldValue> = {};
          for (const field of fields) {
              updates[field] = admin.firestore.FieldValue.increment(delta);
          }
          
          // FIX: Sync legacy macro field 'virtualBalance'
          if (mode === 'VIRTUAL') {
              updates['virtualBalance'] = admin.firestore.FieldValue.increment(delta / 1000000);
          }

          // 💰 TREASURY SPECIFIC UPDATES
          if (userId === TREASURY_USER_ID) {
              if (mode === 'REAL') {
                  // Update Treasury Earnings for USDT (Macro & Micro)
                  updates['treasuryEarnedUSDT'] = admin.firestore.FieldValue.increment(delta / 1000000);
                  updates['treasuryEarnedUSDTMicro'] = admin.firestore.FieldValue.increment(delta);
              } else {
                  // Update Treasury Earnings for vUSDT (Macro & Micro)
                  updates['treasuryEarnedVUSDT'] = admin.firestore.FieldValue.increment(delta / 1000000);
                  updates['treasuryEarnedVUSDTMicro'] = admin.firestore.FieldValue.increment(delta);
              }
          }
          
          updates.updatedAt = admin.firestore.FieldValue.serverTimestamp();
          txn.update(userRef, updates);
        }
      }
    });

    // 🚀 SYNC REDIS BALANCES (Best Effort)
    const pipeline = redis.pipeline();
    for (const [userId, byMode] of Object.entries(deltas)) {
        if (byMode.REAL !== 0) {
            pipeline.incrby(`user:${userId}:balance:real`, byMode.REAL);
        }
        if (byMode.VIRTUAL !== 0) {
            pipeline.incrby(`user:${userId}:balance:virtual`, byMode.VIRTUAL);
        }
    }
    await pipeline.exec();

    totalSettled += chunk.length;
    
    // Verificar si necesitamos otra iteración del while loop
    if (fills.length < BATCH_LIMIT) {
        hasMoreFills = false;
    }
  } // Fin del while loop principal

  // Marcar evento como cerrado/settled SOLO si ya no quedan fills pendientes
  // Verificación final de seguridad
  const remainingFills = await db.collection('fills')
    .where('eventId', '==', eventId)
    .where('status', '==', 'open')
    .limit(1)
    .get();

  if (!remainingFills.empty) {
      logger.warn(`⚠️ Evento ${eventId} parcialmente liquidado. Quedan fills pendientes. No se marcará como COMPLETED.`);
      return {
        settledFills: totalSettled,
        totalPayouts: totalPayoutsMicro,
        partial: true
      };
  }

  // 🆕 REFUND UNMATCHED BETS (Refund remaining stakes for open bets)
  await refundUnmatchedBets(eventId);

  await db.collection('events').doc(eventId).update({
    status: 'COMPLETED',
    marketClosed: true,
    winner,
    settledAt: admin.firestore.FieldValue.serverTimestamp()
  });

  // LOG PARA DASHBOARD
  await db.collection('settlementLogs').add({
    eventId,
    winner,
    settledFills: totalSettled,
    totalPayoutsMicro,
    timestamp: admin.firestore.FieldValue.serverTimestamp(),
    status: 'success',
    autoSettled: isAuto
  });

  // Redis cleanup moved to start of function (Critical Fix)
  // await cleanupEventRedis(eventId);

  return {
    settledFills: totalSettled,
    totalPayouts: totalPayoutsMicro
  };
}

/**
 * Refunds any unmatched stake for bets that are still 'open' (or partially filled) when the event is settled.
 */
async function refundUnmatchedBets(eventId: string) {
    logger.info(`refundUnmatchedBets: Starting for event ${eventId}`);
    const BATCH_SIZE = 100; // Reduced for transaction safety limits
    let totalRefunded = 0;

    while (true) {
        // Query bets that might have remaining stake.
        // We filter by remainingMicro > 0 to avoid infinite loops and process only what's needed.
        // This requires a composite index on [eventId, remainingMicro] or [eventId, status, remainingMicro].
        const betsSnap = await db.collection('bets')
            .where('eventId', '==', eventId)
            .where('status', 'in', ['open', 'matched', 'settled'])
            .where('remainingMicro', '>', 0)
            .limit(BATCH_SIZE)
            .get();

        if (betsSnap.empty) break;

        await db.runTransaction(async (t) => {
            const refs = betsSnap.docs.map(d => d.ref);
            const snapshots = await t.getAll(...refs);
            
            const redisPipeline = redis.pipeline();
            let opCount = 0;

            for (const doc of snapshots) {
                if (!doc.exists) continue;
                const bet = doc.data()!;
                // FIX: Check both remainingMicro (V1/Core) and remainingStakeMicro (V2/Redis)
                const remaining = bet.remainingMicro !== undefined ? bet.remainingMicro : 
                                 (bet.remainingStakeMicro !== undefined ? bet.remainingStakeMicro : bet.stakeMicro);

                // CRITICAL: Check inside transaction to prevent race conditions
                if (!remaining || remaining <= 0) continue;

                // CALCULATE REFUND AMOUNT
                let refundAmount = remaining;
                if (bet.side === 'LAY' || bet.side === 'lay') {
                    // For LAY, remaining is the Stake (volume). We must refund the Liability.
                    // Liability = Stake * (Odds - 1)
                    refundAmount = Math.round(remaining * (bet.odds - 1));
                }

                const userRef = db.collection('users').doc(bet.userId);
                const mode = bet.mode || 'REAL';
                const field = mode === 'REAL' ? 'balanceMicro' : 'virtualBalanceMicro';
                
                const newStatus = bet.status === 'open' ? 'cancelled' : bet.status;

                // Update Bet
                t.update(doc.ref, {
                    status: newStatus,
                    cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
                    refundedAmount: refundAmount,
                    remainingMicro: 0, // Zero out to prevent double refunds
                    note: 'Event Settled - Unmatched Refund'
                });
                
                // Update User Balance
                t.update(userRef, {
                    [field]: admin.firestore.FieldValue.increment(refundAmount),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });

                // FIX: Sync legacy macro field 'virtualBalance'
                if (mode === 'VIRTUAL') {
                    t.update(userRef, {
                        virtualBalance: admin.firestore.FieldValue.increment(refundAmount / 1000000)
                    });
                }

                // AUDIT LOG
                const auditRef = db.collection('debug_audit').doc();
                t.set(auditRef, {
                    type: 'REFUND_UNMATCHED',
                    betId: doc.id,
                    userId: bet.userId,
                    amount: refundAmount,
                    eventId,
                    timestamp: admin.firestore.FieldValue.serverTimestamp()
                });

                // LEDGER LOG (For Reconciliation)
                const ledgerRef = db.collection('ledger').doc();
                t.set(ledgerRef, {
                    id: ledgerRef.id,
                    userId: bet.userId,
                    type: 'refund_unmatched',
                    amountMicro: refundAmount,
                    mode,
                    betId: doc.id,
                    eventId,
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    description: 'Reembolso por evento finalizado (No Matched)'
                });
                
                // Redis Update (Optimistic)
                const redisKey = `user:${bet.userId}:balance:${mode.toLowerCase()}`;
                redisPipeline.incrby(redisKey, refundAmount);
                opCount++;
            }
            
            if (opCount > 0) {
                await redisPipeline.exec();
                totalRefunded += opCount;
            }
        });
        
        if (betsSnap.size < BATCH_SIZE) break;
    }
    logger.info(`refundUnmatchedBets: Completed. Total refunded: ${totalRefunded}`);
}

/**
 * Cleans up Redis keys associated with an event after settlement.
 * Removes Order Books (ZSET), Amount Hashes (HASH), and Match Stream (STREAM).
 */
async function cleanupEventRedis(eventId: string) {
  try {
    const stream = redis.scanStream({
      match: `market*:${eventId}:*`, // Matches market:... and market_amounts:...
      count: 100
    });

    const keysToDelete: string[] = [];

    for await (const keys of stream) {
      if (keys.length) {
        keysToDelete.push(...keys);
      }
    }

    // Also delete the event match stream
    keysToDelete.push(`matches:${eventId}`);

    if (keysToDelete.length > 0) {
      await redis.unlink(keysToDelete); // UNLINK is non-blocking DEL
      logger.info(`cleanupEventRedis: Removed ${keysToDelete.length} keys for event ${eventId}`);
    }
  } catch (error) {
    logger.error('cleanupEventRedis: Error cleaning up Redis keys', { eventId, error });
    // Non-critical error, don't throw
  }
}

