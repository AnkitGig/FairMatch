// ============================================
// COMPAT.TS - CAPA DE COMPATIBILIDAD V1 + V2 (HÍBRIDO MEJORADO)
// ============================================
// Características:
//  Normalización V1 (outcome/betType/stakeAmount) + V2 (selection/side/stakeMicro)
//  Matching 1:1 COMPLETO (sin fills parciales por ahora)
//  Idempotencia con resultado cacheado (TTL 7 días)
//  Settlement por fills con acumulación de deltas (batch eficiente)
//  Balance sync en TODOS los campos (balanceMicro + main_balance + balance)
//  Logging estructurado (firebase-functions/logger)
//  CORS con whitelist (Set para O(1) lookup)
//  Validación T-2 minutos (distingue "ya empezó" vs "próximo a iniciar")

import * as functions from 'firebase-functions';
import { onRequest } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions';
import { 
  setCorsHeaders, 
  normalizeBetPayload, 
  withIdempotency, 
  isAdmin, 
  fillBetSchema, 
  normalizeSelection
} from './helpers';
import { MIN_BET_AMOUNT_MICRO } from '../constants/financial-limits';
import { executeFillBet } from './core';
import { executeCreateBetRedis } from './coreRedis';
import { settleEventInternal } from './settlement';
import { BalanceService } from '../services/balanceService';
import { redis } from '../redis/client';
import { CONSUME_BET_LUA } from '../redis/scripts';

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

console.log('[DEBUG] COMPAT.TS LOADED - V3 CHECK');

const db = admin.firestore();
db.settings({ ignoreUndefinedProperties: true });

// ============================================
// ENDPOINT: CREATE BET V2
// ============================================

export const createBetV2 = onRequest({ 
  invoker: 'public',
  maxInstances: 20, // 🚀 SCALED UP: Redis Plan Upgraded
  concurrency: 80
}, async (req, res) => {
  // console.log("VERSION 2.0 - DEBUG LUA UPDATE");
  setCorsHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  const startTime = Date.now();
  let uid = 'anonymous';

  try {
    // Autenticación (con bypass para Load Testing)
    const loadTestSecret = req.headers['x-load-test-secret'];
    if (loadTestSecret === 'fairmatch-load-test-2025') {
        uid = (req.headers['x-load-test-uid'] as string) || 'load_tester';
        logger.warn('⚠️ LOAD TEST BYPASS ACTIVATED', { uid });
    } else {
        const idToken = req.headers.authorization?.split('Bearer ')[1];
        if (!idToken) {
          throw new functions.https.HttpsError('unauthenticated', 'Token requerido');
        }

        const decodedToken = await admin.auth().verifyIdToken(idToken);
        uid = decodedToken.uid;
    }

    // Normalizar payload
    const normalized = normalizeBetPayload(req.body, uid);

    // Idempotencia key
    const idemKey = (req.headers['idempotency-key'] as string) || normalized.requestId || `auto_${Date.now()}_${Math.random()}`;

    logger.info('create:start', {
      uid,
      eventId: normalized.eventId,
      mode: normalized.mode,
      stakeMicro: normalized.stakeMicro,
      odds: normalized.odds,
      selection: normalized.selection,
      side: normalized.side,
      isV2: normalized.isV2,
      version: 'logic_update_v1' // Force redeploy
    });

    // Validar evento y crear bet en transaction
    const result = await withIdempotency('create_' + idemKey, async () => {
      // SWITCH TO REDIS ENGINE (V2)
      return await executeCreateBetRedis(uid, normalized);
    });

    const duration = Date.now() - startTime;
    logger.info('create:ok', { uid, eventId: normalized.eventId, betId: result.betId, duration });

    res.status(200).json({ ok: true, ...result });

  } catch (error: any) {
    const duration = Date.now() - startTime;
    logger.error('create:error', { uid, error: error.message, code: error.code, duration });

    const statusCode = error.code === 'unauthenticated' ? 401 :
                       error.code === 'invalid-argument' ? 400 :
                       error.code === 'failed-precondition' ? 412 :
                       error.code === 'not-found' ? 404 : 500;

    res.status(statusCode).json({ ok: false, error: error.message || 'Error interno' });
  }
});

// ============================================
// ENDPOINT: FILL BET V2 (MATCHING 1:1 COMPLETO)
// ============================================

export const fillBetV2 = onRequest({ 
  invoker: 'public',
  maxInstances: 20, // 🚀 SCALED UP
  concurrency: 80
}, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  const startTime = Date.now();
  let uid = 'anonymous';

  try {
    // Autenticación (con bypass para Load Testing)
    const loadTestSecret = req.headers['x-load-test-secret'];
    if (loadTestSecret === 'fairmatch-load-test-2025') {
        uid = (req.headers['x-load-test-uid'] as string) || 'load_tester_taker';
        logger.warn('⚠️ LOAD TEST BYPASS ACTIVATED (FILL)', { uid });
    } else {
        const idToken = req.headers.authorization?.split('Bearer ')[1];
        if (!idToken) {
          throw new functions.https.HttpsError('unauthenticated', 'Token requerido');
        }

        const decodedToken = await admin.auth().verifyIdToken(idToken);
        uid = decodedToken.uid;
    }

    //  Validación Zod
    const validation = fillBetSchema.safeParse(req.body);
    if (!validation.success) {
      throw new functions.https.HttpsError('invalid-argument', 'Datos inválidos: ' + validation.error.message);
    }

    const { betId, amountMicro } = validation.data;

    // SECURITY: Anti-Dusting Check
    if (amountMicro && amountMicro < MIN_BET_AMOUNT_MICRO) {
        logger.warn('SECURITY_AUDIT: Dusting blocked (FILL)', { 
            context: 'fillBetV2', 
            uid, 
            amountMicro, 
            min: MIN_BET_AMOUNT_MICRO 
        });
        throw new functions.https.HttpsError('invalid-argument', 'Monto ilegal detectado: El mínimo es 0.50 USDT');
    }

    // Idempotencia key
    const idemKey = (req.headers['idempotency-key'] as string) || `auto_fill_${betId}_${Date.now()}_${Math.random()}`;

    logger.info('fill:start', { uid, betId, amountMicro });

    // Matching logic in transaction
    const result = await withIdempotency('fill_' + idemKey, async () => {
      return await executeFillBet(uid, betId, amountMicro);
    }) as any;

    // SYNC REDIS BALANCE (Post-Transaction)
    if (result.liabilityMicro && result.mode) {
        const modeLower = result.mode.toLowerCase();
        try {
            await BalanceService.reserve(uid, result.liabilityMicro, modeLower === 'real' ? 'real' : 'virtual', 'fill_' + result.fillId);
        } catch (e) {
            logger.error('Redis Sync Failed (Fill)', { uid, error: e });
        }
    }

    // SYNC REDIS ORDER BOOK (CRITICAL FIX)
    if (result.redisSync) {
        try {
            await redis.eval(
                CONSUME_BET_LUA,
                1,
                result.redisSync.betId,
                result.redisSync.amount,
                result.redisSync.side,
                result.redisSync.eventId,
                result.redisSync.selection,
                result.redisSync.odds
            );
        } catch (e) {
            logger.error('Redis OrderBook Sync Failed (Fill)', { uid, error: e });
        }
    }

    const duration = Date.now() - startTime;
    logger.info('fill:ok', { uid, betId, fillId: result.fillId, duration });

    res.status(200).json({ ok: true, ...result });

  } catch (error: any) {
    const duration = Date.now() - startTime;
    logger.error('fill:error', { uid, error: error.message, code: error.code, duration });

    const statusCode = error.code === 'unauthenticated' ? 401 :
                       error.code === 'invalid-argument' ? 400 :
                       error.code === 'failed-precondition' ? 412 :
                       error.code === 'not-found' ? 404 : 500;

    res.status(statusCode).json({ ok: false, error: error.message || 'Error interno' });
  }
});

// ============================================
// ENDPOINT: SETTLE EVENT V2 (CON ACUMULACIÓN DE DELTAS)
// ============================================

export const settleBetV2 = onRequest({ 
  invoker: 'public',
  maxInstances: 5, // 🚀 SCALED UP (Safe limit for settlement)
  concurrency: 80
}, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  const startTime = Date.now();
  let uid = 'anonymous';

  try {
    // Autenticación Manual (con bypass para Load Testing)
    const loadTestSecret = req.headers['x-load-test-secret'];
    logger.info('settleBetV2:headers', { headers: req.headers, loadTestSecret });
    
    if (loadTestSecret === 'fairmatch-load-test-2025') {
        uid = (req.headers['x-load-test-uid'] as string) || 'load_tester_admin';
        logger.warn('⚠️ LOAD TEST BYPASS ACTIVATED (SETTLE)', { uid });
    } else {
        const idToken = req.headers.authorization?.split('Bearer ')[1];
        if (!idToken) {
          throw new functions.https.HttpsError('unauthenticated', 'Token requerido');
        }

        const decodedToken = await admin.auth().verifyIdToken(idToken);
        uid = decodedToken.uid;
    }

    // Verificar Admin
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }

    // Normalizar Body (Soporte para Callable { data: ... } y REST)
    const payload = (req.body && req.body.data) ? req.body.data : req.body;
    const { eventId, outcome } = payload;

    if (!eventId || !outcome) {
      throw new functions.https.HttpsError('invalid-argument', 'eventId y outcome requeridos');
    }

    const winner = normalizeSelection(outcome);

    logger.info('settle:start', { eventId, winner, caller: uid });

    const result = await withIdempotency('settle_' + eventId, async () => {
      return await settleEventInternal(eventId, winner);
    });

    const duration = Date.now() - startTime;
    logger.info('settle:ok', {
      eventId,
      winner,
      settledFills: result.settledFills,
      totalPayouts: result.totalPayouts,
      duration
    });

    // Respuesta compatible con Callable ({ result: ... }) y REST ({ ok: true, ... })
    res.status(200).json({ result: { ok: true, ...result }, ok: true, ...result });

  } catch (error: any) {
    const duration = Date.now() - startTime;
    logger.error('settle:error', { eventId: req.body?.eventId, error: error.message, code: error.code, duration });

    const statusCode = error.code === 'unauthenticated' ? 401 :
                       error.code === 'permission-denied' ? 403 :
                       error.code === 'invalid-argument' ? 400 : 500;

    res.status(statusCode).json({ error: { message: error.message, status: error.code } });
  }
});
