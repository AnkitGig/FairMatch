import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// ============================================================================
// ANALYTICS HELPER (Placeholder)
// ============================================================================
async function trackAnalyticsEvent(eventName: string, params: any) {
  console.log(`📊 [TRACKING] ${eventName}:`, JSON.stringify(params, null, 2));
  // Futuro: await googleAnalytics.logEvent(eventName, params);
}

// ============================================================================
// TRIGGER 1: CREACIÓN DE APUESTA (Intención de compra)
// ============================================================================
export const onBetCreated = functions.firestore
  .document('bets/{betId}')
  .onCreate(async (snapshot, context) => {
    const bet = snapshot.data();
    
    // Solo nos interesa si nace como 'open' (lo normal)
    if (bet.status === 'open') {
      await trackAnalyticsEvent('bet_placed', {
        betId: context.params.betId,
        userId: bet.userId,
        eventId: bet.eventId,
        amount: (bet.stakeMicro || 0) / 1_000_000, // Convertimos micro a unidad real
        selection: bet.selection,
        odds: bet.odds,
        timestamp: admin.firestore.Timestamp.now().toDate().toISOString()
      });
    }
  });

// ============================================================================
// TRIGGER 2: CAMBIO DE ESTADO (Tracking + Notificaciones)
// ============================================================================
export const onBetStatusChange = functions.firestore
  .document('bets/{betId}')
  .onUpdate(async (change, context) => {
    const before = change.before.data();
    const after = change.after.data();

    // Solo reaccionar si el estado ha cambiado
    if (before.status === after.status) {
      return null;
    }

    const betId = context.params.betId;
    const userId = after.userId;
    const newStatus = after.status;
    const eventId = after.eventId;
    const amountReal = (after.stakeMicro || 0) / 1_000_000;

    console.log(`🔔 Bet ${betId} status changed: ${before.status} -> ${newStatus}`);

    try {
      // ----------------------------------------------------------------------
      // A. CONSISTENCY CHECK (SWEEPER) - PROTOCOLO FORTALEZA
      // ----------------------------------------------------------------------
      // Si la apuesta se cancela o anula, asegurar que el Fill correspondiente también muera.
      if (['cancelled', 'voided', 'reverted'].includes(newStatus)) {
        console.log(`🧹 Sweeper: Bet ${betId} is ${newStatus}. Checking for fills to revert...`);
        
        const batch = db.batch();
        let updatesCount = 0;

        // 1. Check direct fillId reference
        if (after.fillId) {
          const fillRef = db.collection('fills').doc(after.fillId);
          batch.update(fillRef, { 
            status: 'reverted',
            revertedAt: admin.firestore.FieldValue.serverTimestamp(),
            revertedBy: 'trigger_consistency_sweeper'
          });
          updatesCount++;
        }

        // 2. Search for fills where this bet is Maker
        const makerFills = await db.collection('fills').where('betId_maker', '==', betId).get();
        makerFills.forEach(doc => {
          if (doc.id !== after.fillId) { // Avoid double update
            batch.update(doc.ref, { 
              status: 'reverted',
              revertedAt: admin.firestore.FieldValue.serverTimestamp(),
              revertedBy: 'trigger_consistency_sweeper_maker'
            });
            updatesCount++;
          }
        });

        // 3. Search for fills where this bet is Taker
        const takerFills = await db.collection('fills').where('betId_taker', '==', betId).get();
        takerFills.forEach(doc => {
          if (doc.id !== after.fillId) { // Avoid double update
            batch.update(doc.ref, { 
              status: 'reverted',
              revertedAt: admin.firestore.FieldValue.serverTimestamp(),
              revertedBy: 'trigger_consistency_sweeper_taker'
            });
            updatesCount++;
          }
        });

        if (updatesCount > 0) {
          await batch.commit();
          console.log(`🧹 Sweeper: Reverted ${updatesCount} fills linked to bet ${betId}`);
        }
      }

      // ----------------------------------------------------------------------
      // B. TRACKING (ANALYTICS)
      // ----------------------------------------------------------------------

      // 1. MATCHED (Se cerró el trato)
      if (before.status === 'open' && newStatus === 'matched') {
        await trackAnalyticsEvent('bet_matched', {
          betId,
          userId,
          eventId,
          amount: amountReal,
          matchedAt: new Date().toISOString()
        });
      }

      // 2. CANCELLED (Reembolso)
      if (before.status === 'open' && newStatus === 'cancelled') {
        const isSystem = after.cancellationReason === 'market_closed_unmatched';
        await trackAnalyticsEvent('bet_cancelled', {
          betId,
          userId,
          eventId,
          amount: amountReal,
          reason: after.cancellationReason || 'manual',
          initiator: isSystem ? 'system' : 'user'
        });
      }

      // 3. SETTLED (Pago y Comisión)
      if (newStatus === 'settled') {
        // Intentar calcular revenue real basado en fills si es posible, o estimar
        // Nota: La lógica exacta de revenue vive en settlement.ts, aquí hacemos una estimación para analytics
        
        const side = after.side || 'back';
        const isBack = side.toLowerCase() === 'back';
        const isWin = isBack 
            ? (after.eventResult === after.selection)
            : (after.eventResult !== after.selection);

        let platformRevenue = 0;
        
        if (isWin) {
            // Estimación: Ganancia Bruta * 0.09
            // Para BACK: Ganancia = Stake * (Odds - 1)
            // Para LAY: Ganancia = Stake del Backer (que es Liability / (Odds - 1)) ... es complejo estimar sin el fill exacto
            // Usaremos una aproximación basada en el payout si existe, o en el stake.
            
            let grossWin = 0;
            if (isBack) {
                grossWin = amountReal * (after.odds - 1);
            } else {
                // En LAY, ganamos el Stake del otro. 
                // Liability = Stake * (Odds - 1) -> Stake = Liability / (Odds - 1)
                // Pero amountReal aquí suele ser el Liability para LAYs en algunas implementaciones, o el Stake.
                // En compat.ts: stakeMicro es el stake del usuario.
                // Si soy LAY, mi stake es mi riesgo (liability).
                // Mi ganancia es el stake del BACK.
                // BackStake = LayLiability / (Odds - 1)
                grossWin = amountReal / (after.odds - 1);
            }

            platformRevenue = grossWin * 0.09;
        }

        await trackAnalyticsEvent('bet_settled', {
          betId,
          userId,
          eventId,
          result: isWin ? 'won' : 'lost',
          amountBet: amountReal,
          platformRevenue: Number(platformRevenue.toFixed(4)), // KPI CLAVE
          settledAt: new Date().toISOString()
        });
      }

      // ----------------------------------------------------------------------
      // B. NOTIFICACIONES AL USUARIO (Lógica Original Preservada)
      // ----------------------------------------------------------------------
      
      // Obtener nombre del evento para el mensaje
      const eventSnap = await db.collection('events').doc(eventId).get();
      const eventName = eventSnap.exists 
        ? `${eventSnap.data()?.homeTeam} vs ${eventSnap.data()?.awayTeam}` 
        : 'Evento desconocido';

      let notification: any = null;

      // CASO 1: APUESTA LIQUIDADA (SETTLED)
      if (newStatus === 'settled') {
        const eventResult = after.eventResult;
        const selection = after.selection;
        const side = after.side || 'back';
        
        const isBack = side.toLowerCase() === 'back';
        const isWin = isBack ? (selection === eventResult) : (selection !== eventResult);

        if (isWin) {
          // Intentar obtener monto exacto del fill si existe
          let payoutAmount = 0;
          if (after.fillId) {
             const fillSnap = await db.collection('fills').doc(after.fillId).get();
             if (fillSnap.exists) {
                 const fill = fillSnap.data();
                 // Si el fill tiene netWinMicro, úsalo. Si no, estimar.
                 const netWin = fill?.netWinMicro || 0;
                 const stake = fill?.matchedStakeMicro || fill?.stakeMicro || 0;
                 payoutAmount = (netWin + stake) / 1_000_000;
             }
          }
          
          // Fallback si no pudimos leer el fill
          if (payoutAmount === 0) {
             const gross = amountReal * (after.odds - 1);
             const net = gross * 0.91;
             payoutAmount = amountReal + net;
          }

          const mode = after.mode || 'REAL';
          const currency = mode === 'REAL' ? 'USDT' : 'vUSDT';

          notification = {
            type: 'settled_won',
            title: 'Apuesta Ganada',
            message: `${eventName}. +${Number(payoutAmount.toFixed(2))} ${currency}`,
            amount: Number(payoutAmount.toFixed(2))
          };
        } else {
          notification = {
            type: 'settled_lost',
            title: 'Apuesta Perdida',
            message: `${eventName}.`,
          };
        }
      } 
      
      // CASO 2: APUESTA CANCELADA (CANCELLED)
      else if (newStatus === 'cancelled') {
        const mode = after.mode || 'REAL';
        const currency = mode === 'REAL' ? 'USDT' : 'vUSDT';
        
        notification = {
          type: 'cancelled',
          title: 'Apuesta Cancelada',
          message: `${eventName}. Reembolso: ${amountReal} ${currency}`,
          amount: amountReal
        };
      }

      // Guardar notificación
      if (notification) {
        // Determinar moneda
        const mode = after.mode || 'REAL';
        const currency = mode === 'REAL' ? 'USDT' : 'vUSDT';

        await db.collection('notifications').add({
          userId,
          betId,
          eventName,
          read: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          currency,
          ...notification
        });
        console.log(`✅ Notification created for user ${userId}: ${notification.type}`);
      }

    } catch (error) {
      console.error(`❌ Error in onBetStatusChange for bet ${betId}:`, error);
    }

    return null;
  });
