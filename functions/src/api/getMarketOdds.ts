import { onRequest } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { GET_MARKET_VIEW_LUA } from '../redis/scripts';
import { setCorsHeaders } from '../bets/helpers';

if (!admin.apps.length) {
  admin.initializeApp();
}

export const getMarketOdds = onRequest({ 
  invoker: 'public', 
  memory: '256MiB',
  maxInstances: 20, // 🚀 SCALED UP
  concurrency: 80
}, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  const eventId = req.query.eventId as string;

  if (!eventId) {
    res.status(400).json({ error: 'Missing eventId' });
    return;
  }

  try {
    // Call Lua Script to get aggregated view
    const resultStr = await redis.eval(
        GET_MARKET_VIEW_LUA,
        0, // No keys passed directly, we construct them in Lua
        eventId
    ) as string;

    const marketData = JSON.parse(resultStr);

    // Transform Micro-units to Standard units for Frontend
    // The Lua script sums up 'amount' which is in Micro (if we stored Micro).
    // Wait, in coreRedis.ts we store 'amountMicro' in Redis.
    // So the result is in Micro.
    
    const transformLevels = (levels: any[]) => {
        if (!Array.isArray(levels)) return [];
        return levels.map((l: any) => ({
            price: l.price,
            size: l.size / 1000000 // Convert back to standard units
        }));
    };

    const response = {
        eventId,
        home: {
            back: transformLevels(marketData.home.back),
            lay: transformLevels(marketData.home.lay)
        },
        draw: {
            back: transformLevels(marketData.draw.back),
            lay: transformLevels(marketData.draw.lay)
        },
        away: {
            back: transformLevels(marketData.away.back),
            lay: transformLevels(marketData.away.lay)
        },
        timestamp: Date.now()
    };

    // Cache-Control: Public, max-age=1 (Real-time-ish)
    res.set('Cache-Control', 'public, max-age=1, s-maxage=1');
    res.status(200).json(response);

  } catch (error) {
    console.error('Error fetching market odds:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});
