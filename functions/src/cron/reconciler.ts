import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { logger } from 'firebase-functions';

if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();

/**
 * The Reconciler (Auditor)
 * 
 * Responsabilidad:
 * Verificar periódicamente que Redis y Firestore no se hayan desincronizado.
 * Si encuentra diferencias, lanza alertas (logs de error).
 * 
 * Estrategia:
 * Auditoría Aleatoria. En cada ejecución, toma 20 usuarios al azar (o los últimos activos)
 * y compara sus saldos.
 */
export const reconciler = onSchedule({
    schedule: 'every 5 minutes',
    timeoutSeconds: 60,
    memory: '256MiB',
}, async (event) => {
    logger.info('Reconciler: Starting audit...');

    // 1. Obtener usuarios para auditar
    // Estrategia: Auditar usuarios que están en el set de sincronización (para ver si se atascan)
    // Y también algunos usuarios aleatorios de la colección (limitado).
    
    // A. Chequear usuarios pendientes de sync
    const pendingSync = await redis.smembers('sync:users:balance');
    if (pendingSync.length > 1000) {
        logger.warn(`🚨 ALERTA: Hay ${pendingSync.length} usuarios pendientes de sincronización. El Worker podría estar atascado.`);
    }

    // B. Auditoría de Muestra (Sample)
    // Tomamos 10 usuarios recientes de Firestore
    const snapshot = await db.collection('users')
        .orderBy('lastSyncedAt', 'desc')
        .limit(10)
        .get();

    if (snapshot.empty) return;

    const pipeline = redis.pipeline();
    const users: any[] = [];

    snapshot.forEach(doc => {
        const data = doc.data();
        users.push({ id: doc.id, ...data });
        pipeline.get(`user:${doc.id}:balance:real`);
    });

    const results = await pipeline.exec();
    if (!results) return;

    let discrepancies = 0;

    for (let i = 0; i < users.length; i++) {
        const user = users[i];
        const [err, redisVal] = results[i];
        
        if (err) continue;

        const redisBalance = redisVal ? parseInt(redisVal as string, 10) : null;
        const fsBalance = user.balanceMicro || 0;

        // Si Redis es null, es que nunca se cargó (Cold). Es aceptable si coinciden (0 vs 0) o si Firestore tiene dato.
        // Pero si Redis tiene dato, debe coincidir con Firestore (salvo que esté pendiente de sync).
        
        if (redisBalance !== null) {
            const diff = Math.abs(redisBalance - fsBalance);
            
            // Tolerancia 0. Pero verificamos si está en 'sync:users:balance'
            if (diff > 0) {
                const isPending = await redis.sismember('sync:users:balance', user.id);
                if (!isPending) {
                    logger.error(`🚨 DISCREPANCY DETECTED for ${user.id}: Redis=${redisBalance}, Firestore=${fsBalance}. Diff=${diff}`);
                    discrepancies++;
                } else {
                    logger.info(`User ${user.id} has diff but is pending sync. OK.`);
                }
            }
        }
    }

    logger.info(`Reconciler: Audit finished. ${discrepancies} discrepancies found.`);
});
