
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions';
import { redis } from '../redis/client';

if (!admin.apps.length) {
    admin.initializeApp();
}

// const db = admin.firestore();

/**
 * Auto Top-Up Trigger
 * 
 * Regla de Negocio:
 * Si el saldo virtual (vUSDT) de un usuario cae por debajo de 5 vUSDT,
 * se le recarga automáticamente a 1000 vUSDT.
 * 
 * Condición: virtualBalanceMicro < 5,000,000
 * Acción: virtualBalanceMicro = 1,000,000,000
 */
export const autoTopUp = onDocumentWritten('users/{uid}', async (event) => {
    const uid = event.params.uid;
    const newData = event.data?.after.data();

    if (!newData) return;

    const currentBalance = newData.virtualBalanceMicro || 0;
    const THRESHOLD = 5000000; // 5 vUSDT
    const TOPUP_AMOUNT = 1000000000; // 1000 vUSDT

    // Si el saldo es bajo, recargar
    if (currentBalance < THRESHOLD) {
        logger.info(`💸 AutoTopUp: User ${uid} balance (${currentBalance}) below threshold. Topping up to 1000 vUSDT.`);
        
        // Usamos update para ser atómicos
        await event.data?.after.ref.update({
            virtualBalanceMicro: TOPUP_AMOUNT,
            lastTopUpAt: admin.firestore.FieldValue.serverTimestamp(),
            topUpReason: 'auto_threshold_trigger'
        });

        // SYNC REDIS
        const key = `user:${uid}:balance:virtual`;
        await redis.set(key, TOPUP_AMOUNT.toString());
        logger.info(`💸 AutoTopUp: Synced Redis for ${uid} to ${TOPUP_AMOUNT}`);
    }
});
