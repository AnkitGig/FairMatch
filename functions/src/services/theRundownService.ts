import axios from 'axios';
import { getRundownSportId } from './sportMappers';

const RUNDOWN_API_KEY = '92e673455bmsh699edb1c8ed005ep1f5450jsn73e862286d28';
const RUNDOWN_HOST = 'therundown-therundown-v1.p.rapidapi.com';
const BASE_URL = 'https://therundown-therundown-v1.p.rapidapi.com';

interface RundownEvent {
    event_id: string;
    event_date: string;
    score: {
        score_away: number;
        score_home: number;
        winner_away: number;
        winner_home: number;
        event_status: string;
    };
    teams: [
        { name: string; is_away: boolean; is_home: boolean },
        { name: string; is_away: boolean; is_home: boolean }
    ];
}

export class TheRundownService {
    
    /**
     * Tries to find the event result in TheRundown API.
     * Returns a normalized result object if found and completed.
     */
    async getEventResult(event: any): Promise<{ completed: boolean; winner?: 'home' | 'away' | 'draw'; scores?: any[] } | null> {
        const sportId = getRundownSportId(event.oddsApiSportKey);
        
        if (!sportId) {
            console.log(`⚠️ TheRundown: No mapping for sport ${event.oddsApiSportKey}`);
            return null;
        }

        // Format date to YYYY-MM-DD
        const date = new Date(event.startTime._seconds * 1000).toISOString().split('T')[0];
        
        try {
            console.log(`🚑 TheRundown: Fetching ${event.oddsApiSportKey} (ID: ${sportId}) for ${date}...`);
            
            const response = await axios.get(`${BASE_URL}/sports/${sportId}/events/${date}`, {
                headers: {
                    'x-rapidapi-key': RUNDOWN_API_KEY,
                    'x-rapidapi-host': RUNDOWN_HOST
                }
            });

            const events: RundownEvent[] = response.data.events;
            
            if (!events || events.length === 0) {
                console.log(`⚠️ TheRundown: No events found for date ${date}`);
                return null;
            }

            // Find the specific match using Fuzzy Matching
            const match = this.findMatch(event, events);

            if (match) {
                const status = match.score.event_status;
                console.log(`✅ TheRundown: Match FOUND! Status: ${status}`);
                
                if (status === 'STATUS_FINAL') {
                    const homeScore = match.score.score_home;
                    const awayScore = match.score.score_away;
                    
                    let winner: 'home' | 'away' | 'draw' = 'draw';
                    if (homeScore > awayScore) winner = 'home';
                    if (awayScore > homeScore) winner = 'away';

                    return {
                        completed: true,
                        winner,
                        scores: [
                            { name: event.homeTeam, score: homeScore.toString() },
                            { name: event.awayTeam, score: awayScore.toString() }
                        ]
                    };
                } else {
                    console.log(`⏳ TheRundown: Event found but not final yet.`);
                }
            } else {
                console.log(`❌ TheRundown: Could not find match for ${event.homeTeam} vs ${event.awayTeam}`);
            }

        } catch (error: any) {
            console.error(`❌ TheRundown Error: ${error.message}`);
        }

        return null;
    }

    private findMatch(myEvent: any, rundownEvents: RundownEvent[]): RundownEvent | undefined {
        const myHome = this.normalizeName(myEvent.homeTeam);
        const myAway = this.normalizeName(myEvent.awayTeam);

        return rundownEvents.find(rEvent => {
            const rHomeTeam = rEvent.teams.find(t => t.is_home);
            const rAwayTeam = rEvent.teams.find(t => t.is_away);

            if (!rHomeTeam || !rAwayTeam) return false;

            const rHome = this.normalizeName(rHomeTeam.name);
            const rAway = this.normalizeName(rAwayTeam.name);

            // Check similarity
            const homeSim = this.diceCoefficient(myHome, rHome);
            const awaySim = this.diceCoefficient(myAway, rAway);

            // Threshold: 0.6 (60% similarity) is usually safe for team names
            // e.g. "Man Utd" vs "Manchester United"
            // Using a slightly higher threshold for safety
            return homeSim > 0.65 && awaySim > 0.65;
        });
    }

    private normalizeName(name: string): string {
        return name.toLowerCase().replace(/[^a-z0-9]/g, '');
    }

    // Sørensen–Dice coefficient for string similarity
    private diceCoefficient(s1: string, s2: string): number {
        if (!s1.length || !s2.length) return 0;
        if (s1 === s2) return 1;

        const bigrams1 = this.getBigrams(s1);
        const bigrams2 = this.getBigrams(s2);
        
        // Clone bigrams2 to avoid mutation issues if called repeatedly (though here it's fresh)
        const bg2Copy = [...bigrams2];

        let intersection = 0;
        for (const bg1 of bigrams1) {
            for (let i = 0; i < bg2Copy.length; i++) {
                if (bg1 === bg2Copy[i]) {
                    intersection++;
                    bg2Copy.splice(i, 1); // Remove match to avoid double counting
                    break;
                }
            }
        }

        return (2 * intersection) / (bigrams1.length + bigrams2.length);
    }

    private getBigrams(str: string): string[] {
        const bigrams: string[] = [];
        for (let i = 0; i < str.length - 1; i++) {
            bigrams.push(str.substring(i, i + 2));
        }
        return bigrams;
    }
}
