// Mock data para desarrollo local
// En producción, estos datos vendrán de The Odds API

export interface SportEvent {
  id: string;
  sport: string; // 'soccer', 'basketball', 'tennis', 'baseball', 'americanfootball', 'icehockey', 'mma'
  league: string; // Liga o país
  oddsApiSportKey?: string; // Clave técnica para settlement (ej: 'soccer_argentina_primera_division')
  category?: string;
  homeTeam: string;
  awayTeam: string;
  kickoffAt: number; // timestamp
  cutoffAt: number; // timestamp (T-2: 120s antes del kickoff)
  liveScore?: { home: string; away: string }; // Score en vivo o final
  status?: 'upcoming' | 'live' | 'finished'; // Estado del evento
  baseOdds: {
    home: number;
    draw?: number; // Solo para deportes con empate
    away: number;
  };
}

export interface Order {
  id: string;
  eventId: string;
  selection: 'home' | 'draw' | 'away';
  odds: number;
  stakeMicro: number; // en micro-USDT (1 USDT = 1,000,000 micro)
  liabilityMicro: number;
  createdAt: number;
  userId: string;
}

// Generar timestamps para los próximos 15 días
const now = Date.now();
const DAY_MS = 24 * 60 * 60 * 1000;

function randomDate(minDays: number, maxDays: number): number {
  const days = minDays + Math.random() * (maxDays - minDays);
  return now + days * DAY_MS;
}

function getCutoff(kickoff: number): number {
  return kickoff - 120 * 1000; // T-2: 120 segundos antes
}

// ========== FÚTBOL ==========
const SOCCER_EVENTS: SportEvent[] = [
  // Argentina
  {
    id: 'soc-arg-1',
    sport: 'soccer',
    league: 'ARG',
    homeTeam: 'River Plate',
    awayTeam: 'Boca Juniors',
    kickoffAt: randomDate(0.5, 2),
    cutoffAt: 0,
    baseOdds: { home: 2.1, draw: 3.2, away: 3.8 },
  },
  {
    id: 'soc-arg-2',
    sport: 'soccer',
    league: 'ARG',
    homeTeam: 'Racing Club',
    awayTeam: 'Independiente',
    kickoffAt: randomDate(2, 4),
    cutoffAt: 0,
    baseOdds: { home: 2.3, draw: 3.1, away: 3.4 },
  },
  {
    id: 'soc-arg-3',
    sport: 'soccer',
    league: 'ARG',
    homeTeam: 'San Lorenzo',
    awayTeam: 'Vélez Sarsfield',
    kickoffAt: randomDate(4, 6),
    cutoffAt: 0,
    baseOdds: { home: 2.5, draw: 3.0, away: 3.2 },
  },
  {
    id: 'soc-arg-4',
    sport: 'soccer',
    league: 'ARG',
    homeTeam: 'Estudiantes',
    awayTeam: 'Gimnasia',
    kickoffAt: randomDate(6, 8),
    cutoffAt: 0,
    baseOdds: { home: 2.2, draw: 3.3, away: 3.5 },
  },

  // España
  {
    id: 'soc-esp-1',
    sport: 'soccer',
    league: 'ESP',
    homeTeam: 'Real Madrid',
    awayTeam: 'Barcelona',
    kickoffAt: randomDate(1, 3),
    cutoffAt: 0,
    baseOdds: { home: 2.4, draw: 3.4, away: 3.0 },
  },
  {
    id: 'soc-esp-2',
    sport: 'soccer',
    league: 'ESP',
    homeTeam: 'Atlético Madrid',
    awayTeam: 'Sevilla',
    kickoffAt: randomDate(3, 5),
    cutoffAt: 0,
    baseOdds: { home: 2.0, draw: 3.2, away: 4.0 },
  },
  {
    id: 'soc-esp-3',
    sport: 'soccer',
    league: 'ESP',
    homeTeam: 'Valencia',
    awayTeam: 'Villarreal',
    kickoffAt: randomDate(5, 7),
    cutoffAt: 0,
    baseOdds: { home: 2.6, draw: 3.1, away: 2.9 },
  },
  {
    id: 'soc-esp-4',
    sport: 'soccer',
    league: 'ESP',
    homeTeam: 'Real Sociedad',
    awayTeam: 'Athletic Bilbao',
    kickoffAt: randomDate(7, 9),
    cutoffAt: 0,
    baseOdds: { home: 2.3, draw: 3.3, away: 3.3 },
  },

  // Inglaterra
  {
    id: 'soc-eng-1',
    sport: 'soccer',
    league: 'ENG',
    homeTeam: 'Manchester United',
    awayTeam: 'Liverpool',
    kickoffAt: randomDate(0.8, 2.5),
    cutoffAt: 0,
    baseOdds: { home: 2.8, draw: 3.5, away: 2.5 },
  },
  {
    id: 'soc-eng-2',
    sport: 'soccer',
    league: 'ENG',
    homeTeam: 'Chelsea',
    awayTeam: 'Arsenal',
    kickoffAt: randomDate(2.5, 4.5),
    cutoffAt: 0,
    baseOdds: { home: 2.4, draw: 3.3, away: 3.1 },
  },
  {
    id: 'soc-eng-3',
    sport: 'soccer',
    league: 'ENG',
    homeTeam: 'Manchester City',
    awayTeam: 'Tottenham',
    kickoffAt: randomDate(4.5, 6.5),
    cutoffAt: 0,
    baseOdds: { home: 1.8, draw: 3.8, away: 4.5 },
  },
  {
    id: 'soc-eng-4',
    sport: 'soccer',
    league: 'ENG',
    homeTeam: 'Newcastle',
    awayTeam: 'Aston Villa',
    kickoffAt: randomDate(6.5, 8.5),
    cutoffAt: 0,
    baseOdds: { home: 2.1, draw: 3.4, away: 3.7 },
  },

  // Alemania
  {
    id: 'soc-deu-1',
    sport: 'soccer',
    league: 'DEU',
    homeTeam: 'Bayern Munich',
    awayTeam: 'Borussia Dortmund',
    kickoffAt: randomDate(1.2, 3.2),
    cutoffAt: 0,
    baseOdds: { home: 1.9, draw: 3.6, away: 4.2 },
  },
  {
    id: 'soc-deu-2',
    sport: 'soccer',
    league: 'DEU',
    homeTeam: 'RB Leipzig',
    awayTeam: 'Bayer Leverkusen',
    kickoffAt: randomDate(3.2, 5.2),
    cutoffAt: 0,
    baseOdds: { home: 2.3, draw: 3.2, away: 3.4 },
  },
  {
    id: 'soc-deu-3',
    sport: 'soccer',
    league: 'DEU',
    homeTeam: 'Eintracht Frankfurt',
    awayTeam: 'Wolfsburg',
    kickoffAt: randomDate(5.2, 7.2),
    cutoffAt: 0,
    baseOdds: { home: 2.5, draw: 3.1, away: 3.0 },
  },
  {
    id: 'soc-deu-4',
    sport: 'soccer',
    league: 'DEU',
    homeTeam: 'Borussia M\'gladbach',
    awayTeam: 'Stuttgart',
    kickoffAt: randomDate(7.2, 9.2),
    cutoffAt: 0,
    baseOdds: { home: 2.4, draw: 3.3, away: 3.2 },
  },

  // Italia
  {
    id: 'soc-ita-1',
    sport: 'soccer',
    league: 'ITA',
    homeTeam: 'Juventus',
    awayTeam: 'Inter Milan',
    kickoffAt: randomDate(1.5, 3.5),
    cutoffAt: 0,
    baseOdds: { home: 2.6, draw: 3.2, away: 2.8 },
  },
  {
    id: 'soc-ita-2',
    sport: 'soccer',
    league: 'ITA',
    homeTeam: 'AC Milan',
    awayTeam: 'Napoli',
    kickoffAt: randomDate(3.5, 5.5),
    cutoffAt: 0,
    baseOdds: { home: 2.4, draw: 3.3, away: 3.1 },
  },
  {
    id: 'soc-ita-3',
    sport: 'soccer',
    league: 'ITA',
    homeTeam: 'Roma',
    awayTeam: 'Lazio',
    kickoffAt: randomDate(5.5, 7.5),
    cutoffAt: 0,
    baseOdds: { home: 2.3, draw: 3.2, away: 3.4 },
  },
  {
    id: 'soc-ita-4',
    sport: 'soccer',
    league: 'ITA',
    homeTeam: 'Atalanta',
    awayTeam: 'Fiorentina',
    kickoffAt: randomDate(7.5, 9.5),
    cutoffAt: 0,
    baseOdds: { home: 2.1, draw: 3.4, away: 3.7 },
  },

  // Brasil
  {
    id: 'soc-bra-1',
    sport: 'soccer',
    league: 'BRA',
    homeTeam: 'Flamengo',
    awayTeam: 'Palmeiras',
    kickoffAt: randomDate(1.8, 3.8),
    cutoffAt: 0,
    baseOdds: { home: 2.2, draw: 3.3, away: 3.5 },
  },
  {
    id: 'soc-bra-2',
    sport: 'soccer',
    league: 'BRA',
    homeTeam: 'Corinthians',
    awayTeam: 'São Paulo',
    kickoffAt: randomDate(3.8, 5.8),
    cutoffAt: 0,
    baseOdds: { home: 2.4, draw: 3.2, away: 3.2 },
  },
  {
    id: 'soc-bra-3',
    sport: 'soccer',
    league: 'BRA',
    homeTeam: 'Santos',
    awayTeam: 'Grêmio',
    kickoffAt: randomDate(5.8, 7.8),
    cutoffAt: 0,
    baseOdds: { home: 2.5, draw: 3.1, away: 3.0 },
  },
  {
    id: 'soc-bra-4',
    sport: 'soccer',
    league: 'BRA',
    homeTeam: 'Atlético Mineiro',
    awayTeam: 'Internacional',
    kickoffAt: randomDate(7.8, 9.8),
    cutoffAt: 0,
    baseOdds: { home: 2.3, draw: 3.3, away: 3.3 },
  },

  // Francia
  {
    id: 'soc-fra-1',
    sport: 'soccer',
    league: 'FRA',
    homeTeam: 'PSG',
    awayTeam: 'Marseille',
    kickoffAt: randomDate(2, 4),
    cutoffAt: 0,
    baseOdds: { home: 1.7, draw: 3.9, away: 5.0 },
  },
  {
    id: 'soc-fra-2',
    sport: 'soccer',
    league: 'FRA',
    homeTeam: 'Lyon',
    awayTeam: 'Monaco',
    kickoffAt: randomDate(4, 6),
    cutoffAt: 0,
    baseOdds: { home: 2.4, draw: 3.3, away: 3.1 },
  },
  {
    id: 'soc-fra-3',
    sport: 'soccer',
    league: 'FRA',
    homeTeam: 'Lille',
    awayTeam: 'Nice',
    kickoffAt: randomDate(6, 8),
    cutoffAt: 0,
    baseOdds: { home: 2.2, draw: 3.3, away: 3.5 },
  },
  {
    id: 'soc-fra-4',
    sport: 'soccer',
    league: 'FRA',
    homeTeam: 'Rennes',
    awayTeam: 'Lens',
    kickoffAt: randomDate(8, 10),
    cutoffAt: 0,
    baseOdds: { home: 2.5, draw: 3.2, away: 3.0 },
  },

  // Otros
  {
    id: 'soc-otros-1',
    sport: 'soccer',
    league: 'OTROS',
    homeTeam: 'Ajax',
    awayTeam: 'PSV',
    kickoffAt: randomDate(2.2, 4.2),
    cutoffAt: 0,
    baseOdds: { home: 2.3, draw: 3.3, away: 3.3 },
  },
  {
    id: 'soc-otros-2',
    sport: 'soccer',
    league: 'OTROS',
    homeTeam: 'Benfica',
    awayTeam: 'Porto',
    kickoffAt: randomDate(4.2, 6.2),
    cutoffAt: 0,
    baseOdds: { home: 2.4, draw: 3.2, away: 3.2 },
  },
  {
    id: 'soc-otros-3',
    sport: 'soccer',
    league: 'OTROS',
    homeTeam: 'Celtic',
    awayTeam: 'Rangers',
    kickoffAt: randomDate(6.2, 8.2),
    cutoffAt: 0,
    baseOdds: { home: 2.1, draw: 3.4, away: 3.7 },
  },
  {
    id: 'soc-otros-4',
    sport: 'soccer',
    league: 'OTROS',
    homeTeam: 'Galatasaray',
    awayTeam: 'Fenerbahçe',
    kickoffAt: randomDate(8.2, 10.2),
    cutoffAt: 0,
    baseOdds: { home: 2.5, draw: 3.1, away: 3.0 },
  },
];

// ========== BASKETBALL (NBA) ==========
const BASKETBALL_EVENTS: SportEvent[] = [
  {
    id: 'bask-nba-1',
    sport: 'basketball',
    league: 'NBA',
    homeTeam: 'Los Angeles Lakers',
    awayTeam: 'Boston Celtics',
    kickoffAt: randomDate(0.3, 2),
    cutoffAt: 0,
    baseOdds: { home: 1.95, away: 1.95 },
  },
  {
    id: 'bask-nba-2',
    sport: 'basketball',
    league: 'NBA',
    homeTeam: 'Golden State Warriors',
    awayTeam: 'Brooklyn Nets',
    kickoffAt: randomDate(2, 4),
    cutoffAt: 0,
    baseOdds: { home: 1.85, away: 2.05 },
  },
  {
    id: 'bask-nba-3',
    sport: 'basketball',
    league: 'NBA',
    homeTeam: 'Miami Heat',
    awayTeam: 'Milwaukee Bucks',
    kickoffAt: randomDate(4, 6),
    cutoffAt: 0,
    baseOdds: { home: 2.1, away: 1.8 },
  },
  {
    id: 'bask-nba-4',
    sport: 'basketball',
    league: 'NBA',
    homeTeam: 'Phoenix Suns',
    awayTeam: 'Dallas Mavericks',
    kickoffAt: randomDate(6, 8),
    cutoffAt: 0,
    baseOdds: { home: 1.9, away: 2.0 },
  },
  {
    id: 'bask-nba-5',
    sport: 'basketball',
    league: 'NBA',
    homeTeam: 'Denver Nuggets',
    awayTeam: 'Philadelphia 76ers',
    kickoffAt: randomDate(8, 10),
    cutoffAt: 0,
    baseOdds: { home: 1.88, away: 2.02 },
  },
];

// ========== TENNIS (ATP/WTA) ==========
const TENNIS_EVENTS: SportEvent[] = [
  {
    id: 'ten-atp-1',
    sport: 'tennis',
    league: 'ATP',
    homeTeam: 'Novak Djokovic',
    awayTeam: 'Carlos Alcaraz',
    kickoffAt: randomDate(0.5, 2.5),
    cutoffAt: 0,
    baseOdds: { home: 1.75, away: 2.15 },
  },
  {
    id: 'ten-atp-2',
    sport: 'tennis',
    league: 'ATP',
    homeTeam: 'Daniil Medvedev',
    awayTeam: 'Jannik Sinner',
    kickoffAt: randomDate(2.5, 4.5),
    cutoffAt: 0,
    baseOdds: { home: 1.9, away: 2.0 },
  },
  {
    id: 'ten-wta-1',
    sport: 'tennis',
    league: 'WTA',
    homeTeam: 'Iga Swiatek',
    awayTeam: 'Aryna Sabalenka',
    kickoffAt: randomDate(1, 3),
    cutoffAt: 0,
    baseOdds: { home: 1.85, away: 2.05 },
  },
  {
    id: 'ten-wta-2',
    sport: 'tennis',
    league: 'WTA',
    homeTeam: 'Coco Gauff',
    awayTeam: 'Elena Rybakina',
    kickoffAt: randomDate(3, 5),
    cutoffAt: 0,
    baseOdds: { home: 2.0, away: 1.9 },
  },
  {
    id: 'ten-atp-3',
    sport: 'tennis',
    league: 'ATP',
    homeTeam: 'Stefanos Tsitsipas',
    awayTeam: 'Holger Rune',
    kickoffAt: randomDate(5, 7),
    cutoffAt: 0,
    baseOdds: { home: 1.95, away: 1.95 },
  },
];

// ========== BASEBALL (MLB) ==========
const BASEBALL_EVENTS: SportEvent[] = [
  {
    id: 'base-mlb-1',
    sport: 'baseball',
    league: 'MLB',
    homeTeam: 'New York Yankees',
    awayTeam: 'Boston Red Sox',
    kickoffAt: randomDate(0.7, 2.7),
    cutoffAt: 0,
    baseOdds: { home: 1.85, away: 2.05 },
  },
  {
    id: 'base-mlb-2',
    sport: 'baseball',
    league: 'MLB',
    homeTeam: 'Los Angeles Dodgers',
    awayTeam: 'San Francisco Giants',
    kickoffAt: randomDate(2.7, 4.7),
    cutoffAt: 0,
    baseOdds: { home: 1.75, away: 2.15 },
  },
  {
    id: 'base-mlb-3',
    sport: 'baseball',
    league: 'MLB',
    homeTeam: 'Houston Astros',
    awayTeam: 'Texas Rangers',
    kickoffAt: randomDate(4.7, 6.7),
    cutoffAt: 0,
    baseOdds: { home: 1.9, away: 2.0 },
  },
  {
    id: 'base-mlb-4',
    sport: 'baseball',
    league: 'MLB',
    homeTeam: 'Atlanta Braves',
    awayTeam: 'Philadelphia Phillies',
    kickoffAt: randomDate(6.7, 8.7),
    cutoffAt: 0,
    baseOdds: { home: 1.88, away: 2.02 },
  },
];

// ========== AMERICAN FOOTBALL (NFL) ==========
const FOOTBALL_EVENTS: SportEvent[] = [
  {
    id: 'nfl-1',
    sport: 'americanfootball',
    league: 'NFL',
    homeTeam: 'Kansas City Chiefs',
    awayTeam: 'Buffalo Bills',
    kickoffAt: randomDate(1, 3),
    cutoffAt: 0,
    baseOdds: { home: 1.8, away: 2.1 },
  },
  {
    id: 'nfl-2',
    sport: 'americanfootball',
    league: 'NFL',
    homeTeam: 'San Francisco 49ers',
    awayTeam: 'Dallas Cowboys',
    kickoffAt: randomDate(3, 5),
    cutoffAt: 0,
    baseOdds: { home: 1.85, away: 2.05 },
  },
  {
    id: 'nfl-3',
    sport: 'americanfootball',
    league: 'NFL',
    homeTeam: 'Philadelphia Eagles',
    awayTeam: 'Miami Dolphins',
    kickoffAt: randomDate(5, 7),
    cutoffAt: 0,
    baseOdds: { home: 1.9, away: 2.0 },
  },
  {
    id: 'nfl-4',
    sport: 'americanfootball',
    league: 'NFL',
    homeTeam: 'Baltimore Ravens',
    awayTeam: 'Cincinnati Bengals',
    kickoffAt: randomDate(7, 9),
    cutoffAt: 0,
    baseOdds: { home: 1.95, away: 1.95 },
  },
];

// ========== ICE HOCKEY (NHL) ==========
const HOCKEY_EVENTS: SportEvent[] = [
  {
    id: 'nhl-1',
    sport: 'icehockey',
    league: 'NHL',
    homeTeam: 'Toronto Maple Leafs',
    awayTeam: 'Montreal Canadiens',
    kickoffAt: randomDate(0.6, 2.6),
    cutoffAt: 0,
    baseOdds: { home: 1.85, draw: 4.5, away: 2.05 },
  },
  {
    id: 'nhl-2',
    sport: 'icehockey',
    league: 'NHL',
    homeTeam: 'Boston Bruins',
    awayTeam: 'New York Rangers',
    kickoffAt: randomDate(2.6, 4.6),
    cutoffAt: 0,
    baseOdds: { home: 1.9, draw: 4.3, away: 2.0 },
  },
  {
    id: 'nhl-3',
    sport: 'icehockey',
    league: 'NHL',
    homeTeam: 'Colorado Avalanche',
    awayTeam: 'Vegas Golden Knights',
    kickoffAt: randomDate(4.6, 6.6),
    cutoffAt: 0,
    baseOdds: { home: 1.88, draw: 4.4, away: 2.02 },
  },
  {
    id: 'nhl-4',
    sport: 'icehockey',
    league: 'NHL',
    homeTeam: 'Edmonton Oilers',
    awayTeam: 'Calgary Flames',
    kickoffAt: randomDate(6.6, 8.6),
    cutoffAt: 0,
    baseOdds: { home: 1.8, draw: 4.6, away: 2.1 },
  },
];

// ========== MMA (UFC) ==========
const MMA_EVENTS: SportEvent[] = [
  {
    id: 'ufc-1',
    sport: 'mma',
    league: 'UFC',
    homeTeam: 'Jon Jones',
    awayTeam: 'Stipe Miocic',
    kickoffAt: randomDate(2, 4),
    cutoffAt: 0,
    baseOdds: { home: 1.5, away: 2.7 },
  },
  {
    id: 'ufc-2',
    sport: 'mma',
    league: 'UFC',
    homeTeam: 'Islam Makhachev',
    awayTeam: 'Charles Oliveira',
    kickoffAt: randomDate(4, 6),
    cutoffAt: 0,
    baseOdds: { home: 1.65, away: 2.3 },
  },
  {
    id: 'ufc-3',
    sport: 'mma',
    league: 'UFC',
    homeTeam: 'Alexander Volkanovski',
    awayTeam: 'Ilia Topuria',
    kickoffAt: randomDate(6, 8),
    cutoffAt: 0,
    baseOdds: { home: 1.75, away: 2.15 },
  },
  {
    id: 'ufc-4',
    sport: 'mma',
    league: 'UFC',
    homeTeam: 'Sean O\'Malley',
    awayTeam: 'Merab Dvalishvili',
    kickoffAt: randomDate(8, 10),
    cutoffAt: 0,
    baseOdds: { home: 1.9, away: 2.0 },
  },
];

// Combinar todos los eventos
const ALL_EVENTS = [
  ...SOCCER_EVENTS,
  ...BASKETBALL_EVENTS,
  ...TENNIS_EVENTS,
  ...BASEBALL_EVENTS,
  ...FOOTBALL_EVENTS,
  ...HOCKEY_EVENTS,
  ...MMA_EVENTS,
];

// Calcular cutoffAt para todos los eventos
ALL_EVENTS.forEach((event) => {
  event.cutoffAt = getCutoff(event.kickoffAt);
});

export const MOCK_EVENTS: SportEvent[] = ALL_EVENTS;

// Mock orders (órdenes disponibles en el mini-market)
export const MOCK_ORDERS: Order[] = [
  {
    id: 'ord-1',
    eventId: 'soc-arg-1',
    selection: 'home',
    odds: 2.15,
    stakeMicro: 100_000000, // 100 USDT
    liabilityMicro: 115_000000,
    createdAt: now - 3600000,
    userId: 'user-123',
  },
  {
    id: 'ord-2',
    eventId: 'soc-arg-1',
    selection: 'away',
    odds: 3.9,
    stakeMicro: 50_000000, // 50 USDT
    liabilityMicro: 145_000000,
    createdAt: now - 7200000,
    userId: 'user-456',
  },
  {
    id: 'ord-3',
    eventId: 'bask-nba-1',
    selection: 'home',
    odds: 2.0,
    stakeMicro: 200_000000, // 200 USDT
    liabilityMicro: 200_000000,
    createdAt: now - 1800000,
    userId: 'user-789',
  },
];