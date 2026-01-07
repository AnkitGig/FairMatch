// Servicio para consultar apuestas del usuario
import { db } from './firebase';
import { 
  collection, 
  query, 
  where, 
  orderBy, 
  getDocs,
  QuerySnapshot,
  DocumentData,
  Timestamp 
} from 'firebase/firestore';

export interface UserBet {
  id: string;
  eventId: string;
  eventName: string; // "Team A vs Team B"
  category: string; // "ESP", "ENG", etc.
  selection: 'home' | 'draw' | 'away';
  selectionName: string; // "Team A", "Empate", "Team B"
  odds: number;
  stakeMicro: number;
  liabilityMicro: number;
  remainingStakeMicro: number;
  status: 'open' | 'matched' | 'cancelled' | 'settled';
  result?: 'won' | 'lost' | 'void';
  profitMicro?: number; // Ganancia/pérdida neta
  createdAt: Timestamp;
  settledAt?: Timestamp;
}

export interface BetStats {
  totalBets: number;
  activeBets: number;
  settledBets: number;
  totalStakedMicro: number;
  totalProfitMicro: number;
  winRate: number; // Porcentaje de apuestas ganadas
  roi: number; // Return on Investment en %
}

/**
 * Convertir micro-USDT a USDT
 */
function microToUsdt(micro: number): number {
  return micro / 1_000000;
}

/**
 * Obtener todas las apuestas del usuario
 */
export async function getUserBets(userId: string): Promise<UserBet[]> {
  try {
    const betsRef = collection(db, 'bets');
    const q = query(
      betsRef,
      where('userId', '==', userId),
      orderBy('createdAt', 'desc')
    );

    const snapshot: QuerySnapshot<DocumentData> = await getDocs(q);
    const bets: UserBet[] = [];

    snapshot.forEach((doc) => {
      const data = doc.data();
      
      // Construir nombre del evento (simplificado, en producción vendría de la colección events)
      const eventName = `Event ${data.eventId.slice(-4)}`;
      
      // Construir nombre de la selección
      let selectionName = '';
      if (data.selection === 'home') selectionName = 'Local';
      else if (data.selection === 'away') selectionName = 'Visitante';
      else selectionName = 'Empate';

      bets.push({
        id: doc.id,
        eventId: data.eventId,
        eventName,
        category: data.category || 'N/A',
        selection: data.selection,
        selectionName,
        odds: data.odds,
        stakeMicro: data.stakeMicro,
        liabilityMicro: data.liabilityMicro,
        remainingStakeMicro: data.remainingStakeMicro,
        status: data.status,
        result: data.result,
        profitMicro: data.profitMicro,
        createdAt: data.createdAt,
        settledAt: data.settledAt,
      });
    });

    return bets;
  } catch (error) {
    console.error('Error obteniendo apuestas del usuario:', error);
    return [];
  }
}

/**
 * Filtrar apuestas por estado
 */
export function filterBetsByStatus(
  bets: UserBet[],
  status: 'all' | 'open' | 'matched' | 'settled' | 'won' | 'lost'
): UserBet[] {
  if (status === 'all') return bets;
  
  if (status === 'won') {
    return bets.filter(bet => bet.status === 'settled' && bet.result === 'won');
  }
  
  if (status === 'lost') {
    return bets.filter(bet => bet.status === 'settled' && bet.result === 'lost');
  }
  
  return bets.filter(bet => bet.status === status);
}

/**
 * Calcular estadísticas del usuario
 */
export function calculateBetStats(bets: UserBet[]): BetStats {
  const totalBets = bets.length;
  const activeBets = bets.filter(b => b.status === 'open' || b.status === 'matched').length;
  const settledBets = bets.filter(b => b.status === 'settled').length;
  
  const totalStakedMicro = bets.reduce((sum, bet) => sum + bet.stakeMicro, 0);
  const totalProfitMicro = bets
    .filter(b => b.status === 'settled' && b.profitMicro !== undefined)
    .reduce((sum, bet) => sum + (bet.profitMicro || 0), 0);
  
  const wonBets = bets.filter(b => b.status === 'settled' && b.result === 'won').length;
  const winRate = settledBets > 0 ? (wonBets / settledBets) * 100 : 0;
  
  const roi = totalStakedMicro > 0 ? (totalProfitMicro / totalStakedMicro) * 100 : 0;

  return {
    totalBets,
    activeBets,
    settledBets,
    totalStakedMicro,
    totalProfitMicro,
    winRate,
    roi,
  };
}

/**
 * Formatear micro-USDT como string con signo
 */
export function formatProfitMicro(micro: number): string {
  const usdt = microToUsdt(micro);
  if (usdt > 0) return `+${usdt.toFixed(2)}`;
  return usdt.toFixed(2);
}