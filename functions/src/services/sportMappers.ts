
// Mapping from Odds API keys to TheRundown Sport IDs
// Based on TheRundown documentation and standard IDs

export const ODDS_API_TO_RUNDOWN: Record<string, number> = {
    // --- US MAJOR SPORTS ---
    'americanfootball_nfl': 2,
    'americanfootball_ncaaf': 1,
    'basketball_nba': 4,
    'basketball_ncaab': 5,
    'baseball_mlb': 3,
    'icehockey_nhl': 6,
    'mma_mixed_martial_arts': 7, // UFC
    'basketball_wnba': 8, // WNBA (if supported)

    // --- SOCCER (Limited support in TheRundown, mapping major leagues if available) ---
    // Note: TheRundown is US-centric. Soccer IDs might vary or require specific endpoints.
    // Using generic ID 10 (Soccer) or specific league IDs if known. 
    // For now, we map the ones we are sure about or leave them undefined to avoid errors.
    'soccer_usa_mls': 10, // MLS often falls under generic soccer or specific ID
    'soccer_epl': 10,
    'soccer_uefa_champs_league': 10,
    
    // --- OTHERS ---
    // Add more mappings as we discover TheRundown IDs for specific leagues
};

export function getRundownSportId(oddsApiKey: string): number | null {
    return ODDS_API_TO_RUNDOWN[oddsApiKey] || null;
}
