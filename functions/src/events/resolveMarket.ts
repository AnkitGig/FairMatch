import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { z } from 'zod';
import { isAdmin } from '../bets/helpers';

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

const resolveMarketSchema = z.object({
  eventId: z.string().min(1, 'eventId requerido'),
  winner: z.enum(['home', 'away', 'draw']),
});

export const resolveMarket = onCall(
  {
    region: 'us-central1',
    enforceAppCheck: false,
    timeoutSeconds: 120,
  },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) {
      throw new HttpsError('unauthenticated', 'Usuario no autenticado');
    }

    const allowed = await isAdmin(uid);
    if (!allowed) {
      throw new HttpsError('permission-denied', 'Admin only');
    }

    const { eventId, winner } = resolveMarketSchema.parse(request.data);

    const eventRef = db.collection('events').doc(eventId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(eventRef);
      if (!snap.exists) {
        throw new HttpsError('not-found', 'Evento no encontrado');
      }

      const event = snap.data() as any;

      // Prevent accidental re-resolution if already completed.
      if (event?.status === 'COMPLETED' || event?.status === 'SETTLED') {
        throw new HttpsError('failed-precondition', 'El evento ya está liquidado/completado');
      }

      // Mark finished and attach result. This will trigger `onEventStatusUpdate`.
      tx.update(eventRef, {
        marketClosed: true,
        status: 'FINISHED',
        result: {
          winner,
          decidedBy: uid,
          decidedAt: admin.firestore.FieldValue.serverTimestamp(),
          source: 'admin_manual',
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });

    return {
      success: true,
      eventId,
      winner,
      message: 'Evento marcado como FINISHED. La liquidación será disparada por el trigger.'
    };
  }
);
