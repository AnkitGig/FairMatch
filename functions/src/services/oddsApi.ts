import * as functions from 'firebase-functions';

const BASE_URL = 'https://api.the-odds-api.com/v4/sports';

interface OddsApiEvent {
  id: string;
  sport_key: string;
  commence_time: string;
  home_team: string;
  away_team: string;
}

interface OddsApiScore {
  name: string;
  score: string;
}

interface OddsApiResult {
  id: string;
  sport_key: string;
  commence_time: string;
  completed: boolean;
  home_team: string;
  away_team: string;
  scores: OddsApiScore[] | null;
  last_update: string | null;
}

export class OddsApiService {
  private apiKey: string;
  private fallbackKey = '6a2ab95b714f04f320e4d904a9a88646';

  constructor() {
    this.apiKey = this.getApiKey();
  }

  private async fetchWithFallback(endpoint: string, params: string): Promise<Response> {
    const primaryUrl = `${BASE_URL}/${endpoint}?apiKey=${this.apiKey}${params}`;
    
    try {
      const response = await fetch(primaryUrl);
      if (response.ok) return response;
      
      console.warn(`⚠️ Primary Odds API key failed (${response.status}). Trying fallback...`);
    } catch (e) {
      console.warn(`⚠️ Primary Odds API request error. Trying fallback...`, e);
    }

    // Fallback
    const fallbackUrl = `${BASE_URL}/${endpoint}?apiKey=${this.fallbackKey}${params}`;
    return fetch(fallbackUrl);
  }

  private getApiKey(): string {
    // 1. Intento primario: Configuración segura de Firebase (Production Standard)
    try {
        // @ts-ignore: functions.config() might be typed as never in some v2 contexts
        const configKey = functions.config().oddsapi?.key;
        if (configKey) return configKey;
    } catch (e) {
        // Ignoramos error si corremos en local sin emulador
        console.log("Info: functions.config() not available in this context.");
    }

    // 2. Intento secundario: Variable de entorno (Gen 2 standard)
    if (process.env.ODDS_API_KEY) return process.env.ODDS_API_KEY;

    // 🚨 FALLBACK DE EMERGENCIA (Solo logs, no hardcode)
    console.warn("⚠️ WARNING: Using hardcoded OddsAPI key. Please configure ODDS_API_KEY environment variable.");
    // Para evitar romper producción inmediatamente si falta la config, 
    // usamos la clave conocida temporalmente:
    return '6a2ab95b714f04f320e4d904a9a88646'; 
    
    // throw new Error("Missing OddsAPI Key");
  }
  
  /**
   * Normalizes team names for comparison
   * Removes accents, lowercase, common prefixes/suffixes
   */
  public normalizeName(name: string): string {
    if (!name) return '';
    return name
      .toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // Remove accents
      .replace(/\b(fc|cf|ac|sc|cd)\b/g, '') // Remove common club prefixes
      .replace(/[^a-z0-9]/g, '') // Remove non-alphanumeric
      .trim();
  }

  /**
   * Calculates simple similarity score (0-1)
   * This is a basic implementation. For production, consider Levenshtein.
   */
  public calculateSimilarity(name1: string, name2: string): number {
    const n1 = this.normalizeName(name1);
    const n2 = this.normalizeName(name2);
    
    if (n1 === n2) return 1;
    if (n1.includes(n2) || n2.includes(n1)) return 0.9;
    
    return 0; // No match
  }

  /**
   * Improved findEvent that takes the league into account
   */
  async findEventV2(league: string, homeTeam: string, awayTeam: string, commenceTime: Date, sport?: string): Promise<OddsApiEvent | null> {
    // 1. Map League to Sport Key
    const sportKey = this.getSportKey(league, sport);
    if (!sportKey) {
      console.log(`⚠️ No mapping found for league: ${league} (Sport: ${sport})`);
      return null;
    }

    console.log(`🔍 Searching in ${sportKey} for ${homeTeam} vs ${awayTeam}`);

    try {
      // 2. Fetch events for this sport
      const response = await this.fetchWithFallback(`${sportKey}/events`, `&dateFormat=iso`);
      
      if (!response.ok) {
        console.error(`Odds API Error: ${response.statusText}`);
        return null;
      }

      const events: OddsApiEvent[] = await response.json();

      // 3. Find match
      const targetTime = commenceTime.getTime();
      
      // Filter by time (within 24h window to be safe, or 2h?)
      // Events usually have stable times. Let's say +/- 24 hours to ignore time differences as requested.
      const timeFiltered = events.filter(e => {
        const eTime = new Date(e.commence_time).getTime();
        const diff = Math.abs(eTime - targetTime);
        return diff < 24 * 60 * 60 * 1000; // 24 hours
      });

      // Find best name match
      let bestMatch: OddsApiEvent | null = null;
      let maxScore = 0;

      for (const event of timeFiltered) {
        const homeScore = this.calculateSimilarity(homeTeam, event.home_team);
        const awayScore = this.calculateSimilarity(awayTeam, event.away_team);
        const totalScore = (homeScore + awayScore) / 2;

        if (totalScore > 0.8 && totalScore > maxScore) {
          maxScore = totalScore;
          bestMatch = event;
        }
      }

      if (bestMatch) {
        console.log(`✅ Match found in upcoming events: ${bestMatch.id} (${bestMatch.home_team} vs ${bestMatch.away_team}) Score: ${maxScore}`);
        return bestMatch;
      }

      console.log(`⚠️ No match in upcoming events. Checking recent history (scores endpoint)...`);

      // 4. Fallback: Check recent scores (history)
      // This handles cases where the event has already started or finished and is removed from /events
      // Reduced daysFrom to 3 to avoid 422 Unprocessable Entity on some plans
      const scoresResponse = await this.fetchWithFallback(`${sportKey}/scores/`, `&daysFrom=3`);

      if (!scoresResponse.ok) {
        console.error(`Odds API Error (History): ${scoresResponse.statusText}`);
        return null;
      }

      const historyEvents: OddsApiEvent[] = await scoresResponse.json();
      
      // Filter history events by time
      const historyTimeFiltered = historyEvents.filter(e => {
        const eTime = new Date(e.commence_time).getTime();
        const diff = Math.abs(eTime - targetTime);
        return diff < 24 * 60 * 60 * 1000; // 24 hours
      });

      let bestHistoryMatch: OddsApiEvent | null = null;
      let maxHistoryScore = 0;

      for (const event of historyTimeFiltered) {
        const homeScore = this.calculateSimilarity(homeTeam, event.home_team);
        const awayScore = this.calculateSimilarity(awayTeam, event.away_team);
        const totalScore = (homeScore + awayScore) / 2;

        if (totalScore > 0.8 && totalScore > maxHistoryScore) {
          maxHistoryScore = totalScore;
          bestHistoryMatch = event;
        }
      }

      if (bestHistoryMatch) {
        console.log(`✅ Match found in history: ${bestHistoryMatch.id} (${bestHistoryMatch.home_team} vs ${bestHistoryMatch.away_team}) Score: ${maxHistoryScore}`);
        return bestHistoryMatch;
      } else {
        console.log(`❌ No match found in history either for ${homeTeam} vs ${awayTeam}`);
        return null;
      }

    } catch (error) {
      console.error('Error in findEventV2:', error);
      return null;
    }
  }

  public getSportKey(league: string, sport?: string): string | null {
    // Comprehensive mapping based on OddsAPI documentation
    // Normalized keys to lowercase for easier matching
    const map: {[key: string]: string} = {
      // --- INTERNAL SYSTEM CODES (From src/lib/odds-api.ts) ---
      // These match the 'league' field stored in Firestore by the frontend/ingestion
      'eng': 'soccer_epl', // Default to EPL, but could be Championship/League1/2
      'esp': 'soccer_spain_la_liga',
      'deu': 'soccer_germany_bundesliga',
      'ita': 'soccer_italy_serie_a',
      'fra': 'soccer_france_ligue_one',
      'champions_l': 'soccer_uefa_champs_league',
      'eur': 'soccer_uefa_europa_league',
      'conmebol': 'soccer_conmebol_copa_libertadores',
      'bra': 'soccer_brazil_campeonato',
      'arg': 'soccer_argentina_primera_division',
      'argentina': 'soccer_argentina_primera_division', // Robust mapping for "Argentina"
      'usa': 'soccer_usa_mls',
      'united states': 'soccer_usa_mls',
      'mex': 'soccer_mexico_ligamx',
      'mexico': 'soccer_mexico_ligamx',
      'brazil': 'soccer_brazil_campeonato',
      'brasil': 'soccer_brazil_campeonato',
      'nba': 'basketball_nba',
      'euroleague': 'basketball_euroleague',
      'ncaa': 'basketball_ncaab', // Context dependent, but usually basketball in this system
      'nfl': 'americanfootball_nfl',
      'ncaa_football': 'americanfootball_ncaaf',
      'nhl': 'icehockey_nhl',
      'swe': 'icehockey_sweden_hockey_league', // Default to SHL
      'mlb': 'baseball_mlb',
      'npb': 'baseball_npb',
      'ufc': 'mma_mixed_martial_arts',
      'boxing': 'boxing_boxing',
      'atp': 'tennis_atp_hard_court',
      'wta': 'tennis_wta_hard_court',
      'nld': 'soccer_netherlands_eredivisie',
      'prt': 'soccer_portugal_primeira_liga',
      'bel': 'soccer_belgium_first_div',
      'tur': 'soccer_turkey_super_league',
      'grc': 'soccer_greece_super_league',
      'aut': 'soccer_austria_bundesliga',
      'che': 'soccer_switzerland_superleague',
      'dnk': 'soccer_denmark_superliga',
      'nor': 'soccer_norway_eliteserien',
      'pol': 'soccer_poland_ekstraklasa',
      'gbr': 'soccer_spl', // Scottish Premiership
      'aus': 'soccer_australia_aleague',
      'jpn': 'soccer_japan_j_league',
      'kor': 'soccer_korea_kleague1',
      'chn': 'soccer_china_superleague',
      'ipl': 'cricket_ipl',
      'indian premier league': 'cricket_ipl', // Specific override to avoid 'Premier League' fuzzy match
      'bbl': 'cricket_big_bash',
      'big bash': 'cricket_big_bash',
      'odi': 'cricket_odi',
      'test': 'cricket_test_match',
      't20_blast': 'cricket_t20_blast',
      't20 blast': 'cricket_t20_blast',
      'cricket': 'cricket_international_t20',
      // 'international t20': 'cricket_international_t20', // REMOVED to avoid conflict with "INTERNATIO" soccer
      'kbo': 'baseball_kbo',
      'cba': 'basketball_cba',
      'ahl': 'icehockey_ahl',
      'chl': 'soccer_chile_campeonato',

      // --- GENERATED FROM API (Official Titles & Variations) ---
      // American Football
      'ncaaf': 'americanfootball_ncaaf',
      'ncaaf championship winner': 'americanfootball_ncaaf_championship_winner',
      'nfl super bowl winner': 'americanfootball_nfl_super_bowl_winner',
      
      // Aussie Rules
      'afl': 'aussierules_afl',
      
      // Baseball
      'mlb world series winner': 'baseball_mlb_world_series_winner',
      
      // Basketball
      'basketball euroleague': 'basketball_euroleague',
      'nba championship winner': 'basketball_nba_championship_winner',
      'nbl': 'basketball_nbl',
      'ncaab': 'basketball_ncaab',
      'ncaab championship winner': 'basketball_ncaab_championship_winner',
      'wncaab': 'basketball_wncaab',
      
      // Cricket
      'international twenty20': 'cricket_international_t20',
      'one day internationals': 'cricket_odi',
      'test matches': 'cricket_test_match',
      
      // Golf
      'masters tournament winner': 'golf_masters_tournament_winner',
      'pga championship winner': 'golf_pga_championship_winner',
      'the open winner': 'golf_the_open_championship_winner',
      'us open winner': 'golf_us_open_winner',
      
      // Handball
      'handball-bundesliga': 'handball_germany_bundesliga',
      
      // Ice Hockey
      'liiga': 'icehockey_liiga',
      'mestis': 'icehockey_mestis',
      'nhl championship winner': 'icehockey_nhl_championship_winner',
      'hockeyallsvenskan': 'icehockey_sweden_allsvenskan',
      'shl': 'icehockey_sweden_hockey_league',
      
      // MMA
      'mma': 'mma_mixed_martial_arts',
      
      // Politics
      'us presidential elections winner': 'politics_us_presidential_election_winner',
      
      // Rugby
      'nrl': 'rugbyleague_nrl',
      'state of origin': 'rugbyleague_nrl_state_of_origin',
      'six nations': 'rugbyunion_six_nations',
      
      // Soccer - Argentina
      'primera división - argentina': 'soccer_argentina_primera_division',
      'primera division - argentina': 'soccer_argentina_primera_division',
      'argentina primera división': 'soccer_argentina_primera_division',
      'argentina primera division': 'soccer_argentina_primera_division',
      
      // Soccer - Australia
      'a-league': 'soccer_australia_aleague',
      
      // Soccer - Austria
      'austrian football bundesliga': 'soccer_austria_bundesliga',
      
      // Soccer - Belgium
      'belgium first div': 'soccer_belgium_first_div',
      
      // Soccer - Brazil
      'brazil série a': 'soccer_brazil_campeonato',
      'brazil serie a': 'soccer_brazil_campeonato',
      
      // Soccer - Chile
      'primera división - chile': 'soccer_chile_campeonato',
      'primera division - chile': 'soccer_chile_campeonato',
      'chile primera división': 'soccer_chile_campeonato',
      'chile primera division': 'soccer_chile_campeonato',
      
      // Soccer - Denmark
      'denmark superliga': 'soccer_denmark_superliga',
      
      // Soccer - England
      'championship': 'soccer_efl_champ',
      'league 1': 'soccer_england_league1',
      'league 2': 'soccer_england_league2',
      'epl': 'soccer_epl',
      'fa cup': 'soccer_fa_cup',
      
      // Soccer - FIFA
      'fifa world cup qualifiers - europe': 'soccer_fifa_world_cup_qualifiers_europe',
      'europe fifa world cup qualifiers': 'soccer_fifa_world_cup_qualifiers_europe',
      'fifa world cup winner': 'soccer_fifa_world_cup_winner',
      
      // Soccer - France
      'ligue 1 - france': 'soccer_france_ligue_one',
      'france ligue 1': 'soccer_france_ligue_one',
      'ligue 2 - france': 'soccer_france_ligue_two',
      'france ligue 2': 'soccer_france_ligue_two',
      
      // Soccer - Germany
      'bundesliga - germany': 'soccer_germany_bundesliga',
      'germany bundesliga': 'soccer_germany_bundesliga',
      'bundesliga 2 - germany': 'soccer_germany_bundesliga2',
      'germany bundesliga 2': 'soccer_germany_bundesliga2',
      '3. liga - germany': 'soccer_germany_liga3',
      'germany 3. liga': 'soccer_germany_liga3',
      
      // Soccer - Greece
      'super league - greece': 'soccer_greece_super_league',
      'greece super league': 'soccer_greece_super_league',
      
      // Soccer - Italy
      'serie a - italy': 'soccer_italy_serie_a',
      'italy serie a': 'soccer_italy_serie_a',
      'serie b - italy': 'soccer_italy_serie_b',
      'italy serie b': 'soccer_italy_serie_b',
      
      // Soccer - Japan
      'j league': 'soccer_japan_j_league',
      
      // Soccer - Mexico
      'liga mx': 'soccer_mexico_ligamx',
      
      // Soccer - Netherlands
      'dutch eredivisie': 'soccer_netherlands_eredivisie',
      
      // Soccer - Poland
      'ekstraklasa - poland': 'soccer_poland_ekstraklasa',
      'poland ekstraklasa': 'soccer_poland_ekstraklasa',
      
      // Soccer - Portugal
      'primeira liga - portugal': 'soccer_portugal_primeira_liga',
      'portugal primeira liga': 'soccer_portugal_primeira_liga',
      
      // Soccer - Russia
      'premier league - russia': 'soccer_russia_premier_league',
      'russia premier league': 'soccer_russia_premier_league',
      
      // Soccer - Spain
      'la liga - spain': 'soccer_spain_la_liga',
      'spain la liga': 'soccer_spain_la_liga',
      'la liga 2 - spain': 'soccer_spain_segunda_division',
      'spain la liga 2': 'soccer_spain_segunda_division',
      
      // Soccer - Scotland
      'premiership - scotland': 'soccer_spl',
      'scotland premiership': 'soccer_spl',
      
      // Soccer - Switzerland
      'swiss superleague': 'soccer_switzerland_superleague',
      
      // Soccer - Turkey
      'turkey super league': 'soccer_turkey_super_league',
      
      // Soccer - UEFA
      'uefa champions league': 'soccer_uefa_champs_league',
      'uefa champions league women': 'soccer_uefa_champs_league_women',
      'uefa europa conference league': 'soccer_uefa_europa_conference_league',
      'uefa nations league': 'soccer_uefa_nations_league',
      'international friendlies': 'soccer_international_friendlies',
      'world cup': 'soccer_fifa_world_cup',
      'uefa europa league': 'soccer_uefa_europa_league',
      
      // Soccer - USA
      'mls': 'soccer_usa_mls',

      // --- MANUAL ALIASES & COMMON VARIATIONS (For Robustness) ---
      // Soccer
      'premier league': 'soccer_epl',
      'england premier league': 'soccer_epl',
      'bundesliga': 'soccer_germany_bundesliga',
      '2. bundesliga': 'soccer_germany_bundesliga2',
      'la liga': 'soccer_spain_la_liga',
      'serie a': 'soccer_italy_serie_a',
      'ligue 1': 'soccer_france_ligue_one',
      'super lig': 'soccer_turkey_super_league',
      'chile campeonato': 'soccer_chile_campeonato',
      'campeonato chileno': 'soccer_chile_campeonato',
      'primera division chile': 'soccer_chile_campeonato',
      'chinese super league': 'soccer_china_superleague',
      'liga profesional': 'soccer_argentina_primera_division',
      'brasileirao': 'soccer_brazil_campeonato',
      'mexico liga mx': 'soccer_mexico_ligamx',
      'copa libertadores': 'soccer_conmebol_copa_libertadores',
      'libertadores': 'soccer_conmebol_copa_libertadores',
      'copa sudamericana': 'soccer_conmebol_copa_sudamericana',
      'sudamericana': 'soccer_conmebol_copa_sudamericana',
      'la liga 2': 'soccer_spain_segunda_division',
      'segunda division': 'soccer_spain_segunda_division',
      'super league greece': 'soccer_greece_super_league',
      'austrian bundesliga': 'soccer_austria_bundesliga',
      'eliteserien': 'soccer_norway_eliteserien',
      'russian premier league': 'soccer_russia_premier_league',
      'major league soccer': 'soccer_usa_mls',
      'k league 1': 'soccer_korea_kleague1',
      'fifa world cup': 'soccer_fifa_world_cup_winner',
      
      // Basketball
      'ncaa basketball': 'basketball_ncaab',
      'college basketball': 'basketball_ncaab',
      
      // American Football
      'ncaa football': 'americanfootball_ncaaf',
      'college football': 'americanfootball_ncaaf',
      
      // Tennis
      'tennis': 'tennis_atp_hard_court',
      
      // Rugby
      'rugby league': 'rugbyleague_nrl',
      'aussie rules': 'aussierules_afl',
      
      // Specific Fixes for User Reported Issues
      // 'nbl': 'basketball_nbl', // Australian Basketball - REMOVED DUPLICATE
      // 'internatio': 'soccer_fifa_world_cup', // REMOVED: Handled in logic block below
    };

    const normalizedLeague = league.toLowerCase().trim();
    const normalizedSport = sport ? sport.toLowerCase().trim() : '';

    // 0. Special handling for generic "NCAA" based on sport
    if (normalizedLeague === 'ncaa') {
      if (normalizedSport === 'basketball') return 'basketball_ncaab';
      if (normalizedSport === 'football' || normalizedSport === 'americanfootball') return 'americanfootball_ncaaf';
      // Default to basketball if no sport provided, as it's the most common ambiguity in this context
      return 'basketball_ncaab'; 
    }

    // 0.1 Special handling for "INTERNATIO" (Truncated International)
    if (normalizedLeague.includes('internatio') && normalizedSport === 'soccer') {
        // "INTERNATIO" usually refers to International Friendlies.
        // We checked the Odds API (v4) and 'soccer_international_friendlies' is NOT a valid/active key.
        // The only active international soccer keys are 'soccer_fifa_world_cup' etc.
        // To prevent incorrect mapping to Cricket (cricket_international_t20) or 404 errors,
        // we explicitly return null here.
        return null; 
    }
    
    // Direct match
    if (map[normalizedLeague]) return map[normalizedLeague];

    // Fuzzy / Partial match
    // Improved logic: Check if any key is a SUBSTRING of the league name
    // This handles cases like "NCAA Men's Basketball" matching "ncaa basketball" if we split words,
    // but direct substring is safer.
    for (const [key, value] of Object.entries(map)) {
      // Check if the KEY is inside the LEAGUE name (e.g. "nba" in "NBA Preseason")
      // CRITICAL FIX: For short keys (<= 3 chars), require WORD BOUNDARY match to avoid false positives.
      // Example: 'arg' should NOT match 'Large League', but should match 'Arg League' or 'League Arg'.
      if (key.length <= 3) {
         const regex = new RegExp(`\\b${key}\\b`, 'i');
         if (regex.test(normalizedLeague)) {
             return value;
         }
      } else {
         // For longer keys, standard inclusion is safer
         if (normalizedLeague.includes(key)) {
            return value;
         }
      }

      // Check if the LEAGUE name is inside the KEY (e.g. "EPL" in "Soccer EPL")
      if (key.includes(normalizedLeague)) {
        return value;
      }
    }

    // Fallback: Split words and check for strong keywords
    const words = normalizedLeague.split(' ');
    if (words.includes('ncaa') && (words.includes('basketball') || words.includes('basket'))) return 'basketball_ncaab';
    if (words.includes('ncaa') && (words.includes('football') || words.includes('fútbol'))) return 'americanfootball_ncaaf';
    if (words.includes('ufc') || words.includes('mma')) return 'mma_mixed_martial_arts';
    if (words.includes('tennis') || words.includes('tenis')) return 'tennis_atp_hard_court'; // Generic tennis fallback

    return null;
  }

  /**
   * Fetch scores for a specific event
   */
  async getEventScore(sportKey: string, eventId: string): Promise<OddsApiResult | null> {
    try {
      // The Odds API endpoint for scores: /sports/{sport}/scores/?daysFrom=3&eventIds={eventId}
      // Note: eventIds parameter allows filtering specific events
      const response = await this.fetchWithFallback(`${sportKey}/scores/`, `&daysFrom=3&eventIds=${eventId}`);
      
      if (!response.ok) {
        console.error(`Odds API Error (getEventScore): ${response.statusText}`);
        return null;
      }

      const results: OddsApiResult[] = await response.json();
      
      if (results.length > 0) {
        return results[0];
      }
      
      return null;

    } catch (error) {
      console.error('Error in getEventScore:', error);
      return null;
    }
  }

  /**
   * Fetch scores for a sport (multiple events)
   */
  async getScores(sportKey: string, daysFrom: number = 3): Promise<OddsApiResult[]> {
    try {
      const response = await this.fetchWithFallback(`${sportKey}/scores/`, `&daysFrom=${daysFrom}`);
      
      if (!response.ok) {
        console.error(`Odds API Error (getScores): ${response.statusText}`);
        return [];
      }

      const results: OddsApiResult[] = await response.json();
      return results;

    } catch (error) {
      console.error('Error in getScores:', error);
      return [];
    }
  }

  /**
   * Fetch raw scores for debugging purposes
   */
  async getRawScores(sportKey: string, eventId: string): Promise<any> {
    try {
      console.log(`🔍 Debugging Odds API URL (using fetchWithFallback logic)`);
      
      const response = await this.fetchWithFallback(`${sportKey}/scores/`, `&daysFrom=3&eventIds=${eventId}`);
      const status = response.status;
      const statusText = response.statusText;
      
      if (!response.ok) {
        return { error: true, status, statusText };
      }

      const data = await response.json();
      return { error: false, status, data };

    } catch (error: any) {
      return { error: true, message: error.message };
    }
  }
}
