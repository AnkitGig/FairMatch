
import * as admin from 'firebase-admin';
import { SHARD_COUNT } from '../types/v3';

const db = admin.firestore();

/**
 * Increments a distributed counter for a specific entity (e.g., Event).
 * Uses a random shard to avoid contention.
 * 
 * @param refPath The path to the parent document (e.g., 'events/event_123')
 * @param counterName The name of the counter (e.g., 'totalBets', 'totalWagered')
 * @param amount The amount to increment (default 1)
 * @param transaction Optional transaction context
 */
export async function incrementDistributedCounter(
    refPath: string,
    counterName: string,
    amount: number,
    transaction?: admin.firestore.Transaction
) {
    const shardId = Math.floor(Math.random() * SHARD_COUNT).toString();
    const shardRef = db.doc(`${refPath}/_shards/${counterName}_${shardId}`);

    if (transaction) {
        transaction.set(shardRef, { count: admin.firestore.FieldValue.increment(amount) }, { merge: true });
    } else {
        await shardRef.set({ count: admin.firestore.FieldValue.increment(amount) }, { merge: true });
    }
}

/**
 * Reads and aggregates a distributed counter.
 * 
 * @param refPath The path to the parent document
 * @param counterName The name of the counter
 */
export async function getDistributedCounter(refPath: string, counterName: string): Promise<number> {
    const shardsSnap = await db.collection(`${refPath}/_shards`)
        .where(admin.firestore.FieldPath.documentId(), '>=', `${counterName}_`)
        .where(admin.firestore.FieldPath.documentId(), '<=', `${counterName}_\uf8ff`)
        .get();

    let total = 0;
    shardsSnap.forEach(doc => {
        total += doc.data().count || 0;
    });

    return total;
}
