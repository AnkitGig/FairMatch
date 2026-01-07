import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { logger } from 'firebase-functions';

if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();

/**
 * Balance Syncer Worker (Lazy Sync)
 * 
 * Responsabilidad:
 * Tomar los saldos "calientes" de Redis y persistirlos en Firestore.
 * Esto permite que el sistema de apuestas vuele (Redis) sin perder la seguridad (Firestore).
 * 
 * Frecuencia: Cada 1 minuto (pero procesa en bucle mientras haya trabajo).
 */
export const balanceSyncer = onSchedule({
    schedule: 'every 1 minutes',
    timeoutSeconds: 60,
    memory: '256MiB',
    minInstances: 0, // Escala a 0 si no hay trabajo
    maxInstances: 1, // Keep workers serial for safety
}, async (event) => {
    const SYNC_SET_KEY = 'sync:users:balance';
    const BATCH_SIZE = 50;
    const endTime = Date.now() + 55000; // 55 segundos de ejecución

    logger.info('BalanceSyncer: Started');
    let totalSynced = 0;

    while (Date.now() < endTime) {
        // 1. Obtener un lote de usuarios "sucios" (que han cambiado saldo)
        // Usamos SPOP para sacarlos del set y procesarlos.
        // Si falla el proceso, deberíamos volver a meterlos (o usar un mecanismo más robusto),
        // pero para saldos, como Redis es la fuente de verdad, si fallamos ahora, 
        // la próxima vez que cambie el saldo se volverá a marcar.
        // Riesgo: Si Redis muere justo después de SPOP y antes de escribir en Firestore.
        // Mitigación: Redis AOF nos protege el dato en Redis. Firestore eventualmente se pondrá al día.
        
        const uids = await redis.spop(SYNC_SET_KEY, BATCH_SIZE);

        if (!uids || uids.length === 0) {
            // No hay trabajo, dormir un poco
            await new Promise(resolve => setTimeout(resolve, 1000));
            continue;
        }

        const batch = db.batch();
        let opCount = 0;

        // 2. Leer saldos actuales de Redis para estos usuarios
        // Pipeline para eficiencia
        const pipeline = redis.pipeline();
        for (const uid of uids) {
            pipeline.get(`user:${uid}:balance:real`);
            pipeline.get(`user:${uid}:balance:virtual`);
        }
        
        const results = await pipeline.exec();
        
        if (!results) continue;

        for (let i = 0; i < uids.length; i++) {
            const uid = uids[i];
            const [errReal, resReal] = results[i * 2];
            const [errVirtual, resVirtual] = results[i * 2 + 1];

            if (errReal || errVirtual) {
                logger.error(`Error reading balance for ${uid}`, { errReal, errVirtual });
                // Re-queue user to try again
                await redis.sadd(SYNC_SET_KEY, uid);
                continue;
            }

            const updateData: any = {};
            
            if (resReal !== null) {
                updateData.balanceMicro = parseInt(resReal as string, 10);
            }
            
            if (resVirtual !== null) {
                updateData.virtualBalanceMicro = parseInt(resVirtual as string, 10);
            }

            if (Object.keys(updateData).length > 0) {
                updateData.lastSyncedAt = admin.firestore.FieldValue.serverTimestamp();
                const userRef = db.collection('users').doc(uid);
                batch.update(userRef, updateData);
                opCount++;
            }
        }

        // 3. Commit a Firestore
        if (opCount > 0) {
            await batch.commit();
            totalSynced += opCount;
            logger.info(`BalanceSyncer: Synced ${opCount} users to Firestore.`);
        }
    }

    logger.info(`BalanceSyncer: Finished. Total synced: ${totalSynced}`);
});
