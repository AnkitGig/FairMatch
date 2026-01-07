import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { z } from 'zod';

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// ID del usuario Treasury (eltubo48)
// TODO: Asegurarse de que este ID coincida con el definido en compat.ts
const TREASURY_USER_ID = "Rrjna4uKaGUKRa2O7GYJQMjJUCC2"; 

const transferSchema = z.object({
  toUserId: z.string().min(1),
  amountMicro: z.number().int().positive(),
  currency: z.enum(['USDT', 'vUSDT']),
  reason: z.string().optional()
});

export const transferFromTreasury = functions.https.onCall(async (data: any, context: any) => {
  // 1. Autenticación
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Usuario no autenticado');
  }

  const callerUid = context.auth.uid;

  // 2. Autorización (Solo el Treasury puede ejecutar esto)
  // Nota: En producción, deberíamos verificar el UID real obtenido de la base de datos o config
  if (callerUid !== TREASURY_USER_ID) {
     // Fallback temporal: permitir si el email es el correcto (doble check)
     const userRecord = await admin.auth().getUser(callerUid);
     if (userRecord.email !== 'eltubo48@gmail.com') {
        throw new functions.https.HttpsError('permission-denied', 'Solo el usuario Treasury puede transferir fondos');
     }
  }

  // 3. Validación de datos
  const validation = transferSchema.safeParse(data);
  if (!validation.success) {
    throw new functions.https.HttpsError('invalid-argument', JSON.stringify(validation.error.errors));
  }

  const { toUserId, amountMicro, currency, reason } = validation.data;

  try {
    await db.runTransaction(async (txn) => {
      // 4. Verificar fondos del Treasury
      const treasuryRef = db.collection('users').doc(TREASURY_USER_ID);
      const treasurySnap = await txn.get(treasuryRef);

      if (!treasurySnap.exists) {
        throw new functions.https.HttpsError('not-found', 'Cuenta Treasury no encontrada');
      }

      const treasuryData = treasurySnap.data()!;
      const balanceField = currency === 'USDT' ? 'balanceMicro' : 'virtualBalanceMicro';
      const currentBalance = treasuryData[balanceField] || 0;

      if (currentBalance < amountMicro) {
        throw new functions.https.HttpsError('failed-precondition', `Fondos insuficientes en Treasury. Disponible: ${currentBalance}, Solicitado: ${amountMicro}`);
      }

      // 5. Verificar usuario destino
      const toUserRef = db.collection('users').doc(toUserId);
      const toUserSnap = await txn.get(toUserRef);

      if (!toUserSnap.exists) {
        throw new functions.https.HttpsError('not-found', 'Usuario destino no encontrado');
      }

      // 6. Ejecutar transferencia
      // Restar del Treasury
      txn.update(treasuryRef, {
        [balanceField]: admin.firestore.FieldValue.increment(-amountMicro)
      });

      // Sumar al destino
      // Nota: Usamos la misma lógica de campos que en compat.ts (balanceMicro vs virtualBalanceMicro)
      // Si el usuario destino tiene estructura legacy (main_balance), deberíamos manejarlo, 
      // pero asumimos estructura estandarizada V2.
      txn.update(toUserRef, {
        [balanceField]: admin.firestore.FieldValue.increment(amountMicro)
      });

      // 7. Registrar en Ledger de Transferencias
      const transferRef = db.collection('treasuryTransfers').doc();
      txn.set(transferRef, {
        id: transferRef.id,
        fromTreasury: TREASURY_USER_ID,
        toUser: toUserId,
        amountMicro,
        currency,
        reason: reason || 'Distribución manual',
        transferredAt: admin.firestore.FieldValue.serverTimestamp(),
        transferredBy: callerUid
      });
    });

    return { success: true, transferredAmount: amountMicro };

  } catch (error: any) {
    console.error('Transfer error:', error);
    throw new functions.https.HttpsError('internal', error.message || 'Error en transferencia');
  }
});
