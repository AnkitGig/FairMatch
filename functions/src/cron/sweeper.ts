import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { BalanceService } from '../services/balanceService';
import { onSchedule } from 'firebase-functions/v2/scheduler';

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const logger = functions.logger;

// SWEEPER: El Auditor Implacable
// Ejecuta cada 1 minuto para reconciliar reservas pendientes.
export const sweeper = onSchedule({
  schedule: 'every 1 minutes',
  timeoutSeconds: 60,
  memory: '256MiB',
  maxInstances: 1
}, async (event) => {
  logger.info('🧹 SWEEPER: Starting reconciliation cycle...');
  const startTime = Date.now();
  let processed = 0;
  let refunded = 0;
  let reconciled = 0;

  try {
    // 1. Scan all reservation keys
    const stream = redis.scanStream({
      match: 'reservation:*',
      count: 100
    });

    for await (const keys of stream) {
      for (const key of keys) {
        processed++;
        const requestId = key.split(':')[1];
        
        // 2. Get Reservation Data
        const data = await redis.hgetall(key);
        if (!data || !data.uid || !data.amountMicro) {
            // Corrupt data, delete
            await redis.del(key);
            continue;
        }

        const timestamp = parseInt(data.timestamp || '0');
        const ageSeconds = (Date.now() - timestamp) / 1000;

        // 3. Grace Period (30 seconds)
        // Give Firestore some time to write the bet.
        if (ageSeconds < 30) {
            continue;
        }

        // 4. Check if Document Exists in Firestore (Dynamic Collection)
        const collection = data.collection || 'bets'; // Default to 'bets' for backward compatibility
        const docRef = await db.collection(collection).doc(requestId).get();

        if (docRef.exists) {
            // ✅ RECONCILED: Document exists, reservation is valid.
            // We can delete the reservation record as it's no longer "pending".
            await redis.del(key);
            reconciled++;
        } else {
            // 🚨 ORPHAN RESERVATION DETECTED
            // Money was deducted but Document was NOT created.
            // ACTION: REFUND IMMEDIATELY.
            
            logger.error(`🚨 SWEEPER: Orphan reservation detected in ${collection}! Refunding user.`, {
                requestId,
                uid: data.uid,
                amountMicro: data.amountMicro,
                ageSeconds
            });

            try {
                await BalanceService.add(data.uid, parseInt(data.amountMicro), data.mode as 'real' | 'virtual');
                await redis.del(key);
                refunded++;
                
                // Log Audit Event
                await db.collection('audit_logs').add({
                    type: 'SWEEPER_REFUND',
                    requestId,
                    uid: data.uid,
                    amountMicro: data.amountMicro,
                    collection,
                    timestamp: admin.firestore.FieldValue.serverTimestamp(),
                    reason: `Orphan reservation (${collection} not found)`
                });

            } catch (err) {
                logger.error('🔥 SWEEPER: Failed to refund!', { requestId, error: err });
            }
        }
      }
    }

    const duration = Date.now() - startTime;
    logger.info('🧹 SWEEPER: Cycle complete', { processed, refunded, reconciled, duration });

  } catch (error) {
    logger.error('SWEEPER: Fatal error', error);
  }
});
