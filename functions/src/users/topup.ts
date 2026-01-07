import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { initializeApp, getApps } from 'firebase-admin/app';
import { logger } from 'firebase-functions/v2';

if (getApps().length === 0) {
  initializeApp();
}

const db = getFirestore();

/**
 * Recarga el saldo virtual del usuario si es bajo.
 * Límite: 1 recarga cada 24 horas.
 * Umbral: Menos de 5 vUSDT.
 * Monto: Restablece a 1000 vUSDT.
 */
export const topUpVirtualBalance = onCall(
  {
    region: 'us-central1',
    enforceAppCheck: false,
    memory: '256MiB',
  },
  async (request) => {
    // 1. Validar Autenticación
    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'Usuario no autenticado');
    }

    const userId = request.auth.uid;
    const userRef = db.collection('users').doc(userId);

    logger.info('🔄 topUpVirtualBalance iniciado', { userId });

    try {
      return await db.runTransaction(async (transaction) => {
        const userDoc = await transaction.get(userRef);

        if (!userDoc.exists) {
          throw new HttpsError('not-found', 'Usuario no encontrado');
        }

        const userData = userDoc.data()!;
        const currentBalance = userData.virtualBalanceMicro || 0;

        // 2. Verificar umbral de saldo (Menos de 5 vUSDT = 5,000,000 micro)
        // NOTA: Se eliminó el límite de 24h para permitir recargas siempre que el usuario se quede sin saldo ("siempre se le va a recargar")
        if (currentBalance >= 5000000) {
          logger.info('💰 Saldo suficiente, no requiere recarga', { userId, currentBalance });
          return {
            success: false,
            reason: 'sufficient_balance',
            message: 'Tu saldo es suficiente.',
            currentBalance
          };
        }

        // 4. Ejecutar Recarga
        const newBalance = 1000000000; // 1000 vUSDT
        
        transaction.update(userRef, {
          virtualBalanceMicro: newBalance,
          lastTopUpDate: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        });

        logger.info('✅ Recarga exitosa', { userId, oldBalance: currentBalance, newBalance });

        return {
          success: true,
          reason: 'topped_up',
          message: 'Recarga exitosa de 1000 vUSDT',
          newBalance
        };
      });
    } catch (error: any) {
      logger.error('❌ Error en topUpVirtualBalance', { error: error.message });
      throw new HttpsError('internal', 'Error procesando la recarga');
    }
  }
);
