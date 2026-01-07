import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import axios from 'axios';
import { logger } from 'firebase-functions';

const db = admin.firestore();

// ==========================================
// DICTIONARY OF SPORTS (From Backup V11)
// ==========================================

export const PRIORITY_SPORTS = [
  // Fútbol - Top 10 Ligas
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
];

// Combine lists for the "Complete Dictionary"
const ALL_SPORTS = [...PRIORITY_SPORTS, ...SECONDARY_SPORTS];

interface OddsApiSport {
  key: string;
  group: string;
  title: string;
  description: string;
  active: boolean;
  has_outrights: boolean;
}

interface OddsApiEvent {
  id: string;
  sport_key: string;
  sport_title: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers?: Array<{
    key: string;
    markets: Array<{
      key: string;
      outcomes: Array<{
        name: string;
        price: number;
      }>;
    }>;
  }>;
}

/**
 * Helper to map Odds API sport key to our internal structure
 */
function mapSportToInternal(apiSport: OddsApiSport) {
  // Try to find in our dictionary first
  const knownSport = ALL_SPORTS.find(s => s.key === apiSport.key);
  if (knownSport) return knownSport;

  // Fallback: Generate a generic mapping
  let sportType = 'unknown';
  let leagueCode = apiSport.title.toUpperCase().replace(/\s+/g, '_').substring(0, 10);

  if (apiSport.group === 'Soccer') {
    sportType = 'soccer';
    leagueCode = apiSport.title.replace('Soccer', '').trim().substring(0, 3).toUpperCase();
  } else if (apiSport.group === 'Basketball') {
    sportType = 'basketball';
  } else if (apiSport.group === 'American Football') {
    sportType = 'americanfootball';
  } else if (apiSport.group === 'Ice Hockey') {
    sportType = 'icehockey';
  } else if (apiSport.group === 'Baseball') {
    sportType = 'baseball';
  } else if (apiSport.group === 'Tennis') {
    sportType = 'tennis';
  } else if (apiSport.group === 'Mixed Martial Arts') {
    sportType = 'mma';
  } else if (apiSport.group === 'Boxing') {
    sportType = 'boxing';
  } else if (apiSport.group === 'Cricket') {
    sportType = 'cricket';
  } else if (apiSport.group === 'Rugby League' || apiSport.group === 'Rugby Union') {
    sportType = 'rugby';
  }

  return {
    key: apiSport.key,
    name: apiSport.title,
    sport: sportType,
    league: leagueCode
  };
}

/**
 * Cloud Function to sync events from The Odds API
 * Runs every 6 hours to respect API limits while keeping data fresh.
 */
export const syncEventsFromOddsApi = onSchedule({
  schedule: 'every 6 hours',
  timeoutSeconds: 540, // 9 minutes
  memory: '512MiB',
  timeZone: 'America/Los_Angeles',
}, async (event) => {
  const apiKey = process.env.ODDS_API_KEY || '6a2ab95b714f04f320e4d904a9a88646';
  
  logger.info('[syncEvents] 🚀 Starting full sync...');
  
  try {
    // 1. Fetch ALL active sports first
    logger.info('[syncEvents] Fetching active sports list...');
    const sportsResponse = await axios.get<OddsApiSport[]>(`https://api.the-odds-api.com/v4/sports`, {
      params: { apiKey }
    });
    
    const activeSports = sportsResponse.data;
    logger.info(`[syncEvents] Found ${activeSports.length} active sports.`);

    let totalEvents = 0;
    let totalErrors = 0;

    // 2. Iterate over ALL active sports
    for (const apiSport of activeSports) {
        // Map to our internal structure
        const sport = mapSportToInternal(apiSport);
        
        // Skip unsupported sports if needed, or log them
        if (sport.sport === 'unknown') {
            logger.warn(`[syncEvents] Skipping unknown sport group: ${apiSport.group} (${apiSport.key})`);
            continue;
        }

        logger.info(`[syncEvents] 📡 Fetching ${sport.name} (${sport.key})...`);
        
        try {
          const response = await axios.get<OddsApiEvent[]>(`https://api.the-odds-api.com/v4/sports/${sport.key}/odds`, {
            params: {
              apiKey,
              regions: 'eu,us', // Expanded regions to get more coverage
              markets: 'h2h',
              oddsFormat: 'decimal',
            }
          });

          const events = response.data;
          if (!events || events.length === 0) {
             logger.info(`[syncEvents] No events found for ${sport.key}`);
             continue;
          }

          logger.info(`[syncEvents] Found ${events.length} events for ${sport.key}`);

          const batch = db.batch();
          let batchCount = 0;

          for (const apiEvent of events) {
            const eventRef = db.collection('events').doc(apiEvent.id);
            
            // Calculate average odds
            let avgHome = 0, avgAway = 0, avgDraw = 0;
            let count = 0;

            if (apiEvent.bookmakers && apiEvent.bookmakers.length > 0) {
                apiEvent.bookmakers.forEach(bookmaker => {
                    const market = bookmaker.markets.find(m => m.key === 'h2h');
                    if (market) {
                        const home = market.outcomes.find(o => o.name === apiEvent.home_team)?.price;
                        const away = market.outcomes.find(o => o.name === apiEvent.away_team)?.price;
                        const draw = market.outcomes.find(o => o.name === 'Draw')?.price;

                        if (home && away) {
                            avgHome += home;
                            avgAway += away;
                            if (draw) avgDraw += draw;
                            count++;
                        }
                    }
                });
            }

            if (count > 0) {
                avgHome = Number((avgHome / count).toFixed(2));
                avgAway = Number((avgAway / count).toFixed(2));
                avgDraw = count > 0 && avgDraw > 0 ? Number((avgDraw / count).toFixed(2)) : 0;
            } else {
                // Skip events with no odds
                continue;
            }

            const eventData = {
              id: apiEvent.id,
              homeTeam: apiEvent.home_team,
              awayTeam: apiEvent.away_team,
              league: sport.league, // Use our normalized league code
              sportKey: apiEvent.sport_key,
              sport: sport.sport,   // Use our normalized sport category
              startTime: admin.firestore.Timestamp.fromDate(new Date(apiEvent.commence_time)),
              status: 'upcoming',
              syncedAt: admin.firestore.FieldValue.serverTimestamp(),
              // Store initial odds for reference/AI
              initialOdds: {
                  home: avgHome,
                  away: avgAway,
                  draw: avgDraw
              },
              // Metadata for Odds API
              oddsApiId: apiEvent.id,
              oddsApiSportKey: apiEvent.sport_key
            };

            // Use set with merge: true to update existing or create new
            batch.set(eventRef, eventData, { merge: true });
            batchCount++;
            totalEvents++;

            // Commit batch if limit reached (400)
            if (batchCount >= 400) {
                await batch.commit();
                batchCount = 0;
            }
          }

          // Commit remaining
          if (batchCount > 0) {
              await batch.commit();
          }

        } catch (error: any) {
          // Handle quota exceeded or other API errors gracefully
          if (error.response && error.response.status === 401) {
             logger.error('[syncEvents] ⛔ API Key invalid or quota exceeded.');
             break; // Stop processing to avoid spamming
          }
          logger.error(`[syncEvents] ❌ Error syncing ${sport.key}:`, error.message);
          totalErrors++;
        }
        
        // Rate limiting: Pause 1s between sports to be nice to the API
        await new Promise(resolve => setTimeout(resolve, 1000));
    }

    logger.info(`[syncEvents] ✅ Sync complete. Total events: ${totalEvents}, Errors: ${totalErrors}`);

  } catch (error: any) {
    logger.error('[syncEvents] Critical error in sync process:', error);
  }
});
