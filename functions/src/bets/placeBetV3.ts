
import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { BetIntent } from '../types/v3';

const db = admin.firestore();

/**
 * V3 Endpoint for placing bets.
 * Instead of processing the bet immediately, it pushes it to a 'bet_intents' collection.
 * This allows for infinite ingestion speed (buffered).
 */
export const placeBetV3 = functions.https.onCall(async (request: functions.https.CallableRequest) => {
    // --- SECURITY: KILL SWITCH ---
    // V3 is currently in Alpha. Disabled for production safety.
    const ENABLE_V3_BETA = false; 
    if (!ENABLE_V3_BETA) {
        throw new functions.https.HttpsError('unavailable', 'V3 Betting Engine is currently disabled for maintenance.');
    }
    // -----------------------------

    // 1. Authentication Check
    if (!request.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in');
    }

    const userId = request.auth.uid;
    const { eventId, selection, side, stake, odds, mode, isShadow } = request.data;

    // 2. Basic Validation
    if (!eventId || !selection || !side || !stake || !odds) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required fields');
    }

    if (stake <= 0) {
        throw new functions.https.HttpsError('invalid-argument', 'Stake must be positive');
    }

    // 3. Create Bet Intent (Buffered Write)
    // We do NOT check balance here for maximum speed (Optimistic Ingestion).
    // Balance will be checked by the Worker.
    // Alternatively, we could do a fast read-only check here if needed.

    const betIntent: BetIntent = {
        id: db.collection('bet_intents').doc().id,
        userId,
        eventId,
        selection,
        side,
        stake,
        stakeMicro: Math.round(stake * 1000000),
        odds,
        mode: mode || 'REAL',
        status: 'PENDING',
        createdAt: admin.firestore.Timestamp.now(),
        isShadow: !!isShadow // Flag for Shadow Testing
    };

    try {
        // Insert-Only operation (Very fast)
        await db.collection('bet_intents').doc(betIntent.id).set(betIntent);

        return {
            success: true,
            betId: betIntent.id,
            status: 'PENDING',
            message: 'Bet received and queued for processing'
        };
    } catch (error) {
        console.error('Error queuing bet V3:', error);
        throw new functions.https.HttpsError('internal', 'Failed to queue bet');
    }
});
