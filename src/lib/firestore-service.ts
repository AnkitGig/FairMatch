// Servicio de Firestore para escuchar órdenes en tiempo real
import { db } from './firebase';
import { 
  collection, 
  query, 
  where, 
  onSnapshot, 
  orderBy, 
  limit,
  Timestamp,
  QuerySnapshot,
  DocumentData,
  doc,
  getDoc
} from 'firebase/firestore';

export interface FirestoreBet {
  id: string;
  eventId: string;
  eventName: string;
  category: string;
  userId: string;
  selection: 'home' | 'draw' | 'away';
  odds: number;
  stakeMicro: number;
  liabilityMicro: number;
  remainingStakeMicro: number;
  status: 'open' | 'matched' | 'cancelled' | 'settled';
  createdAt: Timestamp;
  cutoffAt: Timestamp;
}

export interface EventData {
  id: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  category: string;
  startTime: Timestamp;
}

export interface OppositeOrder {
  id: string;
  userId: string;
  userAlias: string;
  odds: number;
  liquidityAvailable: number; // en USDT
  timeRemaining: number; // en segundos hasta cutoff
  roi: number; // ROI estimado en %
  eventName: string; // Nombre real del evento
  homeTeam?: string;
  awayTeam?: string;
  league?: string;
}

/**
 * Obtener la selección opuesta para hacer match
 */
function getOppositeSelection(selection: 'home' | 'draw' | 'away'): ('home' | 'draw' | 'away')[] {
  // Si selecciona HOME, buscar órdenes de AWAY
  if (selection === 'home') return ['away'];
  // Si selecciona AWAY, buscar órdenes de HOME
  if (selection === 'away') return ['home'];
  // Si selecciona DRAW, buscar órdenes de HOME y AWAY
  return ['home', 'away'];
}

/**
 * Convertir micro-USDT a USDT
 */
function microToUsdt(micro: number): number {
  return micro / 1_000000;
}

/**
 * Generar alias anónimo para usuario
 */
function generateUserAlias(userId: string): string {
  // Tomar los últimos 4 caracteres del userId
  const suffix = userId.slice(-4);
  return `Usuario#${suffix}`;
}

/**
 * Obtener información del evento desde Firestore
 */
async function getEventData(eventId: string): Promise<EventData | null> {
  try {
    const eventRef = doc(db, 'events', eventId);
    const eventDoc = await getDoc(eventRef);
    
    if (!eventDoc.exists()) {
      return null;
    }
    
    const data = eventDoc.data();
    return {
      id: eventDoc.id,
      homeTeam: data.homeTeam || 'Equipo Local',
      awayTeam: data.awayTeam || 'Equipo Visitante',
      league: data.league || 'Liga',
      category: data.category || 'Otros',
      startTime: data.startTime,
    };
  } catch (error) {
    console.error('Error obteniendo datos del evento:', error);
    return null;
  }
}

/**
 * Convertir documento de Firestore a OppositeOrder
 */
async function firestoreBetToOppositeOrder(bet: FirestoreBet, now: number): Promise<OppositeOrder> {
  const cutoffTimestamp = bet.cutoffAt.toMillis();
  const timeRemaining = Math.max(0, Math.floor((cutoffTimestamp - now) / 1000));
  const liquidityAvailable = microToUsdt(bet.remainingStakeMicro);
  const roi = ((bet.odds - 1) / bet.odds) * 100;

  // Intentar obtener datos reales del evento
  const eventData = await getEventData(bet.eventId);
  
  let eventName = bet.eventName;
  let homeTeam: string | undefined;
  let awayTeam: string | undefined;
  let league: string | undefined;

  if (eventData) {
    eventName = `${eventData.homeTeam} vs ${eventData.awayTeam}`;
    homeTeam = eventData.homeTeam;
    awayTeam = eventData.awayTeam;
    league = eventData.league;
  }

  return {
    id: bet.id,
    userId: bet.userId,
    userAlias: generateUserAlias(bet.userId),
    odds: bet.odds,
    liquidityAvailable,
    timeRemaining,
    roi: Number(roi.toFixed(2)),
    eventName,
    homeTeam,
    awayTeam,
    league,
  };
}

/**
 * Escuchar órdenes opuestas disponibles en tiempo real
 * @param eventId - ID del evento
 * @param selection - Selección del usuario (home/draw/away)
 * @param callback - Función que se llama cuando hay cambios
 * @returns Función para cancelar la suscripción
 */
export function listenToOppositeOrders(
  eventId: string,
  selection: 'home' | 'draw' | 'away',
  callback: (orders: OppositeOrder[]) => void
): () => void {
  const oppositeSelections = getOppositeSelection(selection);
  
  // Crear query para órdenes opuestas abiertas
  const betsRef = collection(db, 'bets');
  const q = query(
    betsRef,
    where('eventId', '==', eventId),
    where('selection', 'in', oppositeSelections),
    where('status', '==', 'open'),
    where('remainingStakeMicro', '>', 0),
    orderBy('remainingStakeMicro', 'desc'), // Ordenar por mayor liquidez
    limit(20) // Limitar a 20 órdenes
  );

  // Suscribirse a cambios en tiempo real
  const unsubscribe = onSnapshot(
    q,
    async (snapshot: QuerySnapshot<DocumentData>) => {
      const now = Date.now();
      const orders: OppositeOrder[] = [];

      // Procesar cada documento
      const promises = snapshot.docs.map(async (doc) => {
        const data = doc.data() as Omit<FirestoreBet, 'id'>;
        const bet: FirestoreBet = {
          id: doc.id,
          ...data,
        };

        // Filtrar órdenes que ya pasaron el cutoff
        const cutoffTimestamp = bet.cutoffAt.toMillis();
        if (cutoffTimestamp > now) {
          return await firestoreBetToOppositeOrder(bet, now);
        }
        return null;
      });

      const results = await Promise.all(promises);
      orders.push(...results.filter((order): order is OppositeOrder => order !== null));

      // Ordenar por: 1) mejor cuota, 2) mayor liquidez
      orders.sort((a, b) => {
        if (Math.abs(a.odds - b.odds) > 0.05) return b.odds - a.odds;
        return b.liquidityAvailable - a.liquidityAvailable;
      });

      callback(orders);
    },
    (error) => {
      console.error('Error escuchando órdenes:', error);
      // En caso de error, devolver array vacío
      callback([]);
    }
  );

  return unsubscribe;
}

/**
 * Escuchar una orden específica en tiempo real
 * @param betId - ID de la apuesta
 * @param callback - Función que se llama cuando hay cambios
 * @returns Función para cancelar la suscripción
 */
export function listenToBet(
  betId: string,
  callback: (bet: FirestoreBet | null) => void
): () => void {
  const betsRef = collection(db, 'bets');
  const q = query(betsRef, where('__name__', '==', betId));

  const unsubscribe = onSnapshot(
    q,
    (snapshot: QuerySnapshot<DocumentData>) => {
      if (snapshot.empty) {
        callback(null);
        return;
      }

      const doc = snapshot.docs[0];
      const data = doc.data() as Omit<FirestoreBet, 'id'>;
      const bet: FirestoreBet = {
        id: doc.id,
        ...data,
      };

      callback(bet);
    },
    (error) => {
      console.error('Error escuchando apuesta:', error);
      callback(null);
    }
  );

  return unsubscribe;
}