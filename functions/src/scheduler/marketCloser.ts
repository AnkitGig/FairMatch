import * as admin from 'firebase-admin';
// Importar explícitamente la versión v1 para compatibilidad con schedule
import * as functionsV1 from 'firebase-functions/v1';
import { SYSTEM_CONFIG } from '../config/system';
import { redis } from '../redis/client'; // Import Redis
import { BalanceService } from '../services/balanceService';

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const BATCH_SIZE = SYSTEM_CONFIG.TIMEOUTS.MARKET_CLOSER_BATCH_SIZE;

// Lógica Core exportada para testing manual
export async function runMarketCloserCore() {
  const now = admin.firestore.Timestamp.now();
  const cutoffTime = admin.firestore.Timestamp.fromMillis(now.toMillis() + (SYSTEM_CONFIG.RULES.MARKET_CLOSURE_MINUTES * 60 * 1000));
  
  console.log(`⏰ [MarketCloser] Iniciando ejecución: ${now.toDate().toISOString()}`);
  console.log(`   [MarketCloser] Buscando eventos que inicien antes de: ${cutoffTime.toDate().toISOString()}`);

  try {
    const eventsSnapshot = await db.collection('events')
      .where('marketClosed', '==', false)
      .where('startTime', '<=', cutoffTime)
      .limit(50)
      .get();

    if (eventsSnapshot.empty) {
      console.log('✅ [MarketCloser] No hay eventos pendientes de cierre.');
      return null;
    }

    console.log(`🔍 [MarketCloser] Encontrados ${eventsSnapshot.size} eventos para cerrar.`);

    for (const eventDoc of eventsSnapshot.docs) {
      const eventId = eventDoc.id;
      const eventData = eventDoc.data();
      console.log(`🔒 [MarketCloser] Cerrando mercado para evento: ${eventId} (${eventData.homeTeam} vs ${eventData.awayTeam})`);

      const shouldCancel = await db.runTransaction(async (transaction) => {
        const eventRef = db.collection('events').doc(eventId);
        const freshEventSnap = await transaction.get(eventRef);
        
        if (!freshEventSnap.exists || freshEventSnap.data()?.marketClosed) {
          return false;
        }

        transaction.update(eventRef, { 
          marketClosed: true,
          closedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        return true;
      });

      if (shouldCancel) {
        console.log(`🧹 [MarketCloser] Limpiando Redis para evento: ${eventId}`);
        try {
            const keys = await redis.keys(`market:${eventId}:*`);
            if (keys.length > 0) await redis.del(...keys);
            const amountKeys = await redis.keys(`market_amounts:${eventId}:*`);
            if (amountKeys.length > 0) await redis.del(...amountKeys);
        } catch (redisErr) {
            console.error(`❌ [MarketCloser] Error limpiando Redis para ${eventId}:`, redisErr);
        }

        await cancelOpenBetsForEvent(eventId);
      }
    }
    return null;
  } catch (error) {
    console.error('❌ [MarketCloser] Error crítico:', error);
    return null;
  }
}

/**
 * Cronjob que se ejecuta cada minuto para cerrar mercados de eventos que ya comenzaron
 * y cancelar/devolver apuestas no igualadas (open).
 */
export const marketCloserScheduler = functionsV1.pubsub.schedule('every 1 minutes').onRun(async (context) => {
  return await runMarketCloserCore();
});

/**
 * Cancela todas las apuestas 'open' de un evento y devuelve los fondos.
 * Usa batches para eficiencia y seguridad.
 * AHORA TAMBIÉN CANCELA APUESTAS 'MATCHED' CON REMANENTE (PARCIALES).
 */
export async function cancelOpenBetsForEvent(eventId: string) {
  let processedCount = 0;

  // Helper para procesar lotes de apuestas y aplicar reembolsos
  const processBatch = async (snapshot: admin.firestore.QuerySnapshot) => {
    if (snapshot.empty) return 0;

    const batch = db.batch();
    const userRefunds: Record<string, { real: number, virtual: number }> = {};
    let count = 0;

    for (const betDoc of snapshot.docs) {
      const bet = betDoc.data();
      const userId = bet.userId;
      const stake = bet.stakeMicro || 0;
      const filled = bet.filledStakeMicro || bet.filledAmountMicro || 0;
      
      // Calcular remanente real
      let remaining = bet.remainingMicro;
      if (remaining === undefined) {
        remaining = stake - filled;
      }
      
      const mode = (bet.mode || 'real').toLowerCase();

      // Si no queda nada por reembolsar, saltar
      if (remaining <= 0) continue;

      // 1. Actualizar estado de la apuesta
      // Si tiene fills, se queda como 'matched' pero con remaining=0.
      // Si NO tiene fills, pasa a 'cancelled'.
      const newStatus = filled > 0 ? 'matched' : 'cancelled';

      batch.update(betDoc.ref, {
        status: newStatus,
        remainingMicro: 0, // Forzar remanente a 0
        cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
        cancellationReason: 'market_closed_unmatched',
        // Ajustamos el stake final al valor realmente jugado si hubo fill parcial
        stakeMicro: filled > 0 ? filled : stake, 
        metadata: { ...bet.metadata, originalStakeMicro: stake, refundedAmount: remaining }
      });

      // === LÓGICA DE APUESTA RECIBO (GHOST BET) ===
      // Si hubo fill parcial, creamos una "apuesta fantasma" cancelada por el remanente
      if (filled > 0) {
        const ghostBetRef = db.collection('bets').doc();
        batch.set(ghostBetRef, {
          userId: userId,
          eventId: eventId,
          selection: bet.selection,
          side: bet.side || 'back',
          odds: bet.odds,
          mode: mode,
          status: 'cancelled',
          stakeMicro: remaining, // Solo el monto que sobró
          cancellationReason: 'market_closed_partial_refund',
          isGhostBet: true,
          parentBetId: betDoc.id,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          homeTeam: bet.homeTeam || '',
          awayTeam: bet.awayTeam || '',
          sportKey: bet.sportKey || '',
          league: bet.league || ''
        });
      }

      // ELIMINAR DEL MERCADO ACTIVO
      const marketRef = db.collection('activeMarket').doc(betDoc.id);
      batch.delete(marketRef);

      // 2. Acumular devoluciones
      if (!userRefunds[userId]) userRefunds[userId] = { real: 0, virtual: 0 };
      
      if (mode === 'real') {
        userRefunds[userId].real += remaining;
      } else {
        userRefunds[userId].virtual += remaining;
      }

      // 3. Registrar en Ledger
      const ledgerRef = db.collection('ledger').doc();
      batch.set(ledgerRef, {
        userId,
        type: 'bet_refund',
        amountMicro: remaining,
        mode,
        betId: betDoc.id,
        eventId,
        description: filled > 0 ? 'Reembolso parcial por cierre de mercado' : 'Reembolso por cierre de mercado',
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
      
      count++;
    }

    // 4. Aplicar devoluciones a los usuarios
    for (const [userId, amounts] of Object.entries(userRefunds)) {
      // HOT BALANCE: Update Redis instead of Firestore
      if (amounts.real > 0) {
          await BalanceService.add(userId, amounts.real, 'real');
      }
      if (amounts.virtual > 0) {
          await BalanceService.add(userId, amounts.virtual, 'virtual');
      }

      /*
      const userRef = db.collection('users').doc(userId);
      const updates: any = {};

      if (amounts.real > 0) {
        updates.balanceMicro = admin.firestore.FieldValue.increment(amounts.real);
      }
      if (amounts.virtual > 0) {
        updates.virtualBalanceMicro = admin.firestore.FieldValue.increment(amounts.virtual);
      }

      if (Object.keys(updates).length > 0) {
        batch.update(userRef, updates);
      }
      */
    }

    await batch.commit();
    return count;
  };

  // FASE 1: Cancelar apuestas totalmente OPEN
  while (true) {
    const betsSnapshot = await db.collection('bets')
      .where('eventId', '==', eventId)
      .where('status', '==', 'open')
      .limit(BATCH_SIZE)
      .get();

    if (betsSnapshot.empty) break;
    
    const n = await processBatch(betsSnapshot);
    processedCount += n;
    console.log(`💸 [MarketCloser] Reembolsadas ${n} apuestas OPEN para evento ${eventId}`);
  }

  // FASE 2: Cancelar apuestas MATCHED con REMANENTE (Parciales)
  // Requiere índice compuesto: eventId ASC, status ASC, remainingMicro ASC
  while (true) {
    const partialBetsSnapshot = await db.collection('bets')
      .where('eventId', '==', eventId)
      .where('status', '==', 'matched')
      .where('remainingMicro', '>', 0)
      .limit(BATCH_SIZE)
      .get();

    if (partialBetsSnapshot.empty) break;

    const n = await processBatch(partialBetsSnapshot);
    processedCount += n;
    console.log(`💸 [MarketCloser] Reembolsadas ${n} apuestas PARCIALES para evento ${eventId}`);
  }

  if (processedCount > 0) {
    console.log(`✅ [MarketCloser] Total apuestas canceladas para ${eventId}: ${processedCount}`);
  } else {
    console.log(`ℹ️ [MarketCloser] No había apuestas abiertas para cancelar en ${eventId}`);
  }
}
