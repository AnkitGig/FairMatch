import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { settleEventInternal } from '../bets/settlement';
import { OddsApiService } from '../services/oddsApi';
import { runResultCheck } from '../scheduler/results';

// Asegurar inicialización de admin si no existe
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// Emails de administradores cargados desde variables de entorno
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map(e => e.trim()).filter(e => e);

async function isAdmin(uid: string): Promise<boolean> {
  try {
    const userRecord = await admin.auth().getUser(uid);
    return ADMIN_EMAILS.includes(userRecord.email || '');
  } catch (e) {
    return false;
  }
}

export const getDashboardMetrics = functions.https.onCall(async (data: any, context: any) => {
  // AUTENTICACIÓN MANUAL ROBUSTA
  let uid: string;

  try {
    // console.log('🔍 DEBUG BACKEND - Data recibida:', JSON.stringify(data, null, 2)); // REMOVED: Circular structure risk
    console.log('🔍 DEBUG BACKEND - Context auth:', context.auth ? 'PRESENT' : 'MISSING');
    
    // 1. Intentar obtener UID del contexto estándar (si funciona)
    if (context.auth) {
      uid = context.auth.uid;
    } 
    // 2. Si falla, buscar token explícito en data (con tolerancia a estructura)
    else {
      // Buscar token en data.token, data.data.token, o data.idToken
      const token = data.token || (data.data && data.data.token) || data.idToken;
      
      if (token) {
        console.log('🔐 Validando token explícito...');
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
        console.log('✅ Token válido para:', uid);
      } else {
        console.error('❌ No se encontró token en data:', Object.keys(data));
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }

    // 3. Verificar permisos de Admin
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }

  } catch (error: any) {
    console.error('❌ Auth Error:', error);
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  // EXTRACT CURRENCY FILTER
  const currency = data.currency || (data.data && data.data.currency) || 'vUSDT';
  const timeRange = data.timeRange || (data.data && data.data.timeRange) || '24h';
  console.log(`📊 Calculating metrics for currency: ${currency}, range: ${timeRange}`);

  // LÓGICA DE NEGOCIO (Métricas)
  const now = new Date();
  let startDate = new Date();

  // Calcular fecha de inicio según rango
  switch (timeRange) {
    case '24h': startDate.setHours(now.getHours() - 24); break;
    case '48h': startDate.setHours(now.getHours() - 48); break;
    case '7d': startDate.setDate(now.getDate() - 7); break;
    case '14d': startDate.setDate(now.getDate() - 14); break;
    case '30d': startDate.setDate(now.getDate() - 30); break;
    case 'all': startDate = new Date(0); break; // Inicio de los tiempos
    default: startDate.setHours(now.getHours() - 24); // Default 24h
  }

  const startDateTimestamp = admin.firestore.Timestamp.fromDate(startDate);

  // Inicializar valores por defecto
  let totalSettlements = 0;
  let failedSettlements = 0;
  let autoSettlements = 0;
  let manualSettlements = 0;
  // let totalCommissionsMicro = 0; // Unused
  let filteredCommissionsMicro = 0;
  let filteredCommissionsCount = 0;
  let pendingEventsCount = 0;

  try {
    // 1. Settlements Filtrados (Optimizado: Fetch único y cálculo en memoria)
    const settlementsColl = db.collection('settlementLogs');
    const filteredSettlementsQuery = settlementsColl.where('timestamp', '>=', startDateTimestamp);

    try {
      const snapshot = await filteredSettlementsQuery.get();
      totalSettlements = snapshot.size;

      // Procesar en memoria para evitar índices compuestos complejos
      const logs = snapshot.docs.map(doc => doc.data());
      
      failedSettlements = logs.filter(l => l.status === 'error').length;
      autoSettlements = logs.filter(l => l.autoSettled === true).length;
      
      // Manual Settlements: Use adminActions collection to count ONLY admin-initiated actions
      try {
        const adminActionsSnap = await db.collection('adminActions')
          .where('timestamp', '>=', startDateTimestamp)
          .get();
        
        const manualActions = adminActionsSnap.docs
          .map(d => d.data())
          .filter(a => a.action === 'manual_settlement');

        if (manualActions.length === 0) {
          manualSettlements = 0;
        } else {
          let manualCount = 0;
          // Check currency for each manual action
          const checks = manualActions.map(async (action) => {
              const eventId = action.eventId;
              if (!eventId) return;

              // Check if there were bets in this currency for this event
              const betsCheck = await db.collection('bets')
                  .where('eventId', '==', eventId)
                  .where('currency', '==', currency)
                  .limit(1)
                  .get();
              
              if (!betsCheck.empty) {
                  manualCount++;
              }
          });
          
          await Promise.all(checks);
          manualSettlements = manualCount;
        }
      } catch (e) {
        console.warn('Error calculating manual settlements from adminActions:', e);
        manualSettlements = 0;
      }

    } catch (e) {
      console.error('Error calculating settlement metrics:', e);
      // Fallback values
      totalSettlements = 0;
      autoSettlements = 0;
      manualSettlements = 0;
    }

    // 2. Comisiones (Optimizado con Aggregations + Fallback Robusto)
    const commissionsColl = db.collection('commissionLedger');
    
    // Filter by currency
    let commissionsQuery = commissionsColl.where('currency', '==', currency);
    let filteredCommissionsQuery = commissionsQuery.where('createdAt', '>=', startDateTimestamp);
    
    // A. Total Commissions (Siempre total histórico para referencia, o podríamos filtrarlo también si se quisiera)
    // Mantenemos Total Histórico en una variable aparte si se necesita, pero el dashboard muestra "Comisiones (24h)"
    // Ahora mostrará "Comisiones (Rango)"
    
    // B. Filtered Commissions
    try {
      const filteredCommissionsSnap = await filteredCommissionsQuery.aggregate({
        totalAmount: admin.firestore.AggregateField.sum('amountMicro'),
        count: admin.firestore.AggregateField.count()
      }).get();
      filteredCommissionsMicro = filteredCommissionsSnap.data().totalAmount || 0;
      filteredCommissionsCount = filteredCommissionsSnap.data().count || 0;
    } catch (e) { 
      console.warn('Error fetching filtered commissions (Aggregation), trying fallback:', e);
      try {
        // Fallback: Fetch by currency only (uses simple index) and filter in memory
        const fallbackSnap = await commissionsQuery.limit(500).get(); 
        
        fallbackSnap.forEach(doc => {
          const d = doc.data();
          const createdAt = d.createdAt ? (d.createdAt.toDate ? d.createdAt.toDate() : new Date(d.createdAt)) : null;
          
          // Filter in memory
          if (createdAt && createdAt >= startDate) {
            filteredCommissionsMicro += (d.amountMicro || 0);
            filteredCommissionsCount++;
          }
        });
      } catch (e2) { console.error('Filtered commissions fallback failed:', e2); }
    }

    // 3. Eventos Pendientes (SIEMPRE TODOS, Opción B)
    try {
      const pendingEventsSnap = await db.collection('events')
        .where('status', '==', 'active')
        .where('kickoffAt', '<=', now.toISOString())
        .where('resultChecked', '==', false)
        .get();
      pendingEventsCount = pendingEventsSnap.size;
    } catch (e) { console.warn('Error fetching pending events:', e); }

  } catch (error) {
    console.error('Error general calculando métricas:', error);
    // No lanzamos error para permitir que el dashboard cargue aunque sea con ceros
  }

  // 4. Performance
  let performanceData: any = {};
  try {
    const performanceSnap = await db.collection('systemMetrics').doc('performance').get();
    performanceData = performanceSnap.data() || {};
  } catch (e) { console.warn('Error fetching performance metrics:', e); }

  return {
    settlements: {
      total: totalSettlements,
      automated: autoSettlements,
      manual: manualSettlements,
      failed: failedSettlements,
      successRate: totalSettlements > 0 ? 
        ((totalSettlements - failedSettlements) / totalSettlements) * 100 : 100
    },
    financial: {
      totalCommissions: filteredCommissionsMicro / 1000000, // Usamos el filtrado como total en este contexto
      todayCommissions: filteredCommissionsMicro / 1000000, // Mantenemos compatibilidad de nombre
      averageCommission: filteredCommissionsCount > 0 ?
        (filteredCommissionsMicro / filteredCommissionsCount) / 1000000 : 0
    },
    events: {
      pending: pendingEventsCount,
      processedToday: totalSettlements,
      autoSettlementRate: totalSettlements > 0 ? 
        (autoSettlements / totalSettlements) * 100 : 100
    },
    performance: {
      avgProcessingTime: performanceData.avgProcessingTime || 0,
      lastRun: performanceData.lastRun ? performanceData.lastRun.toDate() : null,
      nextRun: performanceData.nextRun ? performanceData.nextRun.toDate() : null
    }
  };
});

export const forceSettlement = functions.https.onCall(async (data: any, context: any) => {
  console.log('🔍 DEBUG FORCE SETTLEMENT - Data keys:', Object.keys(data));
  
  // AUTENTICACIÓN MANUAL ROBUSTA
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      const token = data.token || (data.data && data.data.token) || data.idToken;
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  // Extracción robusta de parámetros (manejando posible anidación)
  const eventId = data.eventId || (data.data && data.data.eventId);
  const outcome = data.outcome || (data.data && data.data.outcome);

  if (!eventId || !outcome) {
    console.error('❌ Missing parameters. Data:', JSON.stringify(data));
    throw new functions.https.HttpsError('invalid-argument', 'Missing eventId or outcome');
  }

  if (!['home', 'away', 'draw'].includes(outcome)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid outcome');
  }

  try {
    // isAuto = false (manual)
    const result = await settleEventInternal(eventId, outcome, false);

    // Log de acción manual
    await db.collection('adminActions').add({
      adminId: uid,
      action: 'manual_settlement',
      eventId,
      outcome,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
      result: 'success',
      details: result
    });

    return { success: true, ...result };
  } catch (error: any) {
    console.error('Force settlement error:', error);
    
    await db.collection('adminActions').add({
      adminId: uid,
      action: 'manual_settlement',
      eventId,
      outcome,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
      result: 'error',
      error: error.message
    });

    throw new functions.https.HttpsError('internal', error.message || 'Internal error');
  }
});

export const resetEventForReSettlement = functions.https.onCall(async (data: any, context: any) => {
  // AUTENTICACIÓN MANUAL ROBUSTA
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      const token = data.token || (data.data && data.data.token) || data.idToken;
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  const eventId = data.eventId || (data.data && data.data.eventId);

  if (!eventId) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing eventId');
  }

  try {
    console.log(`🔄 Resetting event ${eventId} for re-settlement...`);

    // 1. Resetear Fills (Apuestas Matcheadas)
    const fillsSnap = await db.collection('fills').where('eventId', '==', eventId).get();
    const batch = db.batch();
    let count = 0;

    fillsSnap.docs.forEach(doc => {
      batch.update(doc.ref, {
        status: 'open',
        settledAt: admin.firestore.FieldValue.delete(),
        winner: admin.firestore.FieldValue.delete(),
        loser: admin.firestore.FieldValue.delete(),
        grossWinMicro: admin.firestore.FieldValue.delete(),
        commissionMicro: admin.firestore.FieldValue.delete(),
        netWinMicro: admin.firestore.FieldValue.delete()
      });
      count++;
    });

    // 2. Resetear Evento
    const eventRef = db.collection('events').doc(eventId);
    batch.update(eventRef, {
      status: 'active', // O 'upcoming'/'SCHEDULED' dependiendo de tu lógica, pero 'active' permite settlement
      marketClosed: false,
      winner: admin.firestore.FieldValue.delete(),
      settledAt: admin.firestore.FieldValue.delete(),
      resultChecked: false
    });

    await batch.commit();
    console.log(`✅ Reset complete. ${count} fills reopened.`);

    return { success: true, fillsReset: count };

  } catch (error: any) {
    console.error('Reset error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const cleanupBets = functions.https.onCall(async (data: any, context: any) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'User must be logged in');
  }

  if (!await isAdmin(context.auth.uid)) {
    throw new functions.https.HttpsError('permission-denied', 'Admin only');
  }

  try {
    console.log('🧹 Starting cleanup of bets and fills...');
    
    // Delete 'bets' collection
    const betsRef = db.collection('bets');
    const betsSnapshot = await betsRef.limit(500).get();
    const betsBatch = db.batch();
    betsSnapshot.docs.forEach((doc) => {
      betsBatch.delete(doc.ref);
    });
    await betsBatch.commit();
    console.log(`Deleted ${betsSnapshot.size} bets.`);

    // Delete 'fills' collection
    const fillsRef = db.collection('fills');
    const fillsSnapshot = await fillsRef.limit(500).get();
    const fillsBatch = db.batch();
    fillsSnapshot.docs.forEach((doc) => {
      fillsBatch.delete(doc.ref);
    });
    await fillsBatch.commit();
    console.log(`Deleted ${fillsSnapshot.size} fills.`);

    // Note: This is a simple batch delete for up to 500 docs. 
    // For larger collections, we should use recursiveDelete or a loop.
    // Given this is a test environment, 500 is likely enough.
    
    return { 
      success: true, 
      deletedBets: betsSnapshot.size, 
      deletedFills: fillsSnapshot.size 
    };

  } catch (error: any) {
    console.error('Cleanup error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const seedPastEvent = functions.https.onCall(async (data: any, context: any) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'User must be logged in');
  }

  if (!await isAdmin(context.auth.uid)) {
    throw new functions.https.HttpsError('permission-denied', 'Admin only');
  }

  try {
    const eventId = `EVT-PAST-${Date.now()}`;
    // 3 hours ago
    const threeHoursAgo = new Date(Date.now() - (3 * 60 * 60 * 1000));

    // Create Event
    await db.collection('events').doc(eventId).set({
      id: eventId,
      homeTeam: "Past Team A",
      awayTeam: "Past Team B",
      league: "Test League",
      sport: "football",
      startTime: admin.firestore.Timestamp.fromDate(threeHoursAgo), // CORREGIDO: Usar Timestamp
      status: "SCHEDULED",
      marketClosed: false,
      baseOdds: { home: 2.0, draw: 3.0, away: 4.0 },
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // Create Fill (Matched Bet)
    const fillId = `FILL-${Date.now()}`;
    await db.collection('fills').doc(fillId).set({
      id: fillId,
      eventId: eventId,
      status: 'open',
      makerUserId: 'testmaker',
      takerUserId: 'testtaker',
      selection: 'home',
      odds: 2.0,
      makerSide: 'BACK',
      matchedStakeMicro: 10000000, // 10 USDT
      mode: 'REAL',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    return { success: true, eventId, fillId };
  } catch (error: any) {
    console.error('Seed error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const createTestEventInminent = functions.https.onCall(async (data: any, context: any) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'User must be logged in');
  if (!await isAdmin(context.auth.uid)) throw new functions.https.HttpsError('permission-denied', 'Admin only');

  try {
    const now = Date.now();
    const startTimeMs = now + (2 * 60 * 1000); // 2 minutos en el futuro
    const startTimeDate = new Date(startTimeMs);
    const eventId = `TEST-AUTO-CLOSE-${now}`;

    await db.collection('events').doc(eventId).set({
      id: eventId,
      homeTeam: "Test Team A",
      awayTeam: "Test Team B",
      league: "Test League",
      sport: "soccer",
      startTime: admin.firestore.Timestamp.fromDate(startTimeDate),
      status: "active",
      marketClosed: false,
      baseOdds: { home: 2.0, draw: 3.0, away: 4.0 },
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    return { success: true, eventId, startTime: startTimeDate.toISOString() };
  } catch (error: any) {
    console.error('Create Test Event error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const getAdminBets = functions.https.onCall(async (data: any, context: any) => {
  // 1. Auth Check
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      const token = data.token || (data.data && data.data.token) || data.idToken;
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  try {
    const limit = data.limit || 50;
    const betId = data.betId;
    const email = data.email;
    const mode = data.mode || (data.data && data.data.mode) || 'VIRTUAL'; // Default to VIRTUAL
    const lastCreatedAt = data.lastCreatedAt || (data.data && data.data.lastCreatedAt);
    
    // 2. Query Bets
    let betsSnap;
    
    if (betId) {
      const doc = await db.collection('bets').doc(betId).get();
      if (!doc.exists) return { bets: [] };
      betsSnap = { empty: false, docs: [doc] };
    } else if (email) {
      // Buscar usuario por email
      const usersSnap = await db.collection('users').where('email', '==', email).limit(1).get();
      if (usersSnap.empty) return { bets: [] };
      const userId = usersSnap.docs[0].id;

      // Buscar apuestas del usuario (Simplificado para evitar índices complejos)
      let query = db.collection('bets')
        .where('userId', '==', userId)
        .orderBy('createdAt', 'desc');

      if (lastCreatedAt) {
        const date = new Date(lastCreatedAt);
        const timestamp = admin.firestore.Timestamp.fromDate(date);
        query = query.startAfter(timestamp);
      }

      const rawUserBets = await query.limit(limit * 2).get();

      // Filtrar en memoria por modo
      const filteredUserBets = rawUserBets.docs.filter(doc => {
        const d = doc.data();
        const docMode = d.mode || 'VIRTUAL';
        return docMode === mode;
      });

      betsSnap = { empty: filteredUserBets.length === 0, docs: filteredUserBets.slice(0, limit) };

    } else {
      // ESTRATEGIA SIN ÍNDICE COMPUESTO (TEMPORAL/ROBUSTA)
      // Traemos las últimas X apuestas generales y filtramos en memoria.
      // Esto usa el índice simple de 'createdAt' que siempre existe.
      const bufferLimit = limit * 5; // Traemos 5 veces más para asegurar tener suficientes del modo correcto
      
      let query = db.collection('bets').orderBy('createdAt', 'desc');

      if (lastCreatedAt) {
        const date = new Date(lastCreatedAt);
        const timestamp = admin.firestore.Timestamp.fromDate(date);
        query = query.startAfter(timestamp);
      }

      const rawBetsSnap = await query.limit(bufferLimit).get();

      // Filtrar en memoria
      const filteredDocs = rawBetsSnap.docs.filter(doc => {
        const d = doc.data();
        // Si no tiene modo, asumimos VIRTUAL para compatibilidad
        const docMode = d.mode || 'VIRTUAL'; 
        return docMode === mode;
      });

      // Aplicar límite final
      const finalDocs = filteredDocs.slice(0, limit);
      
      betsSnap = { empty: finalDocs.length === 0, docs: finalDocs };
    }

    if (betsSnap.empty) return { bets: [] };

    // 3. Collect IDs for batch fetching
    const userIds = new Set<string>();
    const eventIds = new Set<string>();
    const bets = betsSnap.docs.map((doc: any) => {
      const d = doc.data();
      if (d && d.userId) userIds.add(d.userId);
      if (d && d.eventId) eventIds.add(d.eventId);
      return { id: doc.id, ...(d || {}) };
    });

    // 4. Batch Fetch Users & Events
    const usersMap = new Map<string, any>();
    const eventsMap = new Map<string, any>();

    await Promise.all([
      // Fetch Users
      (async () => {
        if (userIds.size === 0) return;
        // Firestore 'in' query limit is 10. We might need to chunk or just fetch individually if many.
        // For simplicity in admin dashboard, let's fetch individually in parallel (up to a limit) or use getAll if available in admin SDK (db.getAll(...refs))
        const userRefs = Array.from(userIds).map(id => db.collection('users').doc(id));
        if (userRefs.length > 0) {
          const userSnaps = await db.getAll(...userRefs);
          userSnaps.forEach(snap => {
            if (snap.exists) usersMap.set(snap.id, snap.data());
          });
        }
      })(),
      // Fetch Events
      (async () => {
        if (eventIds.size === 0) return;
        const eventRefs = Array.from(eventIds).map(id => db.collection('events').doc(id));
        if (eventRefs.length > 0) {
          const eventSnaps = await db.getAll(...eventRefs);
          eventSnaps.forEach(snap => {
            if (snap.exists) eventsMap.set(snap.id, snap.data());
          });
        }
      })()
    ]);

    // 5. Enrich Bets
    const enrichedBets = bets.map((bet: any) => {
      const user = usersMap.get(bet.userId);
      const event = eventsMap.get(bet.eventId);
      
      return {
        ...bet,
        userEmail: user?.email || 'Unknown',
        userNickname: user?.nickname || 'Unknown',
        eventName: event ? `${event.homeTeam} vs ${event.awayTeam}` : 'Unknown Event',
        homeTeam: event?.homeTeam || 'Local',
        awayTeam: event?.awayTeam || 'Visitante',
        eventDate: event?.startTime ? (event.startTime.toDate ? event.startTime.toDate() : new Date(event.startTime)) : null,
        eventResult: event?.winner || null
      };
    });

    // Return bets AND the cursor for the next page
    // We use the createdAt of the last returned bet as the cursor
    const lastBet = enrichedBets[enrichedBets.length - 1];
    // Ensure we return a serializable format (ISO string)
    const nextCursor = lastBet && lastBet.createdAt 
      ? (lastBet.createdAt.toDate ? lastBet.createdAt.toDate().toISOString() : new Date(lastBet.createdAt).toISOString())
      : null;

    return { bets: enrichedBets, lastCreatedAt: nextCursor };

  } catch (error: any) {
    console.error('getAdminBets error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const debugOddsApi = functions.https.onCall(async (data: any, context: any) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'User must be logged in');
  }

  if (!await isAdmin(context.auth.uid)) {
    throw new functions.https.HttpsError('permission-denied', 'Admin only');
  }

  const { sportKey, eventId } = data;

  if (!sportKey || !eventId) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing sportKey or eventId');
  }

  try {
    const oddsService = new OddsApiService();
    const result = await oddsService.getRawScores(sportKey, eventId);
    return result;
  } catch (error: any) {
    console.error('Debug Odds API error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});



export const toggleAiVerification = functions.https.onCall(async (data: any, context: any) => {
  // AUTENTICACIÓN MANUAL ROBUSTA
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      const token = data.token || (data.data && data.data.token) || data.idToken;
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  const enabled = data.enabled || (data.data && data.data.enabled);
  
  if (typeof enabled !== 'boolean') {
     throw new functions.https.HttpsError('invalid-argument', 'enabled must be a boolean');
  }

  try {
    await db.collection('settings').doc('system').set({
      aiVerificationEnabled: enabled,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: uid
    }, { merge: true });

    console.log(`🤖 AI Verification toggled to: ${enabled} by ${uid}`);
    return { success: true, enabled };
  } catch (error: any) {
    console.error('Toggle AI error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const getSystemSettings = functions.https.onCall(async (data: any, context: any) => {
  // AUTENTICACIÓN MANUAL ROBUSTA
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      const token = data.token || (data.data && data.data.token) || data.idToken;
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  try {
    const doc = await db.collection('settings').doc('system').get();
    return doc.data() || { aiVerificationEnabled: false }; // Default to false if not set
  } catch (error: any) {
    console.error('Get Settings error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const getManualSettlementHistory = functions.https.onCall(async (data: any, context: any) => {
  // AUTENTICACIÓN MANUAL ROBUSTA
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      const token = data.token || (data.data && data.data.token) || data.idToken;
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  try {
    const limit = data.limit || 50;
    const lastTimestamp = data.lastTimestamp || (data.data && data.data.lastTimestamp);
    const timeRange = data.timeRange || (data.data && data.data.timeRange) || 'all';
    const searchQuery = data.searchQuery || (data.data && data.data.searchQuery) || '';

    // LÓGICA DE BÚSQUEDA AVANZADA
    if (searchQuery) {
        console.log(`🔍 Searching manual settlements for: "${searchQuery}"`);
        let targetEventIds: string[] = [];
        let targetAdminIds: string[] = [];

        // 1. Check if it's a Bet ID
        const betDoc = await db.collection('bets').doc(searchQuery).get();
        if (betDoc.exists) {
            const betData = betDoc.data();
            if (betData?.eventId) targetEventIds.push(betData.eventId);
        }

        // 2. Check if it's an Event ID (Direct match)
        // We don't need to fetch the event to know it's an ID candidate, but we can verify
        if (searchQuery.length > 10) { // Simple heuristic
             targetEventIds.push(searchQuery);
        }

        // 3. Search by Team Name (Prefix Search)
        // Note: Firestore is case-sensitive. We'll try exact case first.
        // Ideally we should store lowercase names for searching.
        const teamsQuery = await db.collection('events')
            .where('homeTeam', '>=', searchQuery)
            .where('homeTeam', '<=', searchQuery + '\uf8ff')
            .limit(10)
            .get();
        teamsQuery.forEach(d => targetEventIds.push(d.id));
        
        const teamsQueryAway = await db.collection('events')
            .where('awayTeam', '>=', searchQuery)
            .where('awayTeam', '<=', searchQuery + '\uf8ff')
            .limit(10)
            .get();
        teamsQueryAway.forEach(d => targetEventIds.push(d.id));

        // 4. Search by Admin Email
        if (searchQuery.includes('@')) {
            const userSnap = await db.collection('users').where('email', '==', searchQuery).limit(1).get();
            if (!userSnap.empty) {
                targetAdminIds.push(userSnap.docs[0].id);
            }
        }

        // 5. EXECUTE SEARCH QUERY
        // We need to query adminActions based on these IDs
        let actions: any[] = [];
        
        // Search by Event IDs
        if (targetEventIds.length > 0) {
            // Chunking for 'in' query limit (max 10)
            const uniqueEventIds = Array.from(new Set(targetEventIds)).slice(0, 10);
            const q = db.collection('adminActions')
                .where('action', '==', 'manual_settlement')
                .where('eventId', 'in', uniqueEventIds);
            const snap = await q.get();
            snap.forEach(d => actions.push({ id: d.id, ...d.data() }));
        }

        // Search by Admin IDs
        if (targetAdminIds.length > 0) {
            const q = db.collection('adminActions')
                .where('action', '==', 'manual_settlement')
                .where('adminId', 'in', targetAdminIds);
            const snap = await q.get();
            snap.forEach(d => actions.push({ id: d.id, ...d.data() }));
        }

        // Deduplicate
        const uniqueActions = Array.from(new Map(actions.map(item => [item.id, item])).values());
        
        // Enrich
        const eventIds = new Set<string>();
        uniqueActions.forEach((d: any) => {
          if (d.eventId) eventIds.add(d.eventId);
        });

        const eventsMap = new Map<string, any>();
        if (eventIds.size > 0) {
          const eventRefs = Array.from(eventIds).map(id => db.collection('events').doc(id));
          const eventSnaps = await db.getAll(...eventRefs);
          eventSnaps.forEach(snap => {
            if (snap.exists) eventsMap.set(snap.id, snap.data());
          });
        }

        const enrichedActions = uniqueActions.map((action: any) => {
          const event = eventsMap.get(action.eventId);
          return {
            ...action,
            eventName: event ? `${event.homeTeam} vs ${event.awayTeam}` : 'Unknown Event',
            eventDate: event?.startTime ? (event.startTime.toDate ? event.startTime.toDate() : new Date(event.startTime)) : null,
            timestamp: action.timestamp ? (action.timestamp.toDate ? action.timestamp.toDate() : new Date(action.timestamp)) : null
          };
        });

        return { actions: enrichedActions, lastTimestamp: null };
    }

    // --- COMPORTAMIENTO ORIGINAL (SIN BÚSQUEDA) ---

    // Calcular fecha de inicio según rango
    const now = new Date();
    let startDate = new Date(0); // Default all time

    if (timeRange !== 'all') {
      startDate = new Date();
      switch (timeRange) {
        case '24h': startDate.setHours(now.getHours() - 24); break;
        case '48h': startDate.setHours(now.getHours() - 48); break;
        case '7d': startDate.setDate(now.getDate() - 7); break;
        case '14d': startDate.setDate(now.getDate() - 14); break;
        case '30d': startDate.setDate(now.getDate() - 30); break;
      }
    }
    const startDateTimestamp = admin.firestore.Timestamp.fromDate(startDate);

    // Query simplificada para evitar índices compuestos complejos
    // Filtramos por timestamp primero (que es lo más restrictivo usualmente)
    let query = db.collection('adminActions')
      .orderBy('timestamp', 'desc')
      .where('timestamp', '>=', startDateTimestamp);

    if (lastTimestamp) {
      const date = new Date(lastTimestamp);
      const timestamp = admin.firestore.Timestamp.fromDate(date);
      query = query.startAfter(timestamp);
    }

    // Traemos un poco más para filtrar en memoria
    const snapshot = await query.limit(limit * 2).get();

    if (snapshot.empty) return { actions: [] };

    // Filtrar en memoria por 'action' == 'manual_settlement'
    let actions = snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter((d: any) => d.action === 'manual_settlement');
    
    // Aplicar límite real después del filtro
    actions = actions.slice(0, limit);

    // Enrich with Event Data
    const eventIds = new Set<string>();
    actions.forEach((d: any) => {
      if (d.eventId) eventIds.add(d.eventId);
    });

    const eventsMap = new Map<string, any>();
    if (eventIds.size > 0) {
      const eventRefs = Array.from(eventIds).map(id => db.collection('events').doc(id));
      const eventSnaps = await db.getAll(...eventRefs);
      eventSnaps.forEach(snap => {
        if (snap.exists) eventsMap.set(snap.id, snap.data());
      });
    }

    const enrichedActions = actions.map((action: any) => {
      const event = eventsMap.get(action.eventId);
      return {
        ...action,
        eventName: event ? `${event.homeTeam} vs ${event.awayTeam}` : 'Unknown Event',
        eventDate: event?.startTime ? (event.startTime.toDate ? event.startTime.toDate() : new Date(event.startTime)) : null,
        timestamp: action.timestamp ? (action.timestamp.toDate ? action.timestamp.toDate() : new Date(action.timestamp)) : null
      };
    });

    const lastAction = enrichedActions[enrichedActions.length - 1];
    const nextCursor = lastAction && lastAction.timestamp 
      ? lastAction.timestamp.toISOString()
      : null;

    return { actions: enrichedActions, lastTimestamp: nextCursor };

  } catch (error: any) {
    console.error('getManualSettlementHistory error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const getCommissionHistory = functions.https.onCall(async (data: any, context: any) => {
  // 1. Auth Check
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      const token = data.token || (data.data && data.data.token) || data.idToken;
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  try {
    const limit = data.limit || 50;
    const currency = data.currency || (data.data && data.data.currency) || 'vUSDT';
    const lastCreatedAt = data.lastCreatedAt || (data.data && data.data.lastCreatedAt);
    const email = data.email || (data.data && data.data.email); // NEW: Email filter
    
    console.log(`📊 Fetching commission history for ${currency} (Email: ${email || 'All'})...`);

    let commissions: any[] = [];
    let nextCursor = null;

    if (email) {
        // --- STRATEGY A: Filter by User (Email) ---
        // 1. Find user by email
        const userSnap = await db.collection('users').where('email', '==', email).limit(1).get();
        let userId = null;
        
        if (!userSnap.empty) {
            userId = userSnap.docs[0].id;
        } else {
            try {
                const userRecord = await admin.auth().getUserByEmail(email);
                userId = userRecord.uid;
            } catch (e) {
                console.warn(`User not found for email ${email}`);
            }
        }

        if (userId) {
            // Query by userId only (no ordering) to avoid index issues
            // LIMIT to 1000 to prevent OOM/Timeouts on large histories
            const userCommissionsSnap = await db.collection('commissionLedger')
                .where('userId', '==', userId)
                .limit(1000)
                .get();
            
            let userCommissions = userCommissionsSnap.docs.map(doc => ({
                id: doc.id,
                ...doc.data(),
                createdAt: doc.data().createdAt ? (doc.data().createdAt.toDate ? doc.data().createdAt.toDate().toISOString() : doc.data().createdAt) : null
            }));

            // Filter by currency in memory
            userCommissions = userCommissions.filter((c: any) => c.currency === currency);

            // Sort by createdAt desc in memory
            userCommissions.sort((a: any, b: any) => {
                const dateA = new Date(a.createdAt || 0).getTime();
                const dateB = new Date(b.createdAt || 0).getTime();
                return dateB - dateA;
            });

            // Apply pagination in memory
            if (lastCreatedAt) {
                const lastIndex = userCommissions.findIndex((c: any) => c.createdAt === lastCreatedAt);
                if (lastIndex !== -1) {
                    userCommissions = userCommissions.slice(lastIndex + 1);
                }
            }
            
            commissions = userCommissions.slice(0, limit);
            
            const lastComm = commissions[commissions.length - 1];
            nextCursor = lastComm && lastComm.createdAt ? lastComm.createdAt : null;

        } else {
            return { commissions: [] };
        }

    } else {
        // --- STRATEGY B: Global History (Default) ---
        let query = db.collection('commissionLedger')
          .where('currency', '==', currency)
          .orderBy('createdAt', 'desc');

        if (lastCreatedAt) {
          const date = new Date(lastCreatedAt);
          const timestamp = admin.firestore.Timestamp.fromDate(date);
          query = query.startAfter(timestamp);
        }

        const commissionsSnap = await query.limit(limit).get();
        
        commissions = commissionsSnap.docs.map(doc => {
          const d = doc.data();
          return { 
            id: doc.id, 
            ...d,
            createdAt: d.createdAt ? (d.createdAt.toDate ? d.createdAt.toDate().toISOString() : d.createdAt) : null
          };
        });

        const lastComm = commissions[commissions.length - 1];
        nextCursor = lastComm && lastComm.createdAt ? lastComm.createdAt : null;
    }

    if (commissions.length === 0) return { commissions: [] };

    // --- ENRICHMENT (Common) ---
    const eventIds = new Set<string>();
    const userIds = new Set<string>();

    commissions.forEach((comm: any) => {
      if (comm.fromEvent) eventIds.add(comm.fromEvent);
      if (comm.userId) userIds.add(comm.userId);
    });

    const eventsMap = new Map<string, any>();
    if (eventIds.size > 0) {
      const eventRefs = Array.from(eventIds).map(id => db.collection('events').doc(id));
      const eventSnaps = await db.getAll(...eventRefs);
      eventSnaps.forEach(snap => {
        if (snap.exists) eventsMap.set(snap.id, snap.data());
      });
    }

    const usersMap = new Map<string, string>();
    if (userIds.size > 0) {
        const userRefs = Array.from(userIds).map(id => db.collection('users').doc(id));
        const userSnaps = await db.getAll(...userRefs);
        
        // First pass: Firestore
        userSnaps.forEach(snap => {
            if (snap.exists) {
                const uData = snap.data();
                if (uData && uData.email) usersMap.set(snap.id, uData.email);
            }
        });

        // Second pass: Auth for missing emails
        const missingUserIds = Array.from(userIds).filter(id => !usersMap.has(id));
        if (missingUserIds.length > 0) {
            try {
                // getUsers supports up to 100 users
                const userRecords = await admin.auth().getUsers(
                    missingUserIds.map(uid => ({ uid }))
                );
                userRecords.users.forEach(rec => {
                    if (rec.email) usersMap.set(rec.uid, rec.email);
                });
            } catch (e) {
                console.warn('Error fetching auth users for commissions:', e);
            }
        }
    }

    const enrichedCommissions = commissions.map((comm: any) => {
      const event = eventsMap.get(comm.fromEvent);
      const email = comm.userId ? usersMap.get(comm.userId) : null;
      
      return {
        ...comm,
        eventName: event ? `${event.homeTeam} vs ${event.awayTeam}` : 'Unknown Event',
        eventDate: event?.startTime ? (event.startTime.toDate ? event.startTime.toDate().toISOString() : event.startTime) : null,
        userEmail: email || 'Unknown'
      };
    });

    return { commissions: enrichedCommissions, lastCreatedAt: nextCursor };

  } catch (error: any) {
    console.error('getCommissionHistory error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const getAdminBetDetails = functions.https.onCall(async (data: any, context: any) => {
  // 1. AUTHENTICATION
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      // Fallback for manual token passing if needed
      const token = data.token || (data.data && data.data.token);
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Auth failed: ' + error.message);
  }

  const betId = data.betId || (data.data && data.data.betId);
  const fillId = data.fillId || (data.data && data.data.fillId);

  if (!betId && !fillId) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing betId or fillId');
  }

  try {
    let targetBetId = betId;

    // Si nos dan fillId pero no betId, buscamos la apuesta asociada al fill
    if (!targetBetId && fillId) {
      const fillDoc = await db.collection('fills').doc(fillId).get();
      if (fillDoc.exists) {
        const fillData = fillDoc.data()!;
        // Priorizamos betId_maker (V2) o betBackId (V1)
        targetBetId = fillData.betId_maker || fillData.betBackId || fillData.betId_taker || fillData.betLayId;
      }
    }

    if (!targetBetId) {
      console.warn(`No bet found for fillId: ${fillId}`);
      return null;
    }

    // 2. FETCH BET
    const betDoc = await db.collection('bets').doc(targetBetId).get();
    if (!betDoc.exists) {
      return null;
    }
    const betData = betDoc.data()!;

    // 2.1 FETCH USER DETAILS
    let userEmail = 'Unknown';
    let userAlias = 'Unknown';
    if (betData.userId) {
        // Try Firestore first
        const userDoc = await db.collection('users').doc(betData.userId).get();
        if (userDoc.exists) {
            const uData = userDoc.data()!;
            userEmail = uData.email || 'Unknown';
            userAlias = uData.username || uData.displayName || uData.alias || 'Unknown';
        }
        
        // Fallback to Auth if missing
        if (userEmail === 'Unknown' || userAlias === 'Unknown') {
            try {
                const userRecord = await admin.auth().getUser(betData.userId);
                if (userEmail === 'Unknown') userEmail = userRecord.email || 'Unknown';
                if (userAlias === 'Unknown') userAlias = userRecord.displayName || 'Unknown';
            } catch (e) {
                console.warn(`Could not fetch auth user for ${betData.userId}`, e);
            }
        }
    }

    // 2.2 FETCH EVENT DETAILS
    let eventName = 'Unknown Event';
    let selectionName = betData.selection;
    let eventResult = null;
    let eventStatus = null;
    
    if (betData.eventId) {
        const eventDoc = await db.collection('events').doc(betData.eventId).get();
        if (eventDoc.exists) {
            const eventData = eventDoc.data()!;
            eventName = `${eventData.homeTeam} vs ${eventData.awayTeam}`;
            eventResult = eventData.result || null;
            eventStatus = eventData.status || null;
            
            // Derive selection name
            if (betData.selection === 'home') selectionName = eventData.homeTeam;
            else if (betData.selection === 'away') selectionName = eventData.awayTeam;
            else if (betData.selection === 'draw') selectionName = 'Empate';
        }
    }

    // 3. FETCH MATCHES (Counterparties) - UPDATED LOGIC
    // Try finding fills where this bet is maker
    let fillsSnap = await db.collection('fills')
      .where('betId_maker', '==', targetBetId)
      .get();
    
    let fills = fillsSnap.docs.map(d => d.data());
    
    // If no fills found as maker, try as taker
    if (fills.length === 0) {
        const fillsSnapTaker = await db.collection('fills')
          .where('betId_taker', '==', targetBetId)
          .get();
        fills = fillsSnapTaker.docs.map(d => d.data());
    }

    const matches = await Promise.all(fills.map(async (fill) => {
        // Determine counterparty
        const isMaker = fill.betId_maker === targetBetId;
        const counterpartyId = isMaker ? fill.takerUserId : fill.makerUserId;
        
        let cpEmail = 'Unknown';
        let cpAlias = 'Unknown';
        
        if (counterpartyId) {
            try {
                // Try Firestore first
                const cpDoc = await db.collection('users').doc(counterpartyId).get();
                if (cpDoc.exists) {
                    const cpData = cpDoc.data()!;
                    cpEmail = cpData.email || 'Unknown';
                    cpAlias = cpData.username || cpData.displayName || cpData.alias || 'Unknown';
                }
                
                // Fallback to Auth if missing
                if (cpEmail === 'Unknown' || cpAlias === 'Unknown') {
                    try {
                        const cpRecord = await admin.auth().getUser(counterpartyId);
                        if (cpEmail === 'Unknown') cpEmail = cpRecord.email || 'Unknown';
                        if (cpAlias === 'Unknown') cpAlias = cpRecord.displayName || 'Unknown';
                    } catch (e) {
                        // Ignore auth fetch errors
                    }
                }
            } catch (e) {
                console.error(`Error fetching user ${counterpartyId}`, e);
            }
        }

        return {
            id: fill.id,
            userId: counterpartyId || 'Unknown',
            userEmail: cpEmail,
            userAlias: cpAlias,
            amount: (fill.matchedStakeMicro || 0) / 1000000,
            percentage: 0, 
            timestamp: fill.createdAt, 
            status: 'completed'
        };
    }));

    // 4. RETURN COMPOSITE OBJECT
    // We return the raw data, the frontend will format it
    // Note: Timestamps are automatically serialized by onCall to { _seconds, _nanoseconds } or ISO strings
    return {
      id: betDoc.id,
      ...betData,
      userEmail,
      userAlias,
      eventName,
      selectionName,
      eventResult,
      eventStatus,
      matches // We attach matches directly to the response
    };

  } catch (error: any) {
    console.error('Error getting admin bet details:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const cleanupZombieEvents = functions.https.onCall(async (data: any, context: any) => {
  // AUTENTICACIÓN MANUAL ROBUSTA
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      const token = data.token || (data.data && data.data.token) || data.idToken;
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  try {
    console.log('🧟 Starting cleanup of Zombie Events...');
    const batch = db.batch();
    let count = 0;
    const MAX_BATCH_SIZE = 450; // Safety margin below 500

    // 1. Fetch all potentially active events
    const snapshot = await db.collection('events')
      .where('status', 'in', ['active', 'live', 'IN_PLAY', 'PENDING_RESULT', 'SCHEDULED'])
      .limit(1000)
      .get();

    console.log(`Found ${snapshot.size} active events. Scanning for zombies...`);

    for (const doc of snapshot.docs) {
      if (count >= MAX_BATCH_SIZE) break;

      const d = doc.data();
      const id = doc.id;
      
      // CRITERIA 1: Explicit Test Events
      const isTest = id.includes('SHADOW') || id.includes('TEST') || 
                     (d.league && (d.league.includes('Test') || d.league.includes('Shadow'))) ||
                     (d.homeTeam && d.homeTeam.includes('Test Team'));

      // CRITERIA 2: Very Old Events (e.g. > 7 days old and still active)
      const startTime = d.startTime ? (d.startTime.toDate ? d.startTime.toDate() : new Date(d.startTime)) : null;
      const isAncient = startTime && (Date.now() - startTime.getTime() > 7 * 24 * 60 * 60 * 1000);

      if (isTest || isAncient) {
         console.log(`Marking zombie event for cancellation: ${id} (Test: ${isTest}, Ancient: ${isAncient})`);
         batch.update(doc.ref, { 
           status: 'cancelled', 
           marketClosed: true,
           settledAt: admin.firestore.FieldValue.serverTimestamp(),
           notes: 'Auto-cancelled by cleanupZombieEvents (Zombie/Test)'
         });
         count++;
      }
    }

    if (count > 0) {
      await batch.commit();
      console.log(`✅ Successfully cleaned up ${count} zombie events.`);
    } else {
      console.log('✨ No zombie events found to clean.');
    }

    return { success: true, processed: count };

  } catch (error: any) {
    console.error('Cleanup Zombie error:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

export const triggerSettlementCheck = functions.https.onCall(async (data: any, context: any) => {
  // AUTENTICACIÓN MANUAL ROBUSTA
  let uid: string;
  try {
    if (context.auth) {
      uid = context.auth.uid;
    } else {
      const token = data.token || (data.data && data.data.token) || data.idToken;
      if (token) {
        const decodedToken = await admin.auth().verifyIdToken(token);
        uid = decodedToken.uid;
      } else {
        throw new functions.https.HttpsError('unauthenticated', 'User must be logged in (missing token)');
      }
    }
    if (!await isAdmin(uid)) {
      throw new functions.https.HttpsError('permission-denied', 'Admin only');
    }
  } catch (error: any) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication failed: ' + error.message);
  }

  console.log(`🤖 Admin ${uid} triggered manual Settlement Check (Odds API).`);

  try {
    // Pasamos force: true para saltar la restricción de 2 horas
    const logs = await runResultCheck({ force: true });
    return { success: true, logs };
  } catch (error: any) {
    console.error('Error in triggerSettlementCheck:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});
