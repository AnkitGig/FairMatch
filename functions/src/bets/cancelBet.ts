import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions';
import { z } from 'zod';
import { redis } from '../redis/client';
import { CANCEL_BET_LUA } from '../redis/scripts';
import { BalanceService } from '../services/balanceService';

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

const cancelBetSchema = z.object({
  betId: z.string().min(1, "Bet ID is required")
});

/*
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
*/

/*
function applyBalanceUpdate(
  txn: admin.firestore.Transaction,
  userRef: admin.firestore.DocumentReference,
  fields: string[],
  delta: number
) {
  const updates: Record<string, admin.firestore.FieldValue> = {};
  for (const field of fields) {
    updates[field] = admin.firestore.FieldValue.increment(delta);
  }
  updates.updatedAt = admin.firestore.FieldValue.serverTimestamp();
  txn.update(userRef, updates);
}
*/

export const cancelBetV2 = onCall({ cors: true }, async (request) => {
  const { data, auth } = request;
  const startTime = Date.now();

  // BYPASS FOR LOAD TESTING / AUDIT
  let uid = auth?.uid;
  const loadTestSecret = request.rawRequest.headers['x-load-test-secret'];
  if (!uid && loadTestSecret === 'fairmatch-load-test-2025') {
      uid = (request.rawRequest.headers['x-load-test-uid'] as string) || 'load_tester_admin';
      logger.warn(' LOAD TEST BYPASS ACTIVATED (CANCEL)', { uid });
  }

  if (!uid) {
    throw new HttpsError('unauthenticated', 'Debes iniciar sesión');
  }

  const validation = cancelBetSchema.safeParse(data);
  if (!validation.success) {
    throw new HttpsError('invalid-argument', 'Datos inválidos: ' + validation.error.message);
  }

  const { betId } = validation.data;

  logger.info('cancel:start', { uid, betId });

  try {
    // 1. PRE-FLIGHT CHECK (Read-only, no transaction lock yet)
    const betRef = db.collection('bets').doc(betId);
    const betSnap = await betRef.get();

    if (!betSnap.exists) {
      throw new HttpsError('not-found', 'Apuesta no encontrada');
    }

    const bet = betSnap.data()!;
    
    if (bet.userId !== uid) {
      throw new HttpsError('permission-denied', 'No puedes cancelar apuestas de otros');
    }

    // Check Event Status
    const eventRef = db.collection('events').doc(bet.eventId);
    const eventSnap = await eventRef.get();
    
    if (eventSnap.exists) {
        const eventData = eventSnap.data()!;
        if (eventData.marketClosed || eventData.status === 'SETTLING' || eventData.status === 'FINISHED') {
            throw new HttpsError('failed-precondition', 'El mercado está cerrado o en liquidación.');
        }
    }

    if (!bet.eventId || !bet.selection || !bet.side || !bet.odds) {
        throw new HttpsError('failed-precondition', 'Corrupt bet data');
    }

    // 2. REDIS CANCEL (Source of Truth for Order Book)
    const result = await redis.eval(
        CANCEL_BET_LUA,
        1,
        betId,
        bet.side,
        bet.eventId,
        bet.selection,
        bet.odds
    );

    let removedAmount = Number(result);

    //  SAFETY CHECK: Cap refund at Firestore's remaining stake
    const firestoreRemaining = bet.remainingMicro !== undefined ? bet.remainingMicro : 
                              (bet.remainingStakeMicro !== undefined ? bet.remainingStakeMicro : bet.stakeMicro);
    
    if (removedAmount > firestoreRemaining) {
        logger.warn('cancelBet:RedisDesync', { betId, redis: removedAmount, firestore: firestoreRemaining });
        removedAmount = firestoreRemaining;
    }

    // NEW: Refund Redis immediately (Source of Truth for Balance)
    if (removedAmount > 0) {
        let refundAmount = removedAmount;
        if (bet.side === 'LAY' || bet.side === 'lay') {
            refundAmount = Math.round(removedAmount * (bet.odds - 1));
        }

        const modeLower = (bet.mode || 'virtual').toLowerCase() === 'real' ? 'real' : 'virtual';
        await BalanceService.add(uid, refundAmount, modeLower);
    }

    // If Redis says 0, check if it's a "Zombie" (Open in Firestore, Missing in Redis)
    if (removedAmount === 0) {
        if (bet.status === 'cancelled') {
            throw new HttpsError('failed-precondition', 'Apuesta ya cancelada');
        }
        if (bet.status === 'matched') {
             throw new HttpsError('failed-precondition', 'La apuesta ya ha sido cruzada.');
        }
        throw new HttpsError('failed-precondition', 'La apuesta ya ha sido cruzada o no está disponible para cancelar.');
    }

    // 3. FIRESTORE REFUND (Retry Loop)
    const MAX_RETRIES = 10; // Increased retries
    let attempt = 0;
    let committed = false;

    while (!committed && attempt < MAX_RETRIES) {
      attempt++;
      try {
        await db.runTransaction(async (txn) => {
          // Re-read to ensure we are working with latest version
          const currentBetSnap = await txn.get(betRef);
          if (!currentBetSnap.exists) throw new Error('Bet not found during refund');
          
          const userRef = db.collection('users').doc(uid);
          const userSnap = await txn.get(userRef);
          if (!userSnap.exists) throw new Error('User not found during refund');
          
          // const userData = userSnap.data()!;
          const mode = bet.mode || 'VIRTUAL';
          // const { fields } = resolveBalance(userData, mode);

          let refundAmount = removedAmount;
          if (bet.side === 'LAY' || bet.side === 'lay') {
              refundAmount = Math.round(removedAmount * (bet.odds - 1));
          }

          const originalStake = bet.stakeMicro || bet.stake;
          const isPartial = removedAmount < originalStake;

          if (isPartial) {
              txn.update(betRef, {
                status: 'matched',
                remainingMicro: 0,
                cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
          } else {
              txn.update(betRef, {
                status: 'cancelled',
                remainingMicro: 0,
                cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
          }

          const marketRef = db.collection('activeMarket').doc(betId);
          txn.delete(marketRef);

          // REMOVED: applyBalanceUpdate(txn, userRef, fields, refundAmount);
          // We rely on BalanceService.add (Redis) + BalanceSyncer (Redis -> Firestore)

          const auditRef = db.collection('debug_audit').doc();
          txn.set(auditRef, {
              type: 'CANCEL_REFUND',
              betId,
              userId: uid,
              amount: refundAmount,
              eventId: bet.eventId,
              timestamp: admin.firestore.FieldValue.serverTimestamp()
          });

          const ledgerRef = db.collection('ledger').doc();
          txn.set(ledgerRef, {
            userId: uid,
            type: 'bet_refund_manual',
            amountMicro: refundAmount,
            mode: mode,
            betId: betId,
            eventId: bet.eventId,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            description: 'Cancelación manual (Redis verified)'
          });
        });
        committed = true;
      } catch (err: any) {
        logger.warn('cancelBet:TransactionRetry', { betId, error: err.message });
        if (attempt >= MAX_RETRIES) {
            logger.error('CRITICAL_LEAK: Removed from Redis but failed to Refund', { betId, uid, removedAmount });
            throw err;
        }
        await new Promise(resolve => setTimeout(resolve, 200 * attempt)); // Backoff
      }
    }

    logger.info('cancel:success', { uid, betId, duration: Date.now() - startTime });
    return { success: true, message: 'Apuesta cancelada correctamente.' };

  } catch (error: any) {
    logger.error('cancel:error', { uid, betId, error: error.message });
    if (error instanceof HttpsError) throw error;
    throw new HttpsError('internal', error.message);
  }
});
