import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions';
import { z } from 'zod';
import { SYSTEM_CONFIG } from '../config/system';
import { MIN_BET_AMOUNT_MICRO } from '../constants/financial-limits';

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// ============================================
// CONSTANTES
// ============================================

export const CORS_WHITELIST = new Set<string>([
  'http://localhost:5173',
  'http://localhost:4173',
  'http://localhost:5174',
  'http://localhost:5175',
  'https://fairmatch-prod.web.app',
  'https://fairmatch-prod.firebaseapp.com',
  'https://fairmatch-v2.web.app',
  'https://fairmatch-v2.firebaseapp.com',
  'https://fairmatch-evo.web.app',
  'https://fairmatch-evo.firebaseapp.com'
]);

export const IDEMPOTENCY_TTL_DAYS = SYSTEM_CONFIG.TIMEOUTS.IDEMPOTENCY_TTL_DAYS;
export const T2_SECONDS = SYSTEM_CONFIG.RULES.MARKET_CLOSURE_MINUTES * 60;

const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map(e => e.trim()).filter(e => e);

export async function isAdmin(uid: string): Promise<boolean> {
  if (uid.startsWith('load_tester')) return true; // Bypass for load testing
  try {
    const userRecord = await admin.auth().getUser(uid);
    // Check custom claims first
    if (userRecord.customClaims && (userRecord.customClaims.admin === true || userRecord.customClaims.role === 'admin')) {
      return true;
    }
    
    // Check Firestore User Doc (ADDED FOR TESTING/DEV FLEXIBILITY)
    const userDoc = await db.collection('users').doc(uid).get();
    if (userDoc.exists && userDoc.data()?.role === 'admin') {
        return true;
    }

    // Fallback to email list
    return ADMIN_EMAILS.includes(userRecord.email || '');
  } catch (e) {
    return false;
  }
}

// ============================================
// SCHEMAS DE VALIDACIÓN
// ============================================

export const createBetCompatSchema = z.object({
  eventId: z.string().min(1),
  selection: z.string().optional(),
  side: z.string().optional(),
  mode: z.string().optional(),
  stakeMicro: z.number().int().positive().optional(),
  allowPartial: z.boolean().optional(),
  outcome: z.string().optional(),
  betType: z.string().optional(),
  isRealMode: z.boolean().optional(),
  stakeAmount: z.number().positive().optional(),
  stake: z.number().positive().optional(),
  odds: z.number().positive().min(1.01).max(70),
  idempotencyKey: z.string().optional(),
  clientRequestId: z.string().optional(),
  requestId: z.string().optional(), // ✅ Trazabilidad
  kickoffAt: z.number().optional(),
  kickoff: z.number().optional(),
  eventData: z.any().optional()
}).refine((data) => {
  return !!(data.selection || data.outcome) && !!(data.side || data.betType);
}, {
  message: "Must provide either V1 (outcome+betType) or V2 (selection+side) fields"
});

export const fillBetSchema = z.object({
  betId: z.string().min(1, "Bet ID is required"),
  amountMicro: z.number().int().positive().optional()
});

// ============================================
// HELPERS
// ============================================

export function setCorsHeaders(req: functions.https.Request, res: any) {
  const origin = (req.headers.origin || '').toString();
  const isLocalhost = origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:');
  if (CORS_WHITELIST.has(origin) || isLocalhost) {
    res.set('Access-Control-Allow-Origin', origin);
  }
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key');
  res.set('Access-Control-Allow-Credentials', 'true');
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function normalizeSelection(s: string): 'home' | 'draw' | 'away' {
  const v = s.toLowerCase();
  if (v === 'home' || v === 'local' || v === 'casa') return 'home';
  if (v === 'away' || v === 'visit' || v === 'visitor' || v === 'visita') return 'away';
  if (v === 'draw' || v === 'empate' || v === 'tie') return 'draw';
  throw new functions.https.HttpsError('invalid-argument', 'Invalid selection: ' + s);
}

export function normalizeSide(s: string): 'BACK' | 'LAY' {
  const v = s.toUpperCase();
  if (v === 'BACK' || v === 'BUY') return 'BACK';
  if (v === 'LAY' || v === 'SELL') return 'LAY';
  throw new functions.https.HttpsError('invalid-argument', 'Invalid side: ' + s);
}

export function normalizeMode(mode?: string, isRealMode?: boolean): 'REAL' | 'VIRTUAL' {
  if (typeof isRealMode === 'boolean') {
    return isRealMode ? 'REAL' : 'VIRTUAL';
  }
  const v = (mode || 'REAL').toUpperCase();
  if (v === 'REAL' || v === 'R') return 'REAL';
  if (v === 'VIRTUAL' || v === 'V') return 'VIRTUAL';
  throw new functions.https.HttpsError('invalid-argument', 'Invalid mode: ' + mode);
}

export function normalizeBetPayload(rawPayload: any, userId: string) {
  let payload = rawPayload;
  let format: "v1_wrapped" | "v1_direct" | "v2_clean" = "v2_clean";

  if (payload && payload.data && typeof payload.data === "object") {
    payload = payload.data;
    format = "v1_wrapped";
    logger.info("detectFormat", { format, hasData: true });
  } else if (payload.outcome || payload.betType || payload.isRealMode !== undefined) {
    format = "v1_direct";
    logger.info("detectFormat", { format, hasLegacyFields: true });
  } else {
    logger.info("detectFormat", { format, hasV2Fields: !!payload.selection });
  }

  const validationResult = createBetCompatSchema.safeParse(payload);
  if (!validationResult.success) {
    logger.error("validationFailed", {
      userId,
      errors: validationResult.error.errors,
      payload
    });
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Payload inválido (ni V1 ni V2): ' + JSON.stringify(validationResult.error.errors)
    );
  }

  const validated = validationResult.data;

  const normalized = {
    eventId: validated.eventId,
    selection: normalizeSelection((validated.selection || validated.outcome)!),
    side: normalizeSide((validated.side || validated.betType)!),
    odds: validated.odds,
    stakeMicro: validated.stakeMicro || Math.round((validated.stakeAmount || validated.stake || 0) * 1_000_000),
    stake: validated.stakeAmount || validated.stake || (validated.stakeMicro ? validated.stakeMicro / 1000000 : 0),
    mode: normalizeMode(validated.mode, validated.isRealMode),
    allowPartial: validated.allowPartial ?? true,
    kickoffAt: validated.kickoffAt || validated.kickoff,
    idempotencyKey: validated.idempotencyKey || validated.clientRequestId || validated.requestId, // ✅ Prioridad a requestId
    requestId: validated.requestId, // ✅ Preservar ID
    eventData: validated.eventData,
    userId,
    isV2: format === "v2_clean",
    _meta: {
      format,
      originalOutcome: validated.outcome,
      originalBetType: validated.betType,
      originalIsRealMode: validated.isRealMode,
      normalizedAt: new Date().toISOString()
    }
  };

  // SECURITY: Anti-Dusting Check
  if (normalized.stakeMicro < MIN_BET_AMOUNT_MICRO) {
      logger.warn('SECURITY_AUDIT: Dusting blocked', { 
          context: 'normalizeBetPayload', 
          uid: userId, 
          stakeMicro: normalized.stakeMicro,
          min: MIN_BET_AMOUNT_MICRO 
      });
      throw new functions.https.HttpsError('invalid-argument', 'Monto ilegal detectado: El mínimo es 0.50 USDT');
  }

  logger.info("normalizedPayload", {
    userId,
    eventId: normalized.eventId,
    selection: normalized.selection,
    side: normalized.side,
    mode: normalized.mode,
    stakeMicro: normalized.stakeMicro,
    format,
    isV2: normalized.isV2
  });

  return normalized;
}

export function resolveBalance(userData: admin.firestore.DocumentData, mode: 'REAL' | 'VIRTUAL') {
  const candidates = mode === 'REAL'
    ? ['balanceMicro', 'balance', 'main_balance']
    : ['virtualBalanceMicro', 'virtual_balance'];

  logger.info('resolveBalance:debug', { mode, candidates, userData });

  let current = 0;
  for (const field of candidates) {
    if (typeof userData[field] === 'number') {
      current = userData[field];
      break;
    }
  }

  return { fields: candidates, current };
}

export function applyBalanceUpdate(
  txn: admin.firestore.Transaction,
  userRef: admin.firestore.DocumentReference,
  fields: string[],
  delta: number
) {
  const updates: Record<string, admin.firestore.FieldValue> = {};
  for (const field of fields) {
    updates[field] = admin.firestore.FieldValue.increment(delta);
  }
  updates.updatedAt = admin.firestore.FieldValue.serverTimestamp();
  txn.update(userRef, updates);
}

export async function withIdempotency<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const idemRef = db.collection('idempotency').doc(key);

  return await db.runTransaction(async (txn) => {
    const snap = await txn.get(idemRef);

    if (snap.exists) {
      const data = snap.data() || {};
      if (data.result !== undefined) {
        logger.info('idempotency:hit', { key });
        return data.result as T;
      }
      throw new functions.https.HttpsError('aborted', 'Request duplicado en proceso');
    }

    txn.set(idemRef, {
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_DAYS * 24 * 60 * 60 * 1000),
      inProgress: true
    });

    const result = await fn();

    txn.set(idemRef, {
      result,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_DAYS * 24 * 60 * 60 * 1000),
      inProgress: false
    });

    return result;
  });
}
