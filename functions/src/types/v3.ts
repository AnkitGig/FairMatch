
import * as admin from 'firebase-admin';

export interface BetIntent {
    id: string;
    userId: string;
    eventId: string;
    selection: 'home' | 'away' | 'draw';
    side: 'BACK' | 'LAY';
    stake: number; // Amount in main currency units (e.g., USDT)
    stakeMicro: number; // Amount in micro units
    odds: number;
    mode: 'REAL' | 'VIRTUAL';
    status: 'PENDING' | 'PROCESSING' | 'MATCHED' | 'FAILED' | 'CANCELLED';
    createdAt: admin.firestore.Timestamp;
    processedAt?: admin.firestore.Timestamp;
    workerId?: string;
    leaseExpiresAt?: admin.firestore.Timestamp;
    isShadow?: boolean; // For Dark Launch / Shadow Testing
    error?: string;
}

export interface Shard {
    count: number;
}

export const SHARD_COUNT = 20; // Number of shards for distributed counters
