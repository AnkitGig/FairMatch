import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';

const db = admin.firestore();

interface VoidEventData {
  eventId: string;
}

export async function voidEventInternal(eventId: string, adminUid: string = 'system') {
  logger.info(`🛑 INICIANDO ANULACIÓN MASIVA (VOID) PARA EVENTO: ${eventId}`, { caller: adminUid });
  const startTime = Date.now();

  try {
    // 2. Bloquear Evento
    const eventRef = db.collection('events').doc(eventId);
    const eventSnap = await eventRef.get();

    if (!eventSnap.exists) {
      throw new Error('Evento no encontrado');
    }

    const eventData = eventSnap.data()!;
    if (eventData.status === 'SETTLED') {
      throw new Error('El evento ya fue liquidado (pagado). No se puede anular.');
    }
    
    // Marcar como en proceso de anulación
    await eventRef.update({
      marketClosed: true,
      status: 'VOIDING', // Estado temporal
      voidStartedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // 3. Inicializar BulkWriter
    const bulkWriter = db.bulkWriter();
    let operationCount = 0;

    // ---------------------------------------------------------
    // PASO A: REEMBOLSAR APUESTAS (Iterar colección 'bets')
    // ---------------------------------------------------------
    // NOTA: Esto incluye tanto Maker Bets como Taker Bets (que se crean al hacer fill)
    // Por lo tanto, NO necesitamos iterar 'fills', ya que duplicaría los reembolsos.
    
    logger.info('🔄 Procesando Bets (Makers & Takers)...');
    const betsSnapshot = await db.collection('bets')
      .where('eventId', '==', eventId)
      .get();

    for (const betDoc of betsSnapshot.docs) {
      const bet = betDoc.data();

      // Idempotencia: Si ya está cancelada o voided, saltar
      // Si es 'cancelled', ya se devolvió todo.
      // Si es 'voided', ya se procesó.
      if (bet.status === 'cancelled' || bet.status === 'voided') {
        continue;
      }

      // Calcular Base del Reembolso (Lo que está actualmente bloqueado)
      // Base = Filled + Remaining.
      const filled = bet.filledStakeMicro || 0;
      const remaining = bet.remainingMicro !== undefined ? bet.remainingMicro : bet.stakeMicro;
      let baseStake = filled + remaining;

      // Fallback para apuestas fully matched (Legacy o Taker Bets) que tienen remaining 0 y filled 0/undefined
      if (baseStake === 0 && bet.status === 'matched') {
          baseStake = bet.stakeMicro;
      }

      // Calcular Monto Real a Devolver (Stake vs Liability)
      // Si es LAY, el usuario bloqueó Liability = Stake * (Odds - 1)
      const refundAmount = bet.side === 'LAY'
          ? Math.round(baseStake * (bet.odds - 1))
          : baseStake;

      if (refundAmount <= 0) continue;

      const userRef = db.collection('users').doc(bet.userId);
      const mode = bet.mode || 'REAL';

      // Actualizar Balance Usuario (Atomic Increment)
      const balanceField = mode === 'REAL' ? 'balanceMicro' : 'virtualBalanceMicro';
      const legacyField = mode === 'REAL' ? 'balance' : 'virtual_balance';
      
      bulkWriter.update(userRef, {
        [balanceField]: admin.firestore.FieldValue.increment(refundAmount),
        [legacyField]: admin.firestore.FieldValue.increment(refundAmount / 1000000)
      });

      // Marcar apuesta como VOIDED
      bulkWriter.update(betDoc.ref, {
        status: 'voided',
        voidedAt: admin.firestore.FieldValue.serverTimestamp(),
        voidReason: 'event_cancelled'
      });

      // Eliminar de activeMarket si existe
      const marketRef = db.collection('activeMarket').doc(bet.id);
      bulkWriter.delete(marketRef);

      // Ledger Entry
      const ledgerRef = db.collection('ledger').doc();
      bulkWriter.set(ledgerRef, {
        userId: bet.userId,
        type: 'void_refund',
        amountMicro: refundAmount,
        mode: mode,
        betId: bet.id,
        eventId: eventId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        description: `Reembolso VOID (${bet.side})`
      });

      operationCount++;
    }

    // 4. Ejecutar y Esperar
    logger.info(`⏳ Ejecutando ${operationCount} operaciones en lote...`);
    await bulkWriter.close();

    // 5. Finalizar Evento
    await eventRef.update({
      status: 'CANCELLED',
      voidedAt: admin.firestore.FieldValue.serverTimestamp(),
      voidCompleted: true
    });

    const duration = (Date.now() - startTime) / 1000;
    logger.info(`✅ ANULACIÓN COMPLETADA en ${duration}s`);

    return { 
      success: true, 
      message: `Evento anulado. Se procesaron ${betsSnapshot.size} apuestas.`,
      stats: {
        bets: betsSnapshot.size,
        duration
      }
    };

  } catch (error: any) {
    logger.error('❌ ERROR EN VOID EVENT:', error);
    throw error;
  }
}

/**
 * Anula un evento completo y reembolsa todas las apuestas.
 * Estrategia: BulkWriter para eficiencia y seguridad.
 */
export const voidEvent = onCall<VoidEventData>({
  timeoutSeconds: 540, // 9 minutos
  memory: '1GiB',
  maxInstances: 1 // Serializar para evitar condiciones de carrera extremas (aunque BulkWriter maneja bien)
}, async (request) => {
  // 1. Seguridad: Solo Admins
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Requiere autenticación');
  }
  
  // TODO: Verificar rol de admin si es necesario
  // const token = request.auth.token;
  // if (token.role !== 'admin') ...

  const { eventId } = request.data;
  if (!eventId) {
    throw new HttpsError('invalid-argument', 'Falta eventId');
  }

  try {
    return await voidEventInternal(eventId, request.auth.uid);
  } catch (error: any) {
    throw new HttpsError('internal', error.message);
  }
});
