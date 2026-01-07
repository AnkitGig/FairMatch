import { TheRundownService } from './theRundownService';
import { getRundownSportId } from './sportMappers';

export interface VerificationResult {
  verified: boolean;
  finalResult: 'home' | 'away' | 'draw' | 'uncertain';
  confidence: number;
  method: 'gemini_grounding' | 'legacy_api_only' | 'manual_review' | 'insufficient_data' | 'odds_api' | 'therundown_api';
  details: {
    oddsApiResult?: any;
    timestamp: Date;
    featureFlagEnabled?: boolean;
    verified?: boolean;
    rundownResult?: any;
  };
}

export class UltimateResultVerifier {
  private rundownService: TheRundownService;

  constructor() {
    this.rundownService = new TheRundownService();
  }

  /**
   * Verifica el resultado de un evento usando Odds API (Primario) y TheRundown (Secundario > 4h).
   * La IA ha sido eliminada por orden del usuario para evitar bloqueos.
   */
  async verifyEventResult(event: any, oddsApiResult: any): Promise<VerificationResult> {
    const timestamp = new Date();

    // 1. PRIMARIA: Odds API tiene la verdad absoluta
    // Se requiere que esté "completed" y tenga scores.
    if (oddsApiResult?.completed && oddsApiResult?.scores && oddsApiResult.scores.length > 0) {
      const apiWinner = this.determineWinnerFromScores(oddsApiResult.scores, oddsApiResult.home_team, oddsApiResult.away_team);

      console.log(`🏆 Odds API tiene resultado oficial: ${apiWinner}.`);
      return {
        verified: true,
        finalResult: apiWinner,
        confidence: 1.0,
        method: 'odds_api',
        details: {
          oddsApiResult,
          timestamp,
          featureFlagEnabled: false
        }
      };
    }

    // 2. SECUNDARIA: TheRundown API (Solo si pasaron > 4 horas desde el inicio)
    // Esto resuelve el problema de eventos "zombies" donde Odds API no actualiza.
    const commenceTime = new Date(event.commence_time);
    const now = new Date();
    const hoursSinceStart = (now.getTime() - commenceTime.getTime()) / (1000 * 60 * 60);

    if (hoursSinceStart > 4) {
      console.log(`⏳ Evento antiguo (>4h). Intentando verificación con TheRundown...`);
      const sportId = getRundownSportId(event.sport_key);

      if (sportId) {
        try {
          const rundownResult = await this.rundownService.getEventResult({
            oddsApiSportKey: event.sport_key,
            startTime: { _seconds: commenceTime.getTime() / 1000 }, // Mocking Firestore Timestamp
            homeTeam: event.home_team,
            awayTeam: event.away_team
          });

          if (rundownResult && rundownResult.winner) {
            console.log(`✅ TheRundown verificó el evento: ${rundownResult.winner}`);
            return {
              verified: true,
              finalResult: rundownResult.winner,
              confidence: 0.95,
              method: 'therundown_api',
              details: {
                oddsApiResult,
                timestamp,
                featureFlagEnabled: false,
                rundownResult
              }
            };
          } else {
            console.log(`⚠️ TheRundown no encontró el evento o resultado.`);
          }
        } catch (error) {
          console.error(`❌ Error consultando TheRundown:`, error);
        }
      } else {
        console.log(`ℹ️ No hay mapeo de TheRundown para ${event.sport_key}`);
      }
    }

    // Si ninguna API lo tiene confirmado, no hacemos NADA (Manual Review implícito por falta de acción)
    return {
      verified: false,
      finalResult: 'uncertain',
      confidence: 0,
      method: 'insufficient_data',
      details: {
        oddsApiResult,
        timestamp,
        featureFlagEnabled: false
      }
    };
  }

  private determineWinnerFromScores(scores: any[], homeTeam: string, awayTeam: string): 'home' | 'away' | 'draw' {
    if (!scores) return 'home';
    const hScoreObj = scores.find((s: any) => s.name === homeTeam);
    const aScoreObj = scores.find((s: any) => s.name === awayTeam);
    if (!hScoreObj || !aScoreObj) return 'home';
    const h = parseInt(hScoreObj.score);
    const a = parseInt(aScoreObj.score);
    if (h > a) return 'home';
    if (a > h) return 'away';
    return 'draw';
  }
}
