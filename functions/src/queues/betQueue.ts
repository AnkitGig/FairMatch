import { Queue } from 'bullmq';
import IORedis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

// BullMQ requires maxRetriesPerRequest: null
const connection = new IORedis(redisUrl, { 
    maxRetriesPerRequest: null,
    lazyConnect: true 
});

export const betQueue = new Queue('bet-persistence', { connection });
