import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { betQueue } from '../queues/betQueue';
import { isAdmin } from '../bets/helpers';

if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();

export const getSystemHealth = functions.https.onCall(async (request: functions.https.CallableRequest) => {
    // 1. Security Check
    if (!request.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
    }
    
    const isUserAdmin = await isAdmin(request.auth.uid);
    if (!isUserAdmin) {
        throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }

    const healthData: any = {
        timestamp: Date.now(),
        status: 'healthy',
        checks: {}
    };

    try {
        // 2. Redis Check
        const startRedis = Date.now();
        const redisPing = await redis.ping();
        healthData.checks.redis = {
            status: redisPing === 'PONG' ? 'ok' : 'error',
            latency: Date.now() - startRedis
        };
    } catch (e: any) {
        healthData.status = 'degraded';
        healthData.checks.redis = { status: 'error', message: e.message };
    }

    try {
        // 3. Queue Check (BullMQ)
        const counts = await betQueue.getJobCounts('waiting', 'active', 'failed', 'delayed');
        healthData.checks.queue = {
            status: 'ok',
            counts
        };
        
        if (counts.failed > 100) {
             healthData.status = 'warning';
             healthData.checks.queue.message = 'High failed job count';
        }
    } catch (e: any) {
        healthData.status = 'degraded';
        healthData.checks.queue = { status: 'error', message: e.message };
    }

    try {
        // 4. Firestore Check (Sweeper Backlog)
        // Check for stuck reservations older than 10 mins
        const tenMinsAgo = Date.now() - (10 * 60 * 1000);
        const stuckSnapshot = await db.collection('bet_reservations')
            .where('status', '==', 'pending')
            .where('timestamp', '<', tenMinsAgo)
            .count()
            .get();
            
        const stuckCount = stuckSnapshot.data().count;
        
        healthData.checks.sweeper = {
            status: stuckCount > 0 ? 'warning' : 'ok',
            stuckReservations: stuckCount
        };
        
        if (stuckCount > 0) {
             healthData.status = (healthData.status === 'healthy') ? 'warning' : healthData.status;
        }

    } catch (e: any) {
        healthData.checks.sweeper = { status: 'error', message: e.message };
    }

    return healthData;
});
