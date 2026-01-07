import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions';
import { 
  resolveBalance, 
  applyBalanceUpdate, 
  nowSec, 
  T2_SECONDS,
  isAdmin
} from './helpers';
import { MIN_BET_AMOUNT_MICRO } from '../constants/financial-limits';
import { incrementEventStats } from '../utils/sharding';
import { redis } from '../redis/client';
import { CONSUME_BET_LUA } from '../redis/scripts';

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

export async function executeCreateBet(uid: string, normalized: any, options: { deductBalance: boolean } = { deductBalance: true }) {
  return await db.runTransaction(async (txn) => {
    // 1. LEER TODOS LOS DATOS NECESARIOS PRIMERO (Reads before Writes)
    const eventRef = db.collection('events').doc(normalized.eventId);
    const userRef = db.collection('users').doc(uid);

    // Define betRef early for Idempotency Check
    const betRef = normalized.requestId 
        ? db.collection('bets').doc(normalized.requestId) 
        : db.collection('bets').doc();

    const eventSnap = await txn.get(eventRef);
    const userSnap = await txn.get(userRef);
    const betSnap = await txn.get(betRef);

    // 🛡️ IDEMPOTENCY & RACE CONDITION CHECK
    if (betSnap.exists) {
        const existing = betSnap.data();
        // Si la apuesta fue cancelada o reembolsada por el Sweeper, bloqueamos la recreación.
        if (existing?.status === 'cancelled' || existing?.status === 'refunded_by_sweeper') {
             throw new functions.https.HttpsError('failed-precondition', 'Apuesta cancelada o reembolsada por el sistema (Sweeper).');
        }
        // Si ya existe y es válida, retornamos éxito (Idempotencia)
        logger.info('create:idempotencyHit', { betId: betRef.id });
        return { betId: betRef.id, status: existing?.status || 'open' };
    }

    // 2. PROCESAR DATOS
    let event = eventSnap.exists ? eventSnap.data()! : null;

    //  AUTO-CREACI�N DE EVENTO SI NO EXISTE Y TENEMOS DATOS
    if (!event && normalized.eventData) {
      //  SECURITY FIX: Solo admins pueden crear eventos on-the-fly
      //  MODIFICACIÓN V3: Se elimina la excepción 'isTrustedEvent'. Solo Admin puede crear.

      if (!await isAdmin(uid)) {
         logger.warn('create:autoCreateEventBlocked', { uid, eventId: normalized.eventId });
         throw new functions.https.HttpsError('permission-denied', 'El evento no existe. Espera a que el sistema lo sincronice.');
      }

      logger.info('create:autoCreateEvent', { eventId: normalized.eventId });

      // Validaci�n de Integridad: No crear eventos "hu�rfanos" de API
      if (!normalized.eventData.oddsApiSportKey && !normalized.eventData.sportKey) {
         throw new functions.https.HttpsError(
             'failed-precondition', 
             'Security Block: Cannot create event without a valid sportKey (oddsApiSportKey).'
         );
      }
      
      // Convertir startTime si viene como objeto {seconds, nanoseconds}
      let startTime = normalized.eventData.startTime;
      if (startTime && typeof startTime === 'object' && 'seconds' in startTime) {
         startTime = new admin.firestore.Timestamp(startTime.seconds, startTime.nanoseconds || 0);
      }

      const newEvent = {
        id: normalized.eventId,
        oddsApiId: normalized.eventData.oddsApiId || normalized.eventId, //  Guardamos ID de API expl�citamente
        homeTeam: normalized.eventData.homeTeam || 'Home',
        awayTeam: normalized.eventData.awayTeam || 'Away',
        league: normalized.eventData.league || 'Unknown',
        oddsApiSportKey: normalized.eventData.oddsApiSportKey || null, //  Guardamos la key t�cnica si viene
        sport: normalized.eventData.sport || 'unknown',
        startTime: startTime || admin.firestore.FieldValue.serverTimestamp(),
        status: 'SCHEDULED',
        marketClosed: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };
      
      // FORCE WRITE IMMEDIATELY (OUTSIDE TRANSACTION IF NEEDED, BUT INSIDE IS BETTER FOR ATOMICITY)
      // The issue might be that the transaction is not committing the event creation properly or it's being rolled back?
      // Or maybe the read in settlement is happening too fast? But we wait for all bets to be created.
      
      logger.info('create:attemptingWrite', { path: eventRef.path, eventId: normalized.eventId });
      txn.set(eventRef, newEvent);
      event = newEvent;
      logger.info('create:eventCreated', { eventId: normalized.eventId, event });
    }

    if (!event) {
      throw new functions.https.HttpsError('not-found', 'Evento no encontrado');
    }

    if (event.marketClosed) {
      throw new functions.https.HttpsError('failed-precondition', 'Mercado cerrado');
    }

    // Validar T-2 minutos
    const kickoffSec = event.startTime?.seconds ?? event.startTime ?? 0;
    const timeToKickoff = kickoffSec - nowSec();

    if (timeToKickoff < T2_SECONDS) {
      const msg = timeToKickoff < 0
        ? 'El evento ya ha comenzado'
        : 'El evento est� demasiado pr�ximo a iniciar (T-2 min)';
      throw new functions.https.HttpsError('failed-precondition', msg);
    }

    // Validar balance del usuario
    let userData = userSnap.exists ? userSnap.data()! : null;

    if (!userData) {
      logger.error('create:userNotFound', { uid, path: userRef.path });
      
      // AUTO-PROVISIONING FOR TEST USERS (VIRTUAL MODE ONLY)
      if (normalized.mode === 'VIRTUAL') {
          logger.warn('create:autoProvisionUser', { uid });
          const newUser = {
              email: 'auto_' + uid + '@test.com',
              role: 'user',
              balanceMicro: 0,
              virtualBalanceMicro: 1000000000, // 1000 vUSDT
              createdAt: admin.firestore.FieldValue.serverTimestamp(),
              username: 'auto_' + uid
          };
          txn.set(userRef, newUser);
          userData = newUser; // Use this data for the rest of the transaction
      } else {
          throw new functions.https.HttpsError('not-found', 'Usuario no encontrado (AUTO-PROVISION FAILED - Mode: ' + normalized.mode + ')');
      }
    }

    // const userData = userSnap.data()!; // REMOVED: Already defined above
    
    // Determine amount to lock (Liability for LAY, Stake for BACK)
    // normalized.side is always uppercase 'BACK' or 'LAY'
    const amountToLock = normalized.side === 'LAY' 
        ? Math.round(normalized.stakeMicro * (normalized.odds - 1))
        : normalized.stakeMicro;

    // Solo verificamos y descontamos saldo si se solicita (por defecto TRUE)
    // Si viene de submitBetRequest (Async), el saldo ya fue reservado.
    if (options.deductBalance) {
      const { current } = resolveBalance(userData, normalized.mode);

      if (current < amountToLock) {
        throw new functions.https.HttpsError('failed-precondition', `Balance insuficiente. Requerido: ${amountToLock}, Disponible: ${current}`);
      }
    }

    // 3. ESCRIBIR CAMBIOS (Writes)
    // Crear bet
    // betRef ya fue definido al inicio para idempotencia.
    
    // Partial Fill Logic
    const allowPartial = normalized.allowPartial === true;
    const minFillPercentage = normalized.minFillPercentage || 25; // Default 25%
    const minMatchStakeMicro = allowPartial 
        ? Math.round(normalized.stakeMicro * (minFillPercentage / 100)) 
        : normalized.stakeMicro;

    const betData = {
      id: betRef.id,
      userId: uid,
      eventId: normalized.eventId,
      selection: normalized.selection,
      side: normalized.side,
      odds: normalized.odds,
      stakeMicro: normalized.stakeMicro,
      remainingMicro: normalized.stakeMicro, // Para tracking (aunque sea 1:1 completo)
      filledStakeMicro: 0,
      allowPartial: allowPartial, //  Persistir preferencia
      minFillPercentage: minFillPercentage,
      minMatchStakeMicro: minMatchStakeMicro,
      mode: normalized.mode,
      status: 'open',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      kickoffAt: kickoffSec
    };

    txn.set(betRef, betData);

    //  PUBLICAR EN MERCADO ACTIVO
    const marketRef = db.collection('activeMarket').doc(betRef.id);
    txn.set(marketRef, {
      betId: betRef.id,
      eventId: normalized.eventId,
      selection: normalized.selection,
      side: normalized.side,
      odds: normalized.odds,
      stakeMicro: normalized.stakeMicro,
      liabilityMicro: Math.round(normalized.stakeMicro * (normalized.odds - 1)),
      allowPartial: allowPartial, //  Visible en mercado
      minMatchStakeMicro: minMatchStakeMicro,
      createdBy: uid,
      mode: normalized.mode,
      status: 'available',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: new Date(kickoffSec * 1000 - 2 * 60 * 1000)
    });

    // Debitar balance (sync en todos los campos)
    if (options.deductBalance) {
      const { fields } = resolveBalance(userData, normalized.mode);
      applyBalanceUpdate(txn, userRef, fields, -amountToLock);

      // Registrar en ledger
      const ledgerRef = db.collection('ledger').doc();
      txn.set(ledgerRef, {
        id: ledgerRef.id,
        userId: uid,
        type: 'bet_hold',
        amountMicro: -amountToLock,
        mode: normalized.mode,
        betId: betRef.id,
        eventId: normalized.eventId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        description: `Apuesta creada: ${normalized.selection} @ ${normalized.odds} (${normalized.side.toUpperCase()})`
      });
    } else {
      // Si ya se descontó, quizás queramos actualizar el betId en el ledger original?
      // Por ahora asumimos que el ledger de reserva es suficiente.
    }

    // 📊 SHARDING: Incrementar contador de apuestas (sin bloquear evento principal)
    incrementEventStats(txn, normalized.eventId, { betsCount: 1 });

    return { betId: betRef.id, status: 'open' };
  });
}

export async function executeFillBet(uid: string, betId: string, amountMicro: number | undefined) {
  const result = await db.runTransaction(async (txn) => {
    const makerBetRef = db.collection('bets').doc(betId);
    const makerSnap = await txn.get(makerBetRef);

    if (!makerSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Apuesta no encontrada');
    }

    const maker = makerSnap.data()!;

    // Validar self-match
    if (maker.userId === uid) {
      throw new functions.https.HttpsError('failed-precondition', 'No puedes hacer match con tu propia apuesta');
    }

    // Validar status (Open)
    if (maker.status !== 'open') {
      throw new functions.https.HttpsError('failed-precondition', 'Apuesta no disponible para matching (status: ' + maker.status + ')');
    }

    // Validar evento no cerrado y T-2
    const eventRef = db.collection('events').doc(maker.eventId);
    const eventSnap = await txn.get(eventRef);

    if (!eventSnap.exists || eventSnap.data()!.marketClosed) {
      throw new functions.https.HttpsError('failed-precondition', 'Mercado cerrado');
    }

    const kickoffSec = eventSnap.data()!.startTime?.seconds ?? eventSnap.data()!.startTime ?? 0;
    const timeToKickoff = kickoffSec - nowSec();

    if (timeToKickoff < T2_SECONDS) {
      const msg = timeToKickoff < 0
        ? 'El evento ya ha comenzado'
        : 'El evento est� demasiado pr�ximo a iniciar';
      throw new functions.https.HttpsError('failed-precondition', msg);
    }

    // --- LOGICA DE MATCHING ROBUSTA (PREPARADA PARA PARCIALES) ---
    // Calculamos lo que realmente est disponible
    const availableMicro = maker.remainingMicro !== undefined ? maker.remainingMicro : maker.stakeMicro;
    
    if (availableMicro <= 0) {
       throw new functions.https.HttpsError('failed-precondition', 'La apuesta ya no est disponible (remaining: 0)');
    }

    // Determinamos cunto vamos a llenar (Safety Net contra Race Conditions)
    // Si viene amountMicro (futuro), usamos eso. Si no, intentamos llenar todo.
    // Siempre limitamos por lo disponible.
    const requestedAmount = amountMicro || availableMicro;
    
    // Validar Partial Fills
    if (requestedAmount < availableMicro) {
        if (!maker.allowPartial) {
            throw new functions.https.HttpsError('failed-precondition', 'Esta apuesta no acepta fills parciales. Debes tomar el total: ' + availableMicro);
        }
        // Dynamic minimum: 20% of currently available, but never less than global dust limit (0.50 USDT)
        const dynamicMinMatch = Math.max(Math.round(availableMicro * 0.20), MIN_BET_AMOUNT_MICRO);

        // Regla de Limpieza de Residuos (Dust Cleanup Rule)
        // Si queda menos del 20% del original Y el monto es menor a 20 USDT, forzar a llevarse todo.
        const originalStake = maker.stakeMicro;
        const isSmallRemnant = availableMicro <= (originalStake * 0.20);
        const isBelowThreshold = availableMicro < 20_000_000; // 20 USDT

        if (isSmallRemnant && isBelowThreshold) {
             if (requestedAmount < availableMicro) {
                 throw new functions.https.HttpsError('failed-precondition', 'Al quedar un remanente pequeño (<20% y <20 USDT), debes tomar la totalidad de la apuesta.');
             }
        } else {
            // Solo aplicar validación de mínimo si NO estamos forzando el total
            if (requestedAmount < dynamicMinMatch) {
                const minUsdt = dynamicMinMatch / 1000000;
                throw new functions.https.HttpsError('failed-precondition', `El monto mínimo actual es ${minUsdt} USDT (20% del disponible o 0.50 USDT)`);
            }
        }
    }

    // Dust Protection (Global Min Stake)
    if (requestedAmount < MIN_BET_AMOUNT_MICRO) {
        throw new functions.https.HttpsError('failed-precondition', `El monto mínimo global es 0.50 USDT`);
    }

    const fillAmount = Math.min(requestedAmount, availableMicro);
    const remainingAfterFill = availableMicro - fillAmount;

    // NEW: Strict Dust Check on Remainder
    // If there is a remainder, it must be at least MIN_BET_AMOUNT_MICRO (0.50 USDT)
    if (remainingAfterFill > 0 && remainingAfterFill < MIN_BET_AMOUNT_MICRO) {
         throw new functions.https.HttpsError('failed-precondition', 'La operación dejaría un remanente inválido (< 0.50 USDT). Debes tomar todo el monto disponible.');
    }

    // Validar balance taker
    const takerRef = db.collection('users').doc(uid);
    const takerSnap = await txn.get(takerRef);

    let takerData = takerSnap.exists ? takerSnap.data()! : null;

    if (!takerData) {
      // AUTO-PROVISIONING FOR TEST USERS (VIRTUAL MODE ONLY)
      if (maker.mode === 'VIRTUAL' && uid.startsWith('load_tester')) {
          logger.warn('fill:autoProvisionUser', { uid });
          const newUser = {
              email: 'auto_' + uid + '@test.com',
              role: 'user',
              balanceMicro: 0,
              virtualBalanceMicro: 1000000000, // 1000 vUSDT
              createdAt: admin.firestore.FieldValue.serverTimestamp(),
              username: 'auto_' + uid
          };
          txn.set(takerRef, newUser);
          takerData = newUser;
      } else {
          throw new functions.https.HttpsError('not-found', 'Usuario no encontrado');
      }
    }

    const mode: 'REAL' | 'VIRTUAL' = maker.mode;
    const { fields: takerFields, current: takerBalance } = resolveBalance(takerData, mode);

    const odds: number = maker.odds;
    const makerSide: 'BACK' | 'LAY' = maker.side;
    const takerSide: 'BACK' | 'LAY' = makerSide === 'BACK' ? 'LAY' : 'BACK';

    // Calcular liability del taker
    const takerLiability = takerSide === 'LAY'
      ? Math.round(fillAmount * (odds - 1))
      : fillAmount;

    if (takerBalance < takerLiability) {
      throw new functions.https.HttpsError('failed-precondition', 'Balance insuficiente para taker. Tienes: ' + takerBalance + ', necesitas: ' + takerLiability);
    }

    // Crear bet del taker (contraparte)
    const takerBetRef = db.collection('bets').doc();
    txn.set(takerBetRef, {
      id: takerBetRef.id,
      userId: uid,
      eventId: maker.eventId,
      selection: maker.selection,
      side: takerSide,
      odds,
      stakeMicro: fillAmount, // Stake matched
      remainingMicro: 0, // Ya est� matched
      mode,
      status: 'matched',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      matchedAt: admin.firestore.FieldValue.serverTimestamp(),
      kickoffAt: kickoffSec
    });

    // Crear fill
    const fillRef = db.collection('fills').doc();
    txn.set(fillRef, {
      id: fillRef.id,
      eventId: maker.eventId,
      betId_maker: makerBetRef.id,
      betId_taker: takerBetRef.id,
      makerUserId: maker.userId,
      takerUserId: uid,
      makerSide,
      takerSide,
      selection: maker.selection,
      odds,
      matchedStakeMicro: fillAmount,
      mode,
      status: 'open',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // Actualizar maker bet
    const newRemaining = availableMicro - fillAmount;
    const newFilled = (maker.filledStakeMicro || 0) + fillAmount;
    const newStatus = newRemaining <= 0 ? 'matched' : 'open'; // Mantiene 'open' si es parcial (futuro)

    txn.update(makerBetRef, {
      remainingMicro: newRemaining,
      remainingStakeMicro: newRemaining, // Added for compatibility
      remainingStake: newRemaining / 1000000, // Keep float in sync
      filledStakeMicro: newFilled,
      status: newStatus,
      matchedAt: admin.firestore.FieldValue.serverTimestamp(), // Last match
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // Actualizar ActiveMarket
    // Si se llen� por completo, borramos del mercado. Si no, actualizamos stake visible.
    const marketRef = db.collection('activeMarket').doc(betId);
    if (newRemaining <= 0) {
      txn.delete(marketRef);
    } else {
      txn.update(marketRef, {
        stakeMicro: newRemaining,
        liabilityMicro: Math.round(newRemaining * (maker.odds - 1)),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    // Debitar balance del taker
    applyBalanceUpdate(txn, takerRef, takerFields, -takerLiability);

    // Registrar en ledger
    const ledgerRef = db.collection('ledger').doc();
    txn.set(ledgerRef, {
      id: ledgerRef.id,
      userId: uid,
      type: 'fill_hold',
      amountMicro: -takerLiability,
      mode,
      betId: takerBetRef.id,
      fillId: fillRef.id,
      eventId: maker.eventId,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      description: 'Hold para fill de apuesta'
    });

    // 📊 SHARDING: Incrementar volumen matcheado (sin bloquear evento principal)
    incrementEventStats(txn, maker.eventId, { volumeMatched: fillAmount });

    return { 
        fillId: fillRef.id, 
        status: 'matched',
        liabilityMicro: takerLiability,
        mode,
        redisSync: {
            betId: maker.id,
            amount: fillAmount,
            side: maker.side.toUpperCase(),
            eventId: maker.eventId,
            selection: maker.selection,
            odds: maker.odds
        }
    };
  });

  try {
      if (result.redisSync) {
          const { betId, amount, side, eventId, selection, odds } = result.redisSync;
          // Call Lua Script to consume liquidity in Redis
          await redis.eval(CONSUME_BET_LUA, 1, betId, amount, side, eventId, selection, odds);
          logger.info('Redis Sync OK', { betId, amount });
      }
  } catch (e) {
      logger.error('Redis Sync Failed', { error: e });
  }

  return { 
      fillId: result.fillId, 
      status: result.status,
      liabilityMicro: result.liabilityMicro,
      mode: result.mode
  };
}
