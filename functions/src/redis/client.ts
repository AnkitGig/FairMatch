import Redis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

export const redis = new Redis(redisUrl, {
  maxRetriesPerRequest: 3,
  lazyConnect: true, // ⚡ FIX: No conectar automáticamente al iniciar (evita crash en deploy)
  retryStrategy(times) {
    const delay = Math.min(times * 50, 2000);
    return delay;
  },
});

// Auto-connect on first command (ioredis feature) or handle manually if needed
// En modo lazy, ioredis intentará conectar al enviar el primer comando.


redis.on('error', (err) => {
  console.error('Redis Client Error:', err);
});

redis.on('connect', () => {
  console.log('Connected to Redis');
});
