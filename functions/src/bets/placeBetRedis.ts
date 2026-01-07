import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { MATCH_BET_LUA_V3 } from '../redis/scripts';
import { BetSchema } from '../types/schemas';
// import { betQueue } from '../queues/betQueue'; // REMOVED: Atomic Persistence used instead
import { nowSec, T2_SECONDS } from './helpers';

if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();

export const placeBetLogic = async (userId: string, data: any) => {
    // --- SECURITY: Zod Validation ---
    const validation = BetSchema.safeParse(data);
    if (!validation.success) {
        // Format Zod error for client
        const errorMessage = validation.error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ');
        throw new functions.https.HttpsError('invalid-argument', `Invalid bet data: ${errorMessage}`);
    }
    const { eventId, selection, side, stake, odds, requestId, mode } = validation.data;
    // --------------------------------

    // --- PRECISION: Integer Math (Micros) ---
    const MICRO = 1000000;
    const stakeMicro = Math.round(stake * MICRO);
    // ----------------------------------------

    // --- BALANCE CHECK (Firestore) ---
    // Moved to Transactional Block below
    // ---------------------------------

    // IDEMPOTENCY: Use requestId if provided, else generate new ID
    const betId = requestId || db.collection('bets').doc().id;
    const betRef = db.collection('bets').doc(betId);

    const timestamp = Date.now().toString();
    const userRef = db.collection('users').doc(userId);

    const mySide = side;
    const oppSide = side === 'back' ? 'lay' : 'back';
    
    // --- LIABILITY CALCULATION & DEDUCTION ---
    let requiredAmountMicro = stakeMicro;
    if (side === 'lay') {
        // Precision: Calculate liability in micros
        requiredAmountMicro = Math.round(stakeMicro * (odds - 1));
    }
    
    // Convert back to standard for Firestore (Boundary Conversion)
    const requiredAmount = requiredAmountMicro / MICRO;

    // Optimistic Deduction (We deduct BEFORE Redis to ensure solvency)
    // If Redis fails, we must refund.
    const eventRef = db.collection('events').doc(eventId);

    // Prepare Bet Data for Atomic Persistence
    const betData = {
        id: betId,
        userId,
        eventId,
        selection,
        side,
        stake,
        odds,
        status: 'open',
        mode: mode, // Persist Mode
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        remainingStake: stake,
        filledStake: 0,
        // Add requestId for traceability if needed
        requestId: requestId || null
    };

    try {
        // TRANSACTIONAL SAFETY: Prevent Race Conditions (Double Spend)
        // We return 'true' if idempotency hit, 'false' if we should proceed
        const idempotencyHit = await db.runTransaction(async (transaction) => {
            // 1. READS FIRST
            const userDoc = await transaction.get(userRef);
            const eventDoc = await transaction.get(eventRef);
            const betDoc = await transaction.get(betRef);

            // --- IDEMPOTENCY CHECK ---
            if (betDoc.exists) {
                const existing = betDoc.data();
                // If cancelled/refunded, block recreation
                if (existing?.status === 'cancelled' || existing?.status === 'refunded_by_sweeper') {
                     throw new functions.https.HttpsError('failed-precondition', 'Apuesta cancelada o reembolsada por el sistema.');
                }
                return true; // Signal to return early
            }
            // -------------------------

            // --- EVENT VALIDATION (Parity with Firebase Core) ---
            if (!eventDoc.exists) {
                 throw new functions.https.HttpsError('not-found', 'Evento no encontrado');
            }
            const eventData = eventDoc.data();
            
            if (eventData?.marketClosed) {
                 throw new functions.https.HttpsError('failed-precondition', 'Mercado cerrado');
            }
    
            const kickoffSec = eventData?.startTime?.seconds ?? eventData?.startTime ?? 0;
            const timeToKickoff = kickoffSec - nowSec();
    
            if (timeToKickoff < T2_SECONDS) {
                 const msg = timeToKickoff < 0
                    ? 'El evento ya ha comenzado'
                    : 'El evento está demasiado próximo a iniciar (T-2 min)';
                 throw new functions.https.HttpsError('failed-precondition', msg);
            }
            // ----------------------------------------------------

            if (!userDoc.exists) {
                throw new Error("User not found");
            }
            const userData = userDoc.data();
            
            // DYNAMIC BALANCE CHECK (Real vs Virtual)
            const isReal = mode === 'real';
            const balanceField = isReal ? 'balance' : 'virtualBalance'; // Use standard fields, or micro if preferred
            // Note: Firestore usually stores 'balance' (real) and 'virtualBalance' (virtual).
            // But we should check if we need to use 'balanceMicro' / 'virtualBalanceMicro'.
            // The code below uses 'balance' which implies standard units.
            // Let's stick to standard units for consistency with existing code in this file.
            
            const currentBalance = userData?.[balanceField] || 0;

            // Check Solvency
            if (currentBalance < requiredAmount) {
                throw new Error(`Insufficient ${mode} balance. Required: ${requiredAmount}, Available: ${currentBalance}`);
            }

            // Deduct
            transaction.update(userRef, { 
                [balanceField]: admin.firestore.FieldValue.increment(-requiredAmount) 
            });

            // ATOMIC PERSISTENCE: Create Bet Document inside Transaction
            // This guarantees that if balance is deducted, bet exists.
            // And if bet exists, Idempotency check will catch retries.
            transaction.set(betRef, betData);
            
            return false; // Proceed with Redis logic
        });

        // If Idempotency Hit, return immediately
        if (idempotencyHit) {
            console.log(`Idempotency hit for bet ${betId}`);
            return {
                success: true,
                betId: betId,
                status: 'open', // Or fetch actual status if needed
                message: 'Idempotency hit: Bet already exists'
            };
        }
        
        // NO QUEUE NEEDED: Bet is already persisted in Firestore.

    } catch (error: any) {
        if (error instanceof functions.https.HttpsError) {
            throw error;
        }
        throw new functions.https.HttpsError('failed-precondition', error.message || 'Balance check failed');
    }
    // -----------------------------------------

    const myBookKey = `market:${mode}:${eventId}:${selection}:${mySide}`;
    const oppBookKey = `market:${mode}:${eventId}:${selection}:${oppSide}`;
    const myAmountsKey = `market_amounts:${mode}:${eventId}:${selection}:${mySide}`;     
    const oppAmountsKey = `market_amounts:${mode}:${eventId}:${selection}:${oppSide}`;   
    const matchStreamKey = `matches:global`;

    try {
        let currentStakeMicro = stakeMicro;
        let totalMatchedMicro = 0;
        let allMatches: any[] = [];
        let isComplete = false;
        let loopCount = 0;
        const MAX_LOOPS = 20; // Safety break to prevent infinite loops

        while (!isComplete && loopCount < MAX_LOOPS) {
            loopCount++;
            
            // If we are at max loops, force finish by setting a huge limit
            const limit = loopCount >= MAX_LOOPS ? 1000000 : 50;

            console.log("DEBUG REDIS EVAL ARGS:", {
                numKeys: 5,
                keys: [myBookKey, oppBookKey, myAmountsKey, oppAmountsKey, matchStreamKey],
                args: [side, odds, currentStakeMicro, betId, userId, timestamp, eventId, limit, mode]
            });

            const result = await redis.eval(
                MATCH_BET_LUA_V3,
                5, // Number of keys
                myBookKey,
                oppBookKey,
                myAmountsKey,
                oppAmountsKey,
                matchStreamKey,
                // Args
                side,
                odds,
                currentStakeMicro, // Precision: Send Micros to Redis
                betId,
                userId,
                timestamp,
                eventId,
                limit, // Limit iterations per cycle
                mode
            );

            const parsedResult = JSON.parse(result as string);
            
            // Accumulate results
            totalMatchedMicro += parsedResult.matched;
            
            // Handle Lua empty table ambiguity (cjson can return {} for empty array)
            if (Array.isArray(parsedResult.matches)) {
                allMatches = [...allMatches, ...parsedResult.matches];
            }
            
            currentStakeMicro = parsedResult.remaining;

            // Check if we are done
            if (!parsedResult.limitReached) {
                isComplete = true;
            } else {
                // Yield to event loop to allow other ops
                await new Promise(resolve => setImmediate(resolve));
            }
        }

        // --- BOUNDARY CONVERSION (Micros -> Standard) ---
        const matchedAmount = totalMatchedMicro / MICRO;
        const remainingAmount = currentStakeMicro / MICRO;
        const matches = allMatches.map((m: any) => ({
            ...m,
            amount: m.amount / MICRO // Convert match amount back to standard
        }));
        // ------------------------------------------------

        return {
            success: true,
            betId,
            matchedAmount,
            remainingAmount,
            matches
        };

    } catch (error) {
        console.error('Redis Error:', error);
        
        // --- ROLLBACK (REFUND) ---
        console.log(`Rolling back deduction of ${requiredAmount} for user ${userId}`);
        await userRef.update({ balance: admin.firestore.FieldValue.increment(requiredAmount) });
        // -------------------------


        throw new functions.https.HttpsError('internal', 'Matching Engine Error');
    }
};

export const placeBetRedis = functions.https.onCall({
    maxInstances: 20, // 🚀 SCALED UP
    concurrency: 80
}, async (request: functions.https.CallableRequest) => {
    let uid = request.auth?.uid;

    // BYPASS FOR LOAD TESTING
    const loadTestSecret = (request.data as any).loadTestSecret;
    if (!uid && loadTestSecret === 'fairmatch-load-test-2025') {
        uid = (request.data as any).loadTestUid || 'load_tester';
        console.warn('⚠️ LOAD TEST BYPASS ACTIVATED in placeBetRedis', { uid });
    }

    if (!uid) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in');
    }
    return placeBetLogic(uid, request.data);
});
