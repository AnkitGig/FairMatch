import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { isAdmin } from '../bets/helpers';
import { redis } from '../redis/client';

const db = admin.firestore();

export const resetProject = onCall({ cors: true, timeoutSeconds: 540, memory: '1GiB' }, async (request) => {
  const { auth } = request;

  // 1. Security Check
  if (!auth) {
    throw new HttpsError('unauthenticated', 'Authentication required');
  }

  const isUserAdmin = await isAdmin(auth.uid);
  if (!isUserAdmin) {
    throw new HttpsError('permission-denied', 'Admin privileges required');
  }

  console.log(`🚨 PROJECT RESET INITIATED BY ${auth.uid} 🚨`);

  try {
    // 2. Collections to DELETE completely
    const collectionsToDelete = [
      'bets',
      'fills',
      'notifications',
      'ledger',
      'commissionLedger',
      'commission_backlog',
      'idempotency',
      'audit_logs',
      'market_stats',
      'settlementLogs',
      'adminActions',
      'activeMarket',        // NEW: Public market view
      'failed_settlements',  // NEW: Dead letter queue
      'systemMetrics'        // NEW: Dashboard performance metrics
    ];

    const deletePromises = collectionsToDelete.map(async (colName) => {
      const ref = db.collection(colName);
      // recursiveDelete handles batches automatically
      await db.recursiveDelete(ref);
      console.log(`✅ Collection '${colName}' deleted.`);
    });

    await Promise.all(deletePromises);

    // 3. Reset Users (Update, don't delete)
    // We need to process this in chunks if there are many users
    const usersSnap = await db.collection('users').get();
    const batchSize = 400;
    let batch = db.batch();
    let count = 0;

    for (const doc of usersSnap.docs) {
      const ref = db.collection('users').doc(doc.id);
      
      // Reset all balance fields to 0
      batch.update(ref, {
        balanceMicro: 0,
        virtualBalanceMicro: 0,
        lockedUSDT: 0,
        lockedvUSDT: 0,
        balance: 0,
        virtual_balance: 0,
        virtualBalance: 0,
        main_balance: 0,
        exposure: 0,
        exposureMicro: 0,
        virtualExposure: 0,
        virtualExposureMicro: 0,
        totalWon: 0,
        totalLost: 0,
        totalWagered: 0,
        totalBets: 0,
        activeBets: [],
        treasuryEarnedUSDT: 0, 
        treasuryEarnedVUSDT: 0,
        treasuryEarnedUSDTMicro: 0, // NEW: Micro units
        treasuryEarnedVUSDTMicro: 0, // NEW: Micro units
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      count++;
      if (count >= batchSize) {
        await batch.commit();
        batch = db.batch();
        count = 0;
      }
    }

    if (count > 0) {
      await batch.commit();
    }
    console.log(`✅ ${usersSnap.size} users reset.`);

    // 4. Flush Redis
    await redis.flushdb();
    console.log('✅ Redis flushed.');

    return { success: true, message: 'Project successfully reset to zero.' };

  } catch (error: any) {
    console.error('❌ RESET FAILED:', error);
    throw new HttpsError('internal', 'Reset failed: ' + error.message);
  }
});
