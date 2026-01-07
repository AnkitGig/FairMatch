import * as functions from 'firebase-functions';
import { SYSTEM_CONFIG } from '../config/system';

export interface GoogleResult {
  scores: { home: number; away: number };
  winner: 'home' | 'away' | 'draw';
  status: 'completed' | 'live' | 'scheduled' | 'unknown';
  sources: string[];
  confidence: number;
  rawData?: any;
}

export class GoogleResultChecker {
  private readonly GOOGLE_API_KEY: string;
  private readonly SEARCH_ENGINE_ID: string;

  constructor() {
    // Obtener keys de variables de entorno de Firebase
    this.GOOGLE_API_KEY = (functions as any).config().google?.api_key || process.env.GOOGLE_API_KEY || '';
    this.SEARCH_ENGINE_ID = (functions as any).config().google?.search_engine_id || process.env.GOOGLE_SEARCH_ENGINE_ID || '';
    
    if (!this.GOOGLE_API_KEY || !this.SEARCH_ENGINE_ID) {
      console.warn('⚠️ Google API Keys no configuradas. El servicio de búsqueda fallará.');
    }
  }

  async getLiveResult(event: any): Promise<GoogleResult> {
    try {
      if (!this.GOOGLE_API_KEY) return this.getDefaultResult();

      console.log(`🔍 Buscando en Google: ${event.homeTeam} vs ${event.awayTeam}`);
      
      const searchQuery = this.buildSearchQuery(event);
      const searchResults = await this.googleSearch(searchQuery);
      
      return this.extractResultFromSearch(searchResults, event);
    } catch (error) {
      console.error('❌ Error en Google Result Checker:', error);
      return this.getDefaultResult();
    }
  }

  private buildSearchQuery(event: any): string {
    // Query simplificada: Equipos + Liga + Resultado (sin fecha, confiando en la relevancia de Google)
    return `${event.homeTeam} vs ${event.awayTeam} ${event.league || ''} resultado`;
  }

  private async googleSearch(query: string): Promise<any[]> {
    const url = `https://www.googleapis.com/customsearch/v1?key=${this.GOOGLE_API_KEY}&cx=${this.SEARCH_ENGINE_ID}&q=${encodeURIComponent(query)}`;
    
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Google API error: ${response.status}`);
    }
    
    const data = await response.json();
    return data.items || [];
  }

  private extractResultFromSearch(results: any[], event: any): GoogleResult {
    if (!results || results.length === 0) {
      return this.getDefaultResult();
    }

    const extractedScores: Array<{home: number, away: number, source: string, text: string}> = [];
    
    // Analizar los primeros N resultados
    const limit = SYSTEM_CONFIG.AI.MAX_GOOGLE_SOURCES || 5;
    for (const result of results.slice(0, limit)) {
      const textToAnalyze = (result.title + ' ' + result.snippet).toLowerCase();
      const score = this.parseScoreFromText(textToAnalyze);
      
      if (score) {
        extractedScores.push({
          ...score,
          source: result.displayLink,
          text: textToAnalyze
        });
      }
    }

    if (extractedScores.length === 0) {
      // NEW: Return raw snippets even if regex failed, so AI can analyze them
      return {
        scores: { home: 0, away: 0 },
        winner: 'home',
        status: 'unknown',
        sources: [],
        confidence: 0,
        rawData: {
          totalResults: results.length,
          scoresFound: 0,
          allScores: [],
          snippets: results.slice(0, limit).map(r => r.title + ' ' + r.snippet) // Pass raw text
        }
      };
    }

    const consensus = this.calculateConsensus(extractedScores);
    const winner = this.determineWinner(consensus.home, consensus.away);
    const confidence = this.calculateConfidence(extractedScores, consensus);
    
    return {
      scores: { home: consensus.home, away: consensus.away },
      winner,
      status: 'completed',
      sources: [...new Set(extractedScores.map(s => s.source))],
      confidence,
      rawData: {
        totalResults: results.length,
        scoresFound: extractedScores.length,
        allScores: extractedScores
      }
    };
  }

  private parseScoreFromText(text: string): {home: number, away: number} | null {
    // 1. Preservar barras para detectar fechas, pero normalizar espacios
    let cleanText = text.replace(/\s+/g, ' ');

    // 2. Eliminar fechas explícitas (DD/MM/YYYY o DD/MM) para evitar falsos positivos
    // Ej: 11/30/2025 -> eliminado
    cleanText = cleanText.replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, '');

    // 3. Eliminar horas explícitas (HH:MM) si parecen horas (>12 o seguidas de hs/pm)
    // Ej: 21:30 -> eliminado
    cleanText = cleanText.replace(/\b([0-1][0-9]|2[0-3]):[0-5][0-9]\b/g, '');

    // 4. Ahora sí, limpiar caracteres raros pero dejando guiones y dos puntos
    cleanText = cleanText.replace(/[^\w\s\d\-–:]/g, ' ');

    // Patrones regex para detectar scores (ej: 2-1, 3:0, 1 - 0)
    const patterns = [
      /(\d+)[\s\-–]\s*(\d+)/g,
      /(\d+)\s*:\s*(\d+)/g,
      /resultado.*?(\d+).*?(\d+)/gi,
      /final.*?(\d+).*?(\d+)/gi,
      /(\d+)\s*-\s*(\d+)/g,
    ];
    
    const scores: Array<{home: number, away: number}> = [];
    
    for (const pattern of patterns) {
      const matches = [...cleanText.matchAll(pattern)];
      for (const match of matches) {
        const home = parseInt(match[1]);
        const away = parseInt(match[2]);
        
        // Filtro de cordura: scores imposibles (ej: 99-2024 es una fecha, no un score)
        if (home >= 0 && home <= 20 && away >= 0 && away <= 20) {
          scores.push({ home, away });
        }
      }
    }

    if (scores.length > 0) {
      return this.getMostCommonScore(scores);
    }
    
    return null;
  }

  private getMostCommonScore(scores: Array<{home: number, away: number}>): {home: number, away: number} {
    const scoreCounts = new Map<string, number>();
    
    for (const score of scores) {
      const key = `${score.home}-${score.away}`;
      scoreCounts.set(key, (scoreCounts.get(key) || 0) + 1);
    }
    
    let mostCommon = scores[0];
    let maxCount = 0;
    
    for (const [key, count] of scoreCounts.entries()) {
      if (count > maxCount) {
        maxCount = count;
        const [home, away] = key.split('-').map(Number);
        mostCommon = { home, away };
      }
    }
    
    return mostCommon;
  }

  private calculateConsensus(scores: Array<{home: number, away: number, source: string}>): {home: number, away: number} {
    return this.getMostCommonScore(scores);
  }

  private determineWinner(homeScore: number, awayScore: number): 'home' | 'away' | 'draw' {
    if (homeScore > awayScore) return 'home';
    if (awayScore > homeScore) return 'away';
    return 'draw';
  }

  private calculateConfidence(scores: Array<{home: number, away: number}>, consensus: {home: number, away: number}): number {
    const total = scores.length;
    const matches = scores.filter(score => 
      score.home === consensus.home && score.away === consensus.away
    ).length;
    
    let confidence = matches / total;
    
    // Bonus por múltiples fuentes
    if (total >= 3) confidence += 0.2;
    if (total >= 5) confidence += 0.1;
    
    return Math.min(confidence, 0.99);
  }

  // private formatDateForSearch(date: any): string {
  //   if (!date) return '';
  //   // Manejar Timestamp de Firestore o Date
  //   const d = (date.toDate && typeof date.toDate === 'function') ? date.toDate() : new Date(date);
  //   return d.toISOString().split('T')[0];
  // }

  private getDefaultResult(): GoogleResult {
    return {
      scores: { home: 0, away: 0 },
      winner: 'home', // Default irrelevante si status es unknown
      status: 'unknown',
      sources: [],
      confidence: 0
    };
  }
}
