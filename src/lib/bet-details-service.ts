// Servicio para obtener detalles completos de una apuesta
import { db } from './firebase';
import { doc, getDoc, collection, query, where, getDocs, Timestamp } from 'firebase/firestore';

export interface BetDetails {
  id: string;
  userId: string;
  userEmail?: string;
  eventId: string;
  eventName: string;
  category: string;
  marketType: string;
  selectionId: string;
  selectionName: string;
  side: 'back' | 'lay';
  odds: number;
  stakeMicro: number;
  liabilityMicro: number;
  filledMicro: number;
  status: 'open' | 'matched' | 'cancelled' | 'settled';
  result?: 'won' | 'lost';
  profitMicro?: number;
  payoutMicro?: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  settledAt?: Timestamp;
  matchedBetId?: string;
}

export interface EventDetails {
  id: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  category: string;
  startTime: Timestamp;
  status?: 'upcoming' | 'live' | 'finished';
  result?: {
    homeScore: number;
    awayScore: number;
    winner: 'home' | 'draw' | 'away';
  };
  liveScore?: { home: string; away: string };
}

export interface MatchHistory {
  id: string;
  userId: string;
  userAlias: string;
  amount: number; // en USDT
  percentage: number;
  timestamp: Timestamp;
  status: 'completed' | 'pending' | 'cancelled';
}

export interface TimelineEvent {
  type: 'created' | 'match_partial' | 'match_complete' | 'event_finished' | 'settled' | 'cancelled';
  timestamp: Timestamp;
  title: string;
  description: string;
  icon: string;
  completed: boolean;
}

/**
 * Obtener detalles completos de una apuesta
 */
export async function getBetDetails(betId: string): Promise<BetDetails | null> {
  try {
    const betRef = doc(db, 'bets', betId);
    const betDoc = await getDoc(betRef);

    if (!betDoc.exists()) {
      return null;
    }

    const data = betDoc.data();
    return {
      id: betDoc.id,
      ...data,
      side: data.side ? data.side.toLowerCase() : 'back',
    } as BetDetails;
  } catch (error) {
    console.error('Error obteniendo detalles de apuesta:', error);
    return null;
  }
}

/**
 * Obtener detalles del evento
 */
export async function getEventDetails(eventId: string): Promise<EventDetails | null> {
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
      status: data.status,
      result: data.result,
      liveScore: data.liveScore,
    };
  } catch (error) {
    console.error('Error obteniendo detalles del evento:', error);
    return null;
  }
}

/**
 * Obtener historial de matches (contrapartes)
 */
export async function getMatchHistory(betId: string, totalStakeMicro: number): Promise<MatchHistory[]> {
  try {
    // Buscar todas las apuestas que hicieron match con esta orden
    const betsRef = collection(db, 'bets');
    const q = query(betsRef, where('matchedBetId', '==', betId));
    const snapshot = await getDocs(q);

    const matches: MatchHistory[] = [];

    snapshot.forEach((doc) => {
      const data = doc.data();
      const amountUsdt = data.stakeMicro / 1_000000;
      const percentage = (data.stakeMicro / totalStakeMicro) * 100;

      matches.push({
        id: doc.id,
        userId: data.userId,
        userAlias: `Usuario#${data.userId.slice(-4)}`,
        amount: amountUsdt,
        percentage: Number(percentage.toFixed(1)),
        timestamp: data.createdAt,
        status: data.status === 'cancelled' ? 'cancelled' : 'completed',
      });
    });

    // Ordenar por timestamp
    matches.sort((a, b) => b.timestamp.toMillis() - a.timestamp.toMillis());

    return matches;
  } catch (error) {
    console.error('Error obteniendo historial de matches:', error);
    return [];
  }
}

/**
 * Generar timeline de eventos de la apuesta
 */
export function generateTimeline(bet: BetDetails, eventDetails: EventDetails | null, t: (key: string, options?: any) => string): TimelineEvent[] {
  const timeline: TimelineEvent[] = [];
  const now = Date.now();

  // 1. Orden Creada
  timeline.push({
    type: 'created',
    timestamp: bet.createdAt,
    title: t('timeline.created.title'),
    description: t('timeline.created.desc', { 
      amount: (bet.stakeMicro / 1_000000).toFixed(2), 
      odds: bet.odds.toFixed(2) 
    }),
    icon: '✅',
    completed: true,
  });

  // 2. Match Parcial o Completo
  if (bet.filledMicro > 0) {
    const percentage = (bet.filledMicro / bet.stakeMicro) * 100;
    const isComplete = percentage >= 99;

    if (isComplete) {
      timeline.push({
        type: 'match_complete',
        timestamp: bet.updatedAt,
        title: t('timeline.matchComplete.title'),
        description: t('timeline.matchComplete.desc'),
        icon: '✅',
        completed: true,
      });
    } else {
      timeline.push({
        type: 'match_partial',
        timestamp: bet.updatedAt,
        title: t('timeline.matchPartial.title', { percentage: percentage.toFixed(0) }),
        description: t('timeline.matchPartial.desc', {
          matched: (bet.filledMicro / 1_000000).toFixed(2),
          total: (bet.stakeMicro / 1_000000).toFixed(2)
        }),
        icon: '✅',
        completed: true,
      });
    }
  }

  // 3. Evento Finalizado
  if (eventDetails?.result) {
    timeline.push({
      type: 'event_finished',
      timestamp: eventDetails.startTime, // Aproximado
      title: t('timeline.eventFinished.title'),
      description: t('timeline.eventFinished.desc', {
        home: eventDetails.homeTeam,
        homeScore: eventDetails.result.homeScore,
        awayScore: eventDetails.result.awayScore,
        away: eventDetails.awayTeam
      }),
      icon: '✅',
      completed: true,
    });
  } else if (eventDetails?.startTime && eventDetails.startTime.toMillis() < now) {
    timeline.push({
      type: 'event_finished',
      timestamp: eventDetails.startTime,
      title: t('timeline.eventInProgress.title'),
      description: t('timeline.eventInProgress.desc'),
      icon: '⏳',
      completed: false,
    });
  } else if (eventDetails?.startTime) {
    timeline.push({
      type: 'event_finished',
      timestamp: eventDetails.startTime,
      title: t('timeline.waitingEvent.title'),
      description: t('timeline.waitingEvent.desc'),
      icon: '⏳',
      completed: false,
    });
  }

  // 4. Liquidada
  if (bet.status === 'settled' && bet.settledAt) {
    const won = bet.result === 'won';
    timeline.push({
      type: 'settled',
      timestamp: bet.settledAt,
      title: t('timeline.settled.title'),
      description: won
        ? t('timeline.settled.won', { amount: ((bet.profitMicro || 0) / 1_000000).toFixed(2) })
        : t('timeline.settled.lost', { amount: (Math.abs(bet.profitMicro || 0) / 1_000000).toFixed(2) }),
      icon: won ? '✅' : '❌',
      completed: true,
    });
  }

  // 5. Cancelada
  if (bet.status === 'cancelled') {
    timeline.push({
      type: 'cancelled',
      timestamp: bet.updatedAt,
      title: t('timeline.cancelled.title'),
      description: t('timeline.cancelled.desc'),
      icon: '🚫',
      completed: true,
    });
  }

  return timeline;
}

/**
 * Calcular ROI de la apuesta
 */
export function calculateBetROI(bet: BetDetails): number {
  if (bet.status !== 'settled' || !bet.profitMicro) return 0;
  const roi = (bet.profitMicro / bet.stakeMicro) * 100;
  return Number(roi.toFixed(2));
}

/**
 * Convertir micro-USDT a USDT
 */
export function microToUsdt(micro: number): string {
  return (micro / 1_000000).toFixed(2);
}