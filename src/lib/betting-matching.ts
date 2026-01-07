// Sistema de matching de apuestas P2P
import { db, auth, functions } from './firebase';
import { normalizeTimestamp } from './utils';

export type BettingMode = 'real' | 'virtual';

export interface MatchBetRequest {
  betId: string;
  stakeMicro: number;
}

export interface MatchBetResponse {
  success: boolean;
  matchId?: string;
  message?: string;
  error?: string;
  backUserId?: string;
  layUserId?: string;
  eventId?: string;
  stakeMicro?: number;
  mode?: string;
}

// Bet interface (camelCase, as used in frontend)
export interface Bet {
  id: string;
  userId: string;
  eventId: string;
  sport: string;
  homeTeam: string;
  awayTeam: string;
  selection: 'home' | 'draw' | 'away';
  odds: number;
  stakeMicro: number;
  liabilityMicro: number;
  filledMicro: number;
  status: 'open' | 'matched' | 'cancelled' | 'settled_win' | 'settled_loss';
  createdAt: string;
  updatedAt: string;
  cutoffTime?: string | null;
  settlementTime?: string | null;
  mode?: string;
  [key: string]: any;
}
import { collection, query, where, onSnapshot, QueryConstraint, getDocs, addDoc, Timestamp, doc, runTransaction, limit, orderBy } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';

/**
 * Procesa los datos crudos de Firestore y los convierte a la interfaz Bet
 */
function processBetData(data: any, id: string): Bet {
  const side = (data.side || 'back').toLowerCase() as 'back' | 'lay';
  const selection = (data.selection || 'home').toLowerCase();
  const mode = (data.mode || 'virtual').toLowerCase() as 'real' | 'virtual';
  
  // Lógica para determinar resultado si no está explícito pero tenemos el resultado del evento
  let result = data.result;
  let profitMicro = data.profitMicro;

  if (!result && data.status === 'settled' && data.eventResult) {
    const eventResult = data.eventResult.toLowerCase();
    if (side === 'back') {
      result = selection === eventResult ? 'won' : 'lost';
    } else {
      // Lay gana si la selección NO es el resultado (ej: Lay Home gana si sale Draw o Away)
      result = selection !== eventResult ? 'won' : 'lost';
    }
  }

  // Calcular profit estimado si no está guardado
  if (profitMicro === undefined && result && data.status === 'settled') {
    const filled = Number(data.filledMicro || data.stakeMicro || 0); // Asumimos full fill si no hay dato
    const odds = Number(data.odds || 0);
    const COMMISSION = 0.09;

    if (result === 'won') {
      if (side === 'back') {
        // Ganancia bruta = Stake * (Odds - 1)
        const gross = filled * (odds - 1);
        profitMicro = Math.round(gross * (1 - COMMISSION));
      } else {
        // Lay gana el stake del backer (que es igual a mi stake en la DB para simplificación, o calculado)
        // En este modelo, stakeMicro es el stake del Backer.
        // Ganancia bruta = Stake del Backer
        profitMicro = Math.round(filled * (1 - COMMISSION));
      }
    } else {
      // Perdida
      if (side === 'back') {
        profitMicro = -filled;
      } else {
        // Lay pierde el liability
        // Liability = Stake * (Odds - 1)
        profitMicro = -Math.round(filled * (odds - 1));
      }
    }
  }

  return {
    // Spread primero para que los campos procesados tengan prioridad
    ...data,
    id: id,
    userId: data.userId,
    eventId: data.eventId,
    sport: data.sport || 'unknown',
    homeTeam: data.homeTeam || 'Unknown Home',
    awayTeam: data.awayTeam || 'Unknown Away',
    selection: selection,
    side: side,
    odds: Number(data.odds),
    stakeMicro: Number(data.stakeMicro),
    liabilityMicro: Number(data.liabilityMicro || 0),
    filledMicro: Number(data.filledMicro || 0),
    status: data.status,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    cutoffTime: data.cutoffTime ?? null,
    settlementTime: data.settlementTime ?? null,
    mode: mode,
    matchedWith: data.matchedWith,
    matchedAt: data.matchedAt,
    result: result,
    profitMicro: profitMicro,
    fillId: data.fillId,
    eventResult: data.eventResult,
  };
}

/**
 * Suscribirse a apuestas disponibles para hacer match (reactivo)
 * Llama al callback cada vez que cambian las apuestas opuestas disponibles.
 */
export function subscribeToMatchableBets(
  eventId: string,
  selection: 'home' | 'draw' | 'away',
  excludeUserId: string | undefined,
  mode: string | undefined,
  callback: (bets: Bet[]) => void,
  limitCount: number = 20,
  sortConfig: { field: string, direction: 'asc' | 'desc' } = { field: 'odds', direction: 'desc' },
  mySide: 'back' | 'lay' = 'back' // ✅ Nuevo parámetro: Mi intención
): () => void {
  // Determinar selections opuestas
  // Si yo soy BACK, busco LAY de la misma selección.
  // Si yo soy LAY, busco BACK de la misma selección.
  const matchableSelections: ('home' | 'draw' | 'away')[] = [selection];
  
  // Si yo soy BACK, busco 'LAY'. Si yo soy LAY, busco 'BACK'.
  const targetSides = mySide === 'back' ? ['LAY', 'lay'] : ['BACK', 'back'];

  const constraints: QueryConstraint[] = [
    where('eventId', '==', eventId),
    where('status', '==', 'open'),
    where('side', 'in', targetSides), 
    where('selection', 'in', matchableSelections),
  ];
  if (mode) {
    constraints.push(where('mode', '==', mode.toUpperCase()));
  }

  // Aplicar ordenamiento dinámico
  // Nota: Esto requerirá índices compuestos en Firestore
  constraints.push(orderBy(sortConfig.field, sortConfig.direction));
  
  // Siempre ordenar por fecha como criterio secundario para consistencia
  if (sortConfig.field !== 'createdAt') {
    constraints.push(orderBy('createdAt', 'asc'));
  }

  // Aplicar límite dinámico
  constraints.push(limit(limitCount));

  const betsRef = collection(db, 'bets');
  const q = query(betsRef, ...constraints);
  
  const unsubscribe = onSnapshot(q, (snapshot) => {
    const bets: Bet[] = [];
    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      if (excludeUserId && data.userId === excludeUserId) return;
      // Convert snake_case to camelCase for compatibility
      bets.push({
        id: docSnap.id,
        userId: data.userId,
        eventId: data.eventId,
        sport: data.sport,
        homeTeam: data.homeTeam,
        awayTeam: data.awayTeam,
        selection: data.selection,
        odds: data.odds,
        stakeMicro: data.stakeMicro,
        liabilityMicro: data.liabilityMicro,
        filledMicro: data.filledMicro,
        status: data.status,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
        cutoffTime: data.cutoffTime ?? null,
        settlementTime: data.settlementTime ?? null,
        mode: data.mode,
        ...data,
      });
    });
    
    // El ordenamiento ya viene de Firestore, pero mantenemos el sort en memoria
    // por si acaso llegan desordenados por actualizaciones de snapshot (aunque Firestore suele mantener orden)
    // O para manejar campos calculados si fuera necesario.
    // Por ahora confiamos en el orden de Firestore.
    
    callback(bets);
  }, (error) => {
    console.error("Error en suscripción de apuestas:", error);
    // Si falla por falta de índice, podríamos intentar una query sin ordenamiento como fallback
    // pero por ahora dejamos que falle para que el desarrollador cree el índice.
  });
  return unsubscribe;
}

/**
 * Suscribirse a TODAS las apuestas abiertas de un evento (DEBUG)
 */
export function subscribeToAllEventBets(
  eventId: string,
  mode: string | undefined,
  callback: (bets: Bet[]) => void
): () => void {
  // console.log(`🔌 Suscribiendo a TODAS las apuestas para evento ${eventId}, mode: ${mode}`);
  const constraints: QueryConstraint[] = [
    where('eventId', '==', eventId),
    where('status', '==', 'open'),
  ];
  if (mode) {
    // Buscar tanto en minúsculas como en mayúsculas
    constraints.push(where('mode', 'in', [mode.toLowerCase(), mode.toUpperCase()]));
  }

  const betsRef = collection(db, 'bets');
  const q = query(betsRef, ...constraints);
  
  return onSnapshot(q, (snapshot) => {
    console.log(`📦 Snapshot recibido en subscribeToAllEventBets. Docs: ${snapshot.size}`);
    const bets: Bet[] = [];
    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      try {
        bets.push(processBetData(data, docSnap.id));
      } catch (e) {
        console.error("Error procesando apuesta:", e);
      }
    });
    callback(bets);
  });
}

/**
 * Buscar apuestas disponibles para hacer match (Modelo B: Bote de Apuestas Opuestas)
 * Para un usuario que quiere apostar BACK a "A", encuentra apuestas BACK de "B" o "C".
 */
export async function findMatchableBets(
  eventId: string,
  selection: 'home' | 'draw' | 'away',
  maxOdds: number, // Este parámetro puede necesitar reevaluación para este modelo
  excludeUserId?: string,
  mode?: BettingMode
): Promise<Bet[]> {
  try {
    console.log('🔍 ===== BUSCANDO APUESTAS OPUESTAS (MODELO B) =====');
    console.log(`   Event ID: ${eventId}`);
    console.log(`   Tu Selección (para apostar A FAVOR): ${selection}`);
    console.log(`   Exclude User: ${excludeUserId}`);
    console.log(`   Mode: ${mode}`);

    // Determinar selections opuestas
    const oppositeSelections: ('home' | 'draw' | 'away')[] = 
      selection === 'home' 
        ? ['away', 'draw']
        : selection === 'away' 
          ? ['home', 'draw']
          : ['home', 'away'];

    console.log(`   Buscando apuestas A FAVOR de: ${oppositeSelections.join(', ')}`);

    const betsRef = collection(db, 'bets');
    
    let q = query(
      betsRef,
      where('eventId', '==', eventId),
      where('status', '==', 'open'),
      where('side', '==', 'BACK'), // ✅ Backend V2 usa 'BACK' en mayúsculas
      where('selection', 'in', oppositeSelections) // De las selecciones opuestas
    );

    if (mode) {
      q = query(q, where('mode', '==', mode.toUpperCase())); // ✅ Backend V2 usa 'REAL'/'VIRTUAL'
    }

    console.log('   Ejecutando query en Firestore...');
    const snapshot = await getDocs(q);
    console.log(`   Documentos encontrados: ${snapshot.size}`);

    const bets: Bet[] = [];

    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      
      if (excludeUserId && data.userId === excludeUserId) {
        return;
      }
      
      bets.push(processBetData(data, docSnap.id));
    });

    // Ordenar: mejor cuota primero (más alta), luego por fecha
    bets.sort((a, b) => {
      if (b.odds !== a.odds) return b.odds - a.odds;
      return normalizeTimestamp(a.createdAt).getTime() - normalizeTimestamp(b.createdAt).getTime();
    });

    const limitedBets = bets.slice(0, 20);

    console.log(`✅ Apuestas opuestas encontradas: ${limitedBets.length}`);
    console.log('======================================================\n');

    return limitedBets;
  } catch (error) {
    console.error('❌ Error buscando apuestas opuestas:', error);
    if (error instanceof Error) {
      if (error.message.includes('requires an index')) {
        console.error('   🚨 ¡ERROR DE ÍNDICE! Revisa la configuración de índices en Firestore.');
      }
      console.error('   Error message:', error.message);
    }
    return [];
  }
}

/**
 * Crear notificación para un usuario
 */
async function createNotification(
  userId: string,
  type: 'match' | 'settled_won' | 'settled_lost' | 'expiring' | 'cancelled',
  title: string,
  message: string,
  betId: string,
  eventName?: string,
  amount?: number
): Promise<void> {
  try {
    const notificationsRef = collection(db, 'notifications');
    await addDoc(notificationsRef, {
      userId,
      type,
      title,
      message,
      betId,
      eventName,
      amount,
      read: false,
      createdAt: Timestamp.now(),
    });
  } catch (error) {
    console.error('Error creando notificación:', error);
  }
}

/**
 * Hacer match con una apuesta existente (tomar el lado LAY) CON actualización de balance
 * @deprecated Usar acceptBet de Cloud Functions
 */
export async function matchBet(params: MatchBetRequest): Promise<MatchBetResponse> {
  throw new Error('Usar acceptBet Cloud Function en su lugar');
  /*
  try {
    const user = auth.currentUser;
    if (!user) {

      return {
        success: false,
        error: 'Usuario no autenticado',
      };
    }

    const { betId, stakeMicro } = params;

    // Validaciones
    if (!betId || stakeMicro < 1_000000) {
      return {
        success: false,
        error: 'Datos inválidos',
      };
    }

    // Usar transacción para garantizar consistencia
    const result = await runTransaction(db, async (transaction) => {
      const betRef = doc(db, 'bets', betId);
      const betDoc = await transaction.get(betRef);

      if (!betDoc.exists()) {
        throw new Error('Apuesta no encontrada');
      }

      const betData = betDoc.data() as Bet;

      // Validar que la apuesta está disponible
      if (betData.status !== 'open') {
        throw new Error('Esta apuesta ya no está disponible');
      }

      // No puedes hacer match con tu propia apuesta
      if (betData.userId === user.uid) {
        throw new Error('No puedes hacer match con tu propia apuesta');
      }

      // Validar que el stake coincide
      if (stakeMicro !== betData.stakeMicro) {
        throw new Error('El monto debe coincidir exactamente con la apuesta original');
      }

      // Calcular liability del LAY (lo que arriesga el que hace match)
      // LAY arriesga: stake * (odds - 1)
      const layLiabilityMicro = Math.round(betData.stakeMicro * (betData.odds - 1));

      // Obtener documento del usuario que hace match (LAY)
      const layUserRef = doc(db, 'users', user.uid);
      const layUserDoc = await transaction.get(layUserRef);

      if (!layUserDoc.exists()) {
        throw new Error('Usuario no encontrado en la base de datos');
      }

      const layUserData = layUserDoc.data();
      
      // Determinar qué campo de balance usar según el modo
      const balanceField = betData.mode === 'real' ? 'balanceMicro' : 'virtualBalanceMicro';
      const currentBalanceMicro = layUserData[balanceField] || 0;

      // Verificar que tenga balance suficiente para cubrir el liability
      if (currentBalanceMicro < layLiabilityMicro) {
        throw new Error(`Balance insuficiente. Necesitas ${(layLiabilityMicro / 1_000000).toFixed(2)} ${betData.mode === 'real' ? 'USDT' : 'vUSDT'} para hacer match`);
      }

      // Crear apuesta LAY (lado opuesto) con el mismo modo
      const layBetData = {
        userId: user.uid,
        eventId: betData.eventId,
        selection: betData.selection,
        side: 'lay',
        odds: betData.odds,
        stakeMicro: betData.stakeMicro, // El stake del BACK
        liabilityMicro: layLiabilityMicro, // Lo que arriesga el LAY
        mode: betData.mode, // Heredar el modo de la apuesta BACK
        status: 'matched',
        matchedWith: betId, // Referencia a la apuesta BACK
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      };

      // Agregar la apuesta LAY
      const layBetRef = doc(collection(db, 'bets'));
      transaction.set(layBetRef, layBetData);

      // Actualizar la apuesta BACK original a "matched"
      transaction.update(betRef, {
        status: 'matched',
        matchedWith: layBetRef.id,
        matchedAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });

      // Actualizar balance del usuario LAY (restar el liability)
      const newBalanceMicro = currentBalanceMicro - layLiabilityMicro;
      transaction.update(layUserRef, {
        [balanceField]: newBalanceMicro,
        updatedAt: Timestamp.now(),
      });

      console.log(`✅ Match exitoso y balance actualizado`);
      console.log(`   Usuario LAY: ${user.uid}`);
      console.log(`   Balance anterior: ${(currentBalanceMicro / 1_000000).toFixed(2)} ${betData.mode === 'real' ? 'USDT' : 'vUSDT'}`);
      console.log(`   Balance nuevo: ${(newBalanceMicro / 1_000000).toFixed(2)} ${betData.mode === 'real' ? 'USDT' : 'vUSDT'}`);

      return {
        success: true,
        matchId: layBetRef.id,
        message: 'Match exitoso',
        backUserId: betData.userId,
        layUserId: user.uid,
        eventId: betData.eventId,
        stakeMicro: betData.stakeMicro,
        mode: betData.mode,
      };
    });

    // Crear notificaciones para ambos usuarios DESPUÉS de la transacción
    if (result.success && result.backUserId && result.layUserId) {
      const stakeUsdt = (result.stakeMicro || 0) / 1_000000;
      const currencyLabel = result.mode === 'real' ? 'USDT' : 'vUSDT';

      // Notificación para el usuario que creó la apuesta BACK
      await createNotification(
        result.backUserId,
        'match',
        '🎯 ¡Tu apuesta fue emparejada!',
        `Alguien hizo match con tu apuesta de ${stakeUsdt.toFixed(2)} ${currencyLabel}`,
        betId,
        undefined,
        result.stakeMicro
      );

      // Notificación para el usuario que hizo el match (LAY)
      await createNotification(
        result.layUserId,
        'match',
        '🎯 ¡Match exitoso!',
        `Has hecho match con una apuesta de ${stakeUsdt.toFixed(2)} ${currencyLabel}`,
        result.matchId || '',
        undefined,
        result.stakeMicro
      );
    }

    console.log('✅ Match exitoso:', result);
    return result;
  } catch (error) {
    console.error('❌ Error en matchBet:', error);
    
    if (error instanceof Error) {
      return {
        success: false,
        error: error.message,
      };
    }
    
    return {
      success: false,
      error: 'Error desconocido al hacer match',
    };
  }
  */
}

/**
 * Obtener todas las apuestas de un usuario
 */
export async function getUserBets(userId: string, mode?: BettingMode): Promise<Bet[]> {
  try {
    console.log('📋 ===== OBTENIENDO APUESTAS DEL USUARIO =====');
    console.log(`   User ID: ${userId}`);
    console.log(`   Mode filter: ${mode || 'all'}`);

    const betsRef = collection(db, 'bets');
    
    // 1. Query para apuestas donde soy el CREADOR (Maker)
    let qMaker = query(
      betsRef,
      where('userId', '==', userId)
    );

    // 2. Query para apuestas donde soy el ACEPTANTE (Taker/MatchedWith)
    // ⚠️ IMPORTANTE: Con el nuevo sistema de acceptBetV2, el aceptante tiene su propia apuesta LAY
    // por lo que aparecerá en la query 1 (userId == me).
    // Mantenemos esta query SOLO para compatibilidad con apuestas antiguas.
    let qTaker = query(
      betsRef,
      where('matchedWith', '==', userId)
    );

    // Filtrar por modo si se proporciona
    if (mode) {
      const modes = [mode.toLowerCase(), mode.toUpperCase()];
      qMaker = query(qMaker, where('mode', 'in', modes));
      qTaker = query(qTaker, where('mode', 'in', modes));
    }

    // 3. Query para FILLS donde soy Maker o Taker (Para desglose de parciales)
    // Esto permite ver cada match individual como una "apuesta" separada
    const fillsRef = collection(db, 'fills');
    let qFillsMaker = query(fillsRef, where('makerUserId', '==', userId));
    let qFillsTaker = query(fillsRef, where('takerUserId', '==', userId));
    
    // Compatibilidad Legacy
    let qFillsLegacyBack = query(fillsRef, where('sideBackUserId', '==', userId));
    let qFillsLegacyLay = query(fillsRef, where('sideLayUserId', '==', userId));

    if (mode) {
      const modes = [mode.toLowerCase(), mode.toUpperCase()];
      // Nota: Fills suelen tener 'mode' en minúscula o mayúscula, mejor filtrar en memoria si es complejo
      // Pero intentemos filtrar si es posible. Fills usan 'mode'
      qFillsMaker = query(qFillsMaker, where('mode', 'in', modes));
      qFillsTaker = query(qFillsTaker, where('mode', 'in', modes));
    }

    console.log('   Ejecutando queries en Firestore...');
    const [makerSnap, takerSnap, fillsMakerSnap, fillsTakerSnap, fillsLegacyBackSnap, fillsLegacyLaySnap] = await Promise.all([
      getDocs(qMaker),
      getDocs(qTaker),
      getDocs(qFillsMaker),
      getDocs(qFillsTaker),
      getDocs(qFillsLegacyBack),
      getDocs(qFillsLegacyLay)
    ]);
    
    console.log(`   Maker docs: ${makerSnap.size}, Taker docs: ${takerSnap.size}`);
    console.log(`   Fills docs: ${fillsMakerSnap.size + fillsTakerSnap.size + fillsLegacyBackSnap.size + fillsLegacyLaySnap.size}`);

    // COMBINE ALL FILLS
    const allFills = [
        ...fillsMakerSnap.docs,
        ...fillsTakerSnap.docs,
        ...fillsLegacyBackSnap.docs,
        ...fillsLegacyLaySnap.docs
    ];

    const bets: Bet[] = [];
    const processedBetIds = new Set<string>(); // Para evitar duplicados
    const processedFillIds = new Set<string>(); // ✅ Para evitar duplicados en el nuevo sistema (V2)

    // Helper para procesar fills y convertirlos en "Bet" objects virtuales
    const processFillAsBet = (fillDoc: any): Bet | null => {
      const data = fillDoc.data();
      if (processedFillIds.has(fillDoc.id)) return null;
      
      // Determinar mi rol y side
      let mySide: 'back' | 'lay' = 'back';
      let isMaker = false;

      if (data.makerUserId === userId) {
        isMaker = true;
        mySide = data.makerSide || 'back'; // Si no existe makerSide, asumir back (legacy)
      } else if (data.takerUserId === userId) {
        isMaker = false;
        // Si soy taker, mi side es el opuesto al maker
        const makerSide = data.makerSide || 'back';
        mySide = makerSide === 'back' ? 'lay' : 'back';
      } else if (data.sideBackUserId === userId) {
        mySide = 'back';
      } else if (data.sideLayUserId === userId) {
        mySide = 'lay';
      } else {
        return null; // No soy parte de este fill
      }

      // Crear objeto Bet virtual
      const bet: Bet = {
        id: `fill_${fillDoc.id}`, // ID virtual
        userId: userId,
        eventId: data.eventId,
        sport: 'unknown', // Se llenará con eventInfo
        homeTeam: 'Unknown', // Se llenará con eventInfo
        awayTeam: 'Unknown', // Se llenará con eventInfo
        selection: data.selection,
        side: mySide,
        odds: Number(data.odds),
        stakeMicro: Number(data.stakeMicro || data.matchedStakeMicro || 0),
        liabilityMicro: Number(data.liabilityMicro || 0),
        filledMicro: Number(data.stakeMicro || data.matchedStakeMicro || 0), // Full filled por definición
        status: (data.status === 'settled' || data.status === 'voided' || data.status === 'reverted' || data.status === 'cancelled') 
          ? (data.status === 'reverted' ? 'cancelled' : data.status) 
          : 'matched', // Fills siempre están matched o settled
        createdAt: data.createdAt,
        updatedAt: data.createdAt,
        mode: data.mode,
        matchedWith: isMaker ? (data.takerUserId || data.sideLayUserId) : (data.makerUserId || data.sideBackUserId),
        matchedAt: data.createdAt,
        result: data.winner ? (data.winner === userId ? 'won' : 'lost') : undefined,
        profitMicro: data.winner === userId ? data.netWinMicro : (data.loser === userId ? -Number(data.stakeMicro) : undefined), // Aprox
        fillId: fillDoc.id,
        isVirtualFill: true // Flag para UI
      };
      
      processedFillIds.add(fillDoc.id);
      return bet;
    };

    // RE-ESTRATEGIA DE VISUALIZACIÓN "PADRE E HIJOS" (SOLICITADA POR USUARIO)
    // 1. Recolectar todos los Fills primero (ya hecho en allFills).
    // 2. Identificar qué Fills pertenecen a qué Maker Bet.
    const fillsByMakerBetId = new Map<string, Bet[]>();
    
    // Limpiamos 'bets' array para reconstruirlo ordenadamente
    const fillBets = [...bets]; // Guardamos los fills procesados
    bets.length = 0; // Reset
    
    // Indexar fills por betId_maker
    allFills.forEach(doc => {
        const d = doc.data();
        if (d.betId_maker) {
            const existing = fillsByMakerBetId.get(d.betId_maker) || [];
            // Encontrar el objeto Bet ya procesado correspondiente a este fill
            const processedFill = fillBets.find(b => b.fillId === doc.id);
            if (processedFill) {
                existing.push(processedFill);
                fillsByMakerBetId.set(d.betId_maker, existing);
            }
        }
    });

    // Procesar apuestas Maker (Directas)
    makerSnap.forEach((docSnap) => {
      const data = docSnap.data();
      const filled = Number(data.filledStakeMicro || 0);
      const stake = Number(data.stakeMicro || 0);
      const remaining = Number(data.remainingMicro !== undefined ? data.remainingMicro : (stake - filled));
      
      const bet = processBetData(data, docSnap.id);
      
      // ENRIQUECIMIENTO PARA UI
      bet.originalStakeMicro = stake;
      bet.filledMicro = filled;
      bet.remainingMicro = remaining;
      
      // Lógica de Estado Visual
      if (remaining <= 0 && filled > 0) {
          // CASO: COMPLETAMENTE LLENA
          // "si la apuesta de fills parciales fuera tomada por completo si solo seria 1 apuesta."
          // -> Mostramos SOLO la Madre (consolidada).
          // -> NO mostramos los fills individuales en la lista principal.
          bet.status = 'matched';
          bet.isPartiallyMatched = false;
          
          // Agregamos la madre
          bets.push(bet);
          
          // Marcamos los fills de esta madre para NO agregarlos a la lista principal
          const childFills = fillsByMakerBetId.get(docSnap.id) || [];
          childFills.forEach(f => f.isHiddenChild = true);
          
      } else if (filled > 0 && remaining > 0) {
          // CASO: PARCIALMENTE LLENA
          // "Usuario A ve una 'apuesta confirmada' de 500... y su orden original... pendiente 2000"
          // -> Mostramos la Madre (como Pendiente/Parcial).
          // -> Mostramos los Fills (como Matched).
          
          bet.status = 'open';
          bet.isPartiallyMatched = true;
          
          bets.push(bet);
          // Los fills se agregarán después si no tienen isHiddenChild
      } else {
          // CASO: VACÍA O CANCELADA
          bets.push(bet);
      }
      
      processedBetIds.add(docSnap.id);
    });

    // Procesar apuestas Taker (Legacy)
    takerSnap.forEach((docSnap) => {
      // Si ya procesamos esta apuesta (porque soy el dueño), saltarla
      if (processedBetIds.has(docSnap.id)) return;

      const data = docSnap.data();

      // ✅ FIX: Si la apuesta tiene un fillId que ya procesamos en las apuestas Maker,
      // significa que ya tenemos nuestra propia copia de la apuesta (sistema V2)
      // y no necesitamos procesar la contraparte.
      if (data.fillId && processedFillIds.has(data.fillId)) {
        console.log(`   🚫 Saltando Taker Bet ${docSnap.id} porque ya existe su contraparte Maker (Fill ID: ${data.fillId})`);
        return;
      }

      // Si la apuesta tiene un betLayId vinculado, significa que es del sistema nuevo
      // y ya deberíamos haber encontrado mi apuesta LAY en la query de Maker.
      // Si estoy aquí, es porque soy el matchedWith de una apuesta BACK antigua
      // O soy el matchedWith de una apuesta BACK nueva pero por alguna razón no encontré mi LAY bet.
      
      console.log(`   🔄 Procesando Taker Bet ${docSnap.id} (Compatibilidad):`, data);
      
      const originalBet = processBetData(data, docSnap.id);
      
      // Invertir el lado (Si tomé una apuesta BACK, soy LAY)
      const mySide = originalBet.side === 'back' ? 'lay' : 'back';
      
      // Calcular mi liability si soy LAY
      let myLiability = 0;
      if (mySide === 'lay') {
        // Liability = Stake * (Odds - 1)
        myLiability = Math.round(originalBet.stakeMicro * (originalBet.odds - 1));
      } else {
        // Si soy BACK (tomé un LAY), mi liability es 0 (arriesgo stake)
        myLiability = 0;
      }

      bets.push({
        ...originalBet,
        side: mySide,
        liabilityMicro: myLiability,
        // Mantener stakeMicro original (es la base del cálculo)
      });
    });

    // Ordenar por fecha descendente
    bets.sort((a, b) => normalizeTimestamp(b.createdAt).getTime() - normalizeTimestamp(a.createdAt).getTime());

    console.log(`✅ Total apuestas del usuario: ${bets.length}`);
    console.log('==========================================\n');

    return bets;
  } catch (error) {
    console.error('❌ Error obteniendo apuestas del usuario:', error);
    if (error instanceof Error) {
      console.error('   Error message:', error.message);
      console.error('   Error stack:', error.stack);
    }
    return [];
  }
}

/**
 * Cancelar una apuesta abierta CON devolución de balance
 */
export async function cancelBet(betId: string): Promise<MatchBetResponse> {
  try {
    const user = auth.currentUser;
    if (!user) {
      return {
        success: false,
        error: 'Usuario no autenticado',
      };
    }

    console.log(`🔄 Solicitando cancelación de apuesta ${betId} vía Cloud Function...`);
    
    const cancelBetFn = httpsCallable(functions, 'cancelBetV2');
    const result: any = await cancelBetFn({ betId });

    console.log(`✅ Apuesta cancelada exitosamente:`, result.data);

    return {
      success: true,
      message: 'Apuesta cancelada exitosamente',
    };

  } catch (error: any) {
    console.error('❌ Error cancelando apuesta:', error);
    
    // Extraer mensaje de error legible de Firebase Functions
    let errorMessage = 'Error desconocido al cancelar';
    if (error.message) errorMessage = error.message;
    if (error.details && error.details.message) errorMessage = error.details.message;

    return {
      success: false,
      error: errorMessage,
    };
  }
}

/**
 * Suscribe al conteo total de apuestas abiertas para un evento
 */
export function subscribeToEventBetCount(
  eventId: string,
  mode: 'real' | 'virtual',
  callback: (count: number) => void
) {
  const betsRef = collection(db, 'bets');
  // Buscar tanto en minúsculas como en mayúsculas para asegurar compatibilidad
  const modes = [mode.toLowerCase(), mode.toUpperCase()];

  const q = query(
    betsRef,
    where('eventId', '==', eventId),
    where('status', '==', 'open'),
    where('mode', 'in', modes)
  );

  return onSnapshot(q, (snapshot) => {
    callback(snapshot.size);
  });
}
