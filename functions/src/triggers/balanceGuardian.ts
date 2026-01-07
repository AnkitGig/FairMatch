import { onDocumentUpdated } from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { logger } from 'firebase-functions';

if (!admin.apps.length) {
    admin.initializeApp();
}

/**
 * Balance Guardian Trigger
 * 
 * Responsabilidad:
 * Detectar cambios manuales en Firestore (ej. Panel de Admin, Depósitos)
 * y forzar la actualización en Redis para mantener la consistencia.
 * 
 * Lógica:
 * Si el campo 'lastSyncedAt' NO cambió, significa que la edición no vino del Syncer.
 * Por lo tanto, debemos actualizar Redis con el nuevo valor de Firestore.
 */
export const balanceGuardian = onDocumentUpdated('users/{uid}', async (event) => {
    const uid = event.params.uid;
    const oldData = event.data?.before.data();
    const newData = event.data?.after.data();

    if (!oldData || !newData) return;

    // Verificar si cambió el saldo
    const realChanged = oldData.balanceMicro !== newData.balanceMicro;
    const virtualChanged = oldData.virtualBalanceMicro !== newData.virtualBalanceMicro;

    if (!realChanged && !virtualChanged) return;

    // Verificar si fue el Syncer
    // El Syncer SIEMPRE actualiza 'lastSyncedAt' cuando escribe.
    // Si 'lastSyncedAt' es igual, entonces NO fue el Syncer.
    const isSyncer = !oldData.lastSyncedAt?.isEqual(newData.lastSyncedAt);

    if (isSyncer) {
        // Fue el sistema de sincronización. No hacer nada (evitar bucle infinito).
        return;
    }

    logger.info(`Guardian: Manual balance change detected for ${uid}. Syncing to Redis...`);

    const pipeline = redis.pipeline();

    if (realChanged) {
        pipeline.set(`user:${uid}:balance:real`, newData.balanceMicro.toString());
        logger.info(`Guardian: Updated REAL balance for ${uid} to ${newData.balanceMicro}`);
    }

    if (virtualChanged) {
        pipeline.set(`user:${uid}:balance:virtual`, newData.virtualBalanceMicro.toString());
        logger.info(`Guardian: Updated VIRTUAL balance for ${uid} to ${newData.virtualBalanceMicro}`);
    }

    // También eliminamos del set de sincronización para evitar que el Syncer lo sobrescriba
    // con el valor viejo si justo estaba en vuelo (Race Condition mitigation)
    pipeline.srem('sync:users:balance', uid);

    await pipeline.exec();
});
