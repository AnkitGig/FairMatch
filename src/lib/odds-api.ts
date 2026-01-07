// Integración con The Odds API
// https://the-odds-api.com/

import { SportEvent } from './mock-data';

const API_BASE_URL = 'https://api.the-odds-api.com/v4';

// Configuración de la API
export interface OddsApiConfig {
  apiKey: string;
  regions: string; // 'us' | 'uk' | 'eu' | 'au'
  markets: string; // 'h2h' (head to head), 'spreads', 'totals'
  oddsFormat: string; // 'decimal' | 'american'
}

// Configuración por defecto con tu API key (usando import.meta.env para Vite)
export const DEFAULT_CONFIG: OddsApiConfig = {
  apiKey: import.meta.env.VITE_ODDS_API_KEY || '6a2ab95b714f04f320e4d904a9a88646',
  regions: 'us,eu',
  markets: 'h2h',
  oddsFormat: 'decimal',
};

// Interface para deportes de la API
export interface ApiSport {
  key: string;
  active: boolean;
  group: string;
  description: string;
  title: string;
  has_outrights: boolean;
}

// LIGAS PRINCIPALES - Optimizado para reducir llamadas a la API
// Solo las ligas más importantes y populares
export const PRIORITY_SPORTS = [
  // Fútbol - Top 10 Ligas (las más importantes del mundo)
  { key: 'soccer_epl', name: 'English Premier League', sport: 'soccer', league: 'ENG' },
  { key: 'soccer_spain_la_liga', name: 'La Liga', sport: 'soccer', league: 'ESP' },
  { key: 'soccer_germany_bundesliga', name: 'Bundesliga', sport: 'soccer', league: 'DEU' },
  { key: 'soccer_italy_serie_a', name: 'Serie A', sport: 'soccer', league: 'ITA' },
  { key: 'soccer_france_ligue_one', name: 'Ligue 1', sport: 'soccer', league: 'FRA' },
  { key: 'soccer_uefa_champs_league', name: 'UEFA Champions League', sport: 'soccer', league: 'CHAMPIONS_L' },
  { key: 'soccer_uefa_europa_league', name: 'UEFA Europa League', sport: 'soccer', league: 'EUR' },
  { key: 'soccer_conmebol_copa_libertadores', name: 'Copa Libertadores', sport: 'soccer', league: 'CONMEBOL' },
  { key: 'soccer_brazil_campeonato', name: 'Brasileirão', sport: 'soccer', league: 'BRA' },
  { key: 'soccer_argentina_primera_division', name: 'Primera División', sport: 'soccer', league: 'ARG' },
  { key: 'soccer_usa_mls', name: 'MLS', sport: 'soccer', league: 'USA' },
  { key: 'soccer_mexico_ligamx', name: 'Liga MX', sport: 'soccer', league: 'MEX' },
  
  // Basketball - Top 3
  { key: 'basketball_nba', name: 'NBA', sport: 'basketball', league: 'NBA' },
  { key: 'basketball_euroleague', name: 'EuroLeague', sport: 'basketball', league: 'EUROLEAGUE' },
  { key: 'basketball_ncaab', name: 'NCAA Basketball', sport: 'basketball', league: 'NCAA' },
  
  // American Football - Top 2
  { key: 'americanfootball_nfl', name: 'NFL', sport: 'americanfootball', league: 'NFL' },
  { key: 'americanfootball_ncaaf', name: 'NCAA Football', sport: 'americanfootball', league: 'NCAA_FOOTBALL' },
  
  // Ice Hockey - Top 2
  { key: 'icehockey_nhl', name: 'NHL', sport: 'icehockey', league: 'NHL' },
  { key: 'icehockey_sweden_hockey_league', name: 'SHL', sport: 'icehockey', league: 'SWE' },
  
  // Baseball - Top 2
  { key: 'baseball_mlb', name: 'MLB', sport: 'baseball', league: 'MLB' },
  { key: 'baseball_npb', name: 'NPB', sport: 'baseball', league: 'NPB' },
  
  // MMA/Boxing
  { key: 'mma_mixed_martial_arts', name: 'UFC', sport: 'mma', league: 'UFC' },
  { key: 'boxing_boxing', name: 'Boxing', sport: 'boxing', league: 'BOXING' },
  
  // Tennis - Top 2
  { key: 'tennis_atp_us_open', name: 'ATP US Open', sport: 'tennis', league: 'ATP' },
  { key: 'tennis_wta_us_open', name: 'WTA US Open', sport: 'tennis', league: 'WTA' },
];

// LIGAS SECUNDARIAS - Solo se cargan si el usuario las solicita específicamente
export const SECONDARY_SPORTS = [
  // Fútbol - Ligas secundarias
  { key: 'soccer_efl_champ', name: 'Championship', sport: 'soccer', league: 'ENG' },
  { key: 'soccer_netherlands_eredivisie', name: 'Dutch Eredivisie', sport: 'soccer', league: 'NLD' },
  { key: 'soccer_portugal_primeira_liga', name: 'Primeira Liga', sport: 'soccer', league: 'PRT' },
  { key: 'soccer_belgium_first_div', name: 'Belgium First Div', sport: 'soccer', league: 'BEL' },
  { key: 'soccer_turkey_super_league', name: 'Turkey Super League', sport: 'soccer', league: 'TUR' },
  { key: 'soccer_greece_super_league', name: 'Super League Greece', sport: 'soccer', league: 'GRC' },
  { key: 'soccer_austria_bundesliga', name: 'Austrian Bundesliga', sport: 'soccer', league: 'AUT' },
  { key: 'soccer_switzerland_superleague', name: 'Swiss Superleague', sport: 'soccer', league: 'CHE' },
  { key: 'soccer_denmark_superliga', name: 'Denmark Superliga', sport: 'soccer', league: 'DNK' },
  { key: 'soccer_sweden_allsvenskan', name: 'Allsvenskan', sport: 'soccer', league: 'SWE' },
  { key: 'soccer_norway_eliteserien', name: 'Eliteserien', sport: 'soccer', league: 'NOR' },
  { key: 'soccer_poland_ekstraklasa', name: 'Ekstraklasa', sport: 'soccer', league: 'POL' },
  { key: 'soccer_scotland_premiership', name: 'Scottish Premiership', sport: 'soccer', league: 'GBR' },
  { key: 'soccer_australia_aleague', name: 'A-League', sport: 'soccer', league: 'AUS' },
  { key: 'soccer_japan_j_league', name: 'J-League', sport: 'soccer', league: 'JPN' },
  { key: 'soccer_korea_kleague1', name: 'K League 1', sport: 'soccer', league: 'KOR' },
  { key: 'soccer_chile_campeonato', name: 'Primera División Chile', sport: 'soccer', league: 'CHL' },
  { key: 'soccer_china_superleague', name: 'Chinese Super League', sport: 'soccer', league: 'CHN' },
  
  // Cricket
  { key: 'cricket_ipl', name: 'IPL', sport: 'cricket', league: 'IPL' },
  { key: 'cricket_big_bash', name: 'Big Bash', sport: 'cricket', league: 'BBL' },
  { key: 'cricket_odi', name: 'One Day Internationals', sport: 'cricket', league: 'ODI' },
  { key: 'cricket_test_match', name: 'Test Matches', sport: 'cricket', league: 'TEST' },
  { key: 'cricket_t20_blast', name: 'T20 Blast', sport: 'cricket', league: 'T20_BLAST' },
  { key: 'cricket_international_t20', name: 'International T20', sport: 'cricket', league: 'CRICKET' },

  // Baseball Asiático
  { key: 'baseball_kbo', name: 'KBO', sport: 'baseball', league: 'KBO' },

  // Basketball Asiático
  { key: 'basketball_cba', name: 'CBA China', sport: 'basketball', league: 'CBA' },

  // Otros deportes secundarios
  { key: 'icehockey_ahl', name: 'AHL', sport: 'icehockey', league: 'AHL' },
];

// TODAS las ligas disponibles (para referencia)
export const AVAILABLE_SPORTS = [...PRIORITY_SPORTS, ...SECONDARY_SPORTS];

// Respuesta de la API para eventos
interface OddsApiEvent {
  id: string;
  sport_key: string;
  sport_title: string;
  commence_time: string; // ISO 8601
  home_team: string;
  away_team: string;
  bookmakers: Array<{
    key: string;
    title: string;
    markets: Array<{
      key: string;
      outcomes: Array<{
        name: string;
        price: number;
      }>;
    }>;
  }>;
}

// Transformar respuesta de API a nuestro formato
function transformApiEvent(apiEvent: OddsApiEvent, sportConfig: { sport: string; league: string; key: string }): SportEvent | null {
  const kickoffAt = new Date(apiEvent.commence_time).getTime();
  const cutoffAt = kickoffAt - 120 * 1000; // T-2: 120 segundos antes

  // Buscar odds h2h (head to head)
  const h2hMarket = apiEvent.bookmakers[0]?.markets.find((m) => m.key === 'h2h');
  if (!h2hMarket) return null;

  const homeOutcome = h2hMarket.outcomes.find((o) => o.name === apiEvent.home_team);
  const awayOutcome = h2hMarket.outcomes.find((o) => o.name === apiEvent.away_team);
  const drawOutcome = h2hMarket.outcomes.find((o) => o.name === 'Draw');

  if (!homeOutcome || !awayOutcome) return null;

  const baseOdds: SportEvent['baseOdds'] = {
    home: homeOutcome.price,
    away: awayOutcome.price,
  };

  // Solo deportes con empate (fútbol, hockey, rugby, etc)
  // Agregamos más deportes que pueden tener empate
  const sportsWithDraw = ['soccer', 'icehockey', 'rugby', 'rugbyleague', 'rugbyunion', 'handball'];
  if (drawOutcome && sportsWithDraw.includes(sportConfig.sport)) {
    baseOdds.draw = drawOutcome.price;
  }

  return {
    id: apiEvent.id,
    sport: sportConfig.sport,
    league: sportConfig.league,
    oddsApiSportKey: sportConfig.key, // ✅ Guardamos la key técnica para settlement
    homeTeam: apiEvent.home_team,
    awayTeam: apiEvent.away_team,
    kickoffAt,
    cutoffAt,
    baseOdds,
  };
}

// Fetch lista de deportes activos desde la API
export async function fetchActiveSports(apiKey: string): Promise<ApiSport[]> {
  const url = `${API_BASE_URL}/sports?apiKey=${apiKey}`;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Failed to fetch sports');
    return await response.json();
  } catch (error) {
    console.error('Error fetching active sports:', error);
    return [];
  }
}

// Fetch eventos de un deporte específico
export async function fetchSportEvents(
  sportKey: string,
  config: OddsApiConfig = DEFAULT_CONFIG,
  customSportConfig?: { sport: string; league: string; key: string }
): Promise<SportEvent[]> {
  const url = new URL(`${API_BASE_URL}/sports/${sportKey}/odds`);
  url.searchParams.set('apiKey', config.apiKey);
  url.searchParams.set('regions', config.regions);
  url.searchParams.set('markets', config.markets);
  url.searchParams.set('oddsFormat', config.oddsFormat);

  try {
    console.log(`🔄 Fetching ${sportKey}...`);
    const response = await fetch(url.toString());
    
    if (!response.ok) {
      console.error(`❌ API error for ${sportKey}: ${response.status} ${response.statusText}`);
      return [];
    }

    const data: OddsApiEvent[] = await response.json();
    
    // Intentar encontrar config existente o usar la custom
    let sportConfig = AVAILABLE_SPORTS.find((s) => s.key === sportKey);
    
    if (!sportConfig && customSportConfig) {
      sportConfig = { ...customSportConfig, name: customSportConfig.league };
    }

    if (!sportConfig) {
      console.warn(`⚠️ No config found for ${sportKey}`);
      return [];
    }

    const events = data
      .map((apiEvent) => transformApiEvent(apiEvent, sportConfig!))
      .filter((e): e is SportEvent => e !== null);

    if (events.length > 0) {
      console.log(`✅ ${sportKey}: ${events.length} eventos`);
    } else {
      console.log(`⚪ ${sportKey}: sin eventos`);
    }

    return events;
  } catch (error) {
    console.error(`❌ Error fetching ${sportKey}:`, error);
    return [];
  }
}

// Fetch solo las ligas prioritarias (optimizado para ahorrar llamadas)
export async function fetchPrioritySports(
  config: OddsApiConfig = DEFAULT_CONFIG
): Promise<SportEvent[]> {
  // AHORA: Usamos fetchAllSports para traer TODO lo que esté activo, como pidió el usuario
  return fetchAllSports(undefined, config);
}

// Fetch todos los deportes ACTIVOS en la API
export async function fetchAllSports(
  _ignored?: string[], // Mantenemos firma por compatibilidad
  config: OddsApiConfig = DEFAULT_CONFIG
): Promise<SportEvent[]> {
  console.log(`\n🚀 Iniciando carga de TODOS los deportes activos desde The Odds API...`);
  
  // 1. Obtener lista de deportes activos
  const activeSports = await fetchActiveSports(config.apiKey);
  console.log(`📋 Deportes activos encontrados: ${activeSports.length}`);
  
  // 2. Fetch odds para cada deporte activo
  const promises = activeSports.map((sport) => {
    // Intentar encontrar configuración predefinida
    const knownSport = AVAILABLE_SPORTS.find(s => s.key === sport.key);
    
    let sportConfig;
    
    if (knownSport) {
      // Usar configuración conocida (ej. 'mma' en lugar de 'mixedmartialarts')
      sportConfig = {
        key: sport.key,
        sport: knownSport.sport,
        league: knownSport.league
      };
    } else {
      // Fallback: Mapeo dinámico
      const mappedSport = sport.group.toLowerCase().replace(/ /g, '');
      sportConfig = {
        key: sport.key,
        sport: mappedSport,
        league: sport.title
      };
    }
    
    return fetchSportEvents(sport.key, config, sportConfig);
  });

  const results = await Promise.all(promises);
  const allEvents = results.flat();
  
  // Resumen por deporte
  const bySport: Record<string, number> = {};
  allEvents.forEach(e => {
    bySport[e.sport] = (bySport[e.sport] || 0) + 1;
  });
  
  console.log(`\n✅ RESUMEN DE CARGA:`);
  console.log(`   Total de eventos: ${allEvents.length}`);
  console.log(`   Deportes con eventos:`, bySport);
  
  return allEvents;
}

// ==========================================
// FETCH SCORES / RESULTADOS
// ==========================================

export async function fetchSportScores(
  sportKey: string,
  daysFrom: number = 1, // 1-3 días
  config: OddsApiConfig = DEFAULT_CONFIG
): Promise<SportEvent[]> {
  const url = new URL(`${API_BASE_URL}/sports/${sportKey}/scores`);
  url.searchParams.set('apiKey', config.apiKey);
  url.searchParams.set('daysFrom', daysFrom.toString());
  url.searchParams.set('dateFormat', 'iso');

  try {
    console.log(`🔄 Fetching SCORES for ${sportKey}...`);
    const response = await fetch(url.toString());
    
    if (!response.ok) {
      console.error(`❌ API error for scores ${sportKey}: ${response.status}`);
      return [];
    }

    const data: any[] = await response.json();
    
    // Transformar a SportEvent (simplificado para resultados)
    return data.map((apiEvent: any) => {
      const scores = apiEvent.scores || [];
      const homeScore = scores.find((s: any) => s.name === apiEvent.home_team)?.score;
      const awayScore = scores.find((s: any) => s.name === apiEvent.away_team)?.score;

      return {
        id: apiEvent.id,
        sport: sportKey, // Simplificado
        league: apiEvent.sport_title,
        homeTeam: apiEvent.home_team,
        awayTeam: apiEvent.away_team,
        kickoffAt: new Date(apiEvent.commence_time).getTime(),
        cutoffAt: 0,
        status: apiEvent.completed ? 'finished' : 'live',
        liveScore: homeScore && awayScore ? { home: homeScore, away: awayScore } : undefined,
        baseOdds: { home: 0, away: 0 } // No relevante para scores
      } as SportEvent;
    });

  } catch (error) {
    console.error(`❌ Error fetching scores for ${sportKey}:`, error);
    return [];
  }
}