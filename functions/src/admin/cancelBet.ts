import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// TODO: Mover a configuración centralizada
const ADMIN_EMAILS = ['eltubo48@gmail.com', 'eltubo@gmail.com'];

/**
 * Resuelve balance del usuario con múltiples candidatos y retorna campos a actualizar
 */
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

/**
 * Aplica update de balance en TODOS los campos para mantener sincronizados
 */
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

export const adminCancelBet = functions.https.onCall(async (data: any, context: any) => {
  // 1. Autenticación y Autorización Admin
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Debes iniciar sesión');
  }

  const callerEmail = context.auth.token.email;
  if (!callerEmail || !ADMIN_EMAILS.includes(callerEmail)) {
    throw new functions.https.HttpsError('permission-denied', 'No tienes permisos de administrador');
  }

  const { betId } = data;
  if (!betId) {
    throw new functions.https.HttpsError('invalid-argument', 'Falta el ID de la apuesta');
  }

  console.log(`👮 ADMIN CANCEL: Iniciando cancelación de apuesta ${betId} por ${callerEmail}`);

  try {
    await db.runTransaction(async (txn) => {
      // 2. Leer Apuesta Objetivo
      const betRef = db.collection('bets').doc(betId);
      const betSnap = await txn.get(betRef);

      if (!betSnap.exists) {
        throw new functions.https.HttpsError('not-found', 'Apuesta no encontrada');
      }

      const bet = betSnap.data()!;
      const mode = bet.mode || 'VIRTUAL';

      // 3. Manejo según estado
      if (bet.status === 'open') {
        // --- CASO 1: APUESTA ABIERTA (SIN MATCH) ---
        // Solo devolvemos dinero al creador
        
        const userRef = db.collection('users').doc(bet.userId);
        const userSnap = await txn.get(userRef);
        
        if (userSnap.exists) {
          const userData = userSnap.data()!;
          const { fields } = resolveBalance(userData, mode);
          
          // Devolver Stake
          applyBalanceUpdate(txn, userRef, fields, bet.stakeMicro);
          
          // Auditoría
          const ledgerRef = db.collection('ledger').doc();
          txn.set(ledgerRef, {
            userId: bet.userId,
            type: 'admin_refund_open',
            amountMicro: bet.stakeMicro,
            mode: mode,
            betId: betId,
            adminEmail: callerEmail,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            description: 'Cancelación administrativa (Open)'
          });
        }

        // Actualizar estado
        txn.update(betRef, {
          status: 'cancelled',
          cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
          cancellationReason: 'admin_manual_cancel',
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });

        // Eliminar del mercado
        const marketRef = db.collection('activeMarket').doc(betId);
        txn.delete(marketRef);

      } else if (bet.status === 'matched') {
        // --- CASO 2: APUESTA EN JUEGO (MATCHED) ---
        // Debemos devolver dinero a AMBAS partes
        
        if (!bet.fillId) {
          throw new functions.https.HttpsError('failed-precondition', 'Apuesta matched sin Fill ID. Inconsistencia de datos.');
        }

        const fillRef = db.collection('fills').doc(bet.fillId);
        const fillSnap = await txn.get(fillRef);

        if (!fillSnap.exists) {
           throw new functions.https.HttpsError('not-found', `Fill ${bet.fillId} no encontrado.`);
        }

        const fill = fillSnap.data()!;
        
        // Identificar partes
        const backUserId = fill.sideBackUserId;
        const layUserId = fill.sideLayUserId;
        const backBetId = fill.betBackId;
        const layBetId = fill.betLayId;
        
        const stakeBack = fill.stakeMicro;      // Lo que puso el Backer
        const liabilityLay = fill.liabilityMicro; // Lo que puso el Layer

        // PREPARAR LECTURAS (Todas antes de escribir)
        const backUserRef = db.collection('users').doc(backUserId);
        const layUserRef = db.collection('users').doc(layUserId);
        
        const backUserSnap = await txn.get(backUserRef);
        const layUserSnap = await txn.get(layUserRef);

        // A. Reembolsar al Backer
        if (backUserSnap.exists) {
          const { fields } = resolveBalance(backUserSnap.data()!, mode);
          applyBalanceUpdate(txn, backUserRef, fields, stakeBack);
          
          // Ledger Backer
          const ledgerBackRef = db.collection('ledger').doc();
          txn.set(ledgerBackRef, {
            userId: backUserId,
            type: 'admin_refund_matched_back',
            amountMicro: stakeBack,
            mode: mode,
            betId: backBetId,
            fillId: bet.fillId,
            adminEmail: callerEmail,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            description: 'Cancelación administrativa (Matched - Backer)'
          });
        }

        // B. Reembolsar al Layer
        if (layUserSnap.exists) {
          const { fields } = resolveBalance(layUserSnap.data()!, mode);
          applyBalanceUpdate(txn, layUserRef, fields, liabilityLay);

          // Ledger Layer
          const ledgerLayRef = db.collection('ledger').doc();
          txn.set(ledgerLayRef, {
            userId: layUserId,
            type: 'admin_refund_matched_lay',
            amountMicro: liabilityLay,
            mode: mode,
            betId: layBetId,
            fillId: bet.fillId,
            adminEmail: callerEmail,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            description: 'Cancelación administrativa (Matched - Layer)'
          });
        }

        // C. Actualizar ambas apuestas a Cancelled
        const backBetRef = db.collection('bets').doc(backBetId);
        const layBetRef = db.collection('bets').doc(layBetId);

        const cancelUpdate = {
          status: 'cancelled',
          cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
          cancellationReason: 'admin_manual_cancel_matched',
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        };

        txn.update(backBetRef, cancelUpdate);
        txn.update(layBetRef, cancelUpdate);

        // D. Marcar Fill como revertido
        txn.update(fillRef, {
          status: 'reverted',
          revertedAt: admin.firestore.FieldValue.serverTimestamp(),
          revertedBy: callerEmail
        });

      } else {
        throw new functions.https.HttpsError('failed-precondition', `No se puede cancelar apuesta en estado: ${bet.status}`);
      }
    });

    return { success: true, message: 'Apuesta cancelada y fondos devueltos a todas las partes.' };

  } catch (error: any) {
    console.error('❌ Error en adminCancelBet:', error);
    throw new functions.https.HttpsError('internal', error.message || 'Error interno al cancelar');
  }
});
