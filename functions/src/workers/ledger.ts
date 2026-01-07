import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { BalanceService } from '../services/balanceService';

if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();

export const ledgerWorker = onSchedule({
    schedule: 'every 1 minutes',
    timeoutSeconds: 60,
    memory: '512MiB',
    maxInstances: 1, // Keep workers serial for safety
}, async (event) => {
    const streamKey = 'matches:global';
    const groupName = 'ledger_group_v2';
    const consumerName = 'worker_' + (process.env.K_REVISION || 'local');

    try {
        await redis.xgroup('CREATE', streamKey, groupName, '0', 'MKSTREAM');
    } catch (e) {
        // Group already exists
    }

    const endTime = Date.now() + 55000;

    while (Date.now() < endTime) {
        const results = await (redis as any).xreadgroup(
            'GROUP', groupName, consumerName,
            'COUNT', 150,
            'STREAMS', streamKey, '>'
        );

        if (!results || results.length === 0) {
            await new Promise(resolve => setTimeout(resolve, 100));
            continue;
        }

        for (const [_, messages] of results) {
            if (messages.length === 0) continue;

            const batch = db.batch();
            const messageIds: string[] = [];
            let opCount = 0;

            for (const [id, fields] of messages) {
                const matchDataStr = fields[1];
                if (!matchDataStr) continue;

                try {
                    // IDEMPOTENCY CHECK
                    // Use Redis Stream ID as Firestore Doc ID to prevent duplicate processing
                    const fillRef = db.collection('fills').doc(id);
                    const fillSnap = await fillRef.get();
                    if (fillSnap.exists) {
                        console.log('DUPLICATE_MATCH_SKIPPED', { id });
                        continue;
                    }

                    const match = JSON.parse(matchDataStr);
                    const { makerBetId, takerBetId, amount, odds, timestamp, eventId } = match;

                    // 1. Fetch User IDs (Critical for Settlement)
                    // We need to read the bet documents to get the user IDs.
                    // This adds latency but ensures data integrity without changing Redis schema.
                    const makerSnap = await db.collection('bets').doc(makerBetId).get();
                    const takerSnap = await db.collection('bets').doc(takerBetId).get();

                    const makerUserId = makerSnap.data()?.userId;
                    const takerData = takerSnap.data();
                    const takerUserId = takerData?.userId;

                    if (!makerUserId || !takerUserId) {
                        console.error('MISSING_USER_IDS', { makerBetId, takerBetId, makerUserId, takerUserId });
                        // We still create the fill but flag it? Or skip?
                        // If we skip, we lose the fill. Better to create it and let settlement fail/retry.
                    }

                    // REFUND SURPLUS LIABILITY FOR LAY TAKERS (Better Price Execution)
                    if (takerData?.side === 'LAY' && takerData?.odds > odds) {
                        const surplus = Math.round(amount * (takerData.odds - odds));
                        if (surplus > 0) {
                            const modeLower = (takerData.mode || 'virtual').toLowerCase() === 'real' ? 'real' : 'virtual';
                            // We use 'await' here, which slows down the worker slightly, but ensures consistency.
                            // Ideally we would batch these too, but BalanceService handles Redis directly.
                            // IDEMPOTENCY FIX: Use match ID to prevent double refund on retry
                            await BalanceService.add(takerUserId, surplus, modeLower, `surplus:${id}`);
                            console.log('REFUND_SURPLUS', { takerUserId, surplus, requestedOdds: takerData.odds, matchedOdds: odds });
                        }
                    }

                    // const fillRef = db.collection('fills').doc(); // REPLACED BY IDEMPOTENT REF ABOVE
                    batch.set(fillRef, {
                        makerBetId,
                        takerBetId,
                        makerUserId, // Added
                        takerUserId, // Added
                        amount,
                        odds,
                        eventId, 
                        status: 'open', 
                        timestamp: admin.firestore.Timestamp.fromMillis(parseInt(timestamp)),
                        createdAt: admin.firestore.FieldValue.serverTimestamp()
                    });

                    const makerRef = db.collection('bets').doc(makerBetId);
                    batch.set(makerRef, {
                        remainingStakeMicro: admin.firestore.FieldValue.increment(-amount),
                        remainingStake: admin.firestore.FieldValue.increment(-amount / 1000000),
                        filledStakeMicro: admin.firestore.FieldValue.increment(amount),
                        filledStake: admin.firestore.FieldValue.increment(amount / 1000000),
                        updatedAt: admin.firestore.FieldValue.serverTimestamp()
                    }, { merge: true });

                    const takerRef = db.collection('bets').doc(takerBetId);
                    batch.set(takerRef, {
                        remainingStakeMicro: admin.firestore.FieldValue.increment(-amount),
                        remainingStake: admin.firestore.FieldValue.increment(-amount / 1000000),
                        filledStakeMicro: admin.firestore.FieldValue.increment(amount),
                        filledStake: admin.firestore.FieldValue.increment(amount / 1000000),
                        updatedAt: admin.firestore.FieldValue.serverTimestamp()
                    }, { merge: true });

                    messageIds.push(id);
                    opCount += 3;

                } catch (err) {
                    console.error('Error parsing match:', err);
                    messageIds.push(id);
                }
            }

            if (opCount > 0) {
                await batch.commit();
                console.log(`Committed batch of ${messageIds.length} matches (${opCount} ops)`);
            }

            if (messageIds.length > 0) {
                await redis.xack(streamKey, groupName, ...messageIds);
            }
        }
    }
});
