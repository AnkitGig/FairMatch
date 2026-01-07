import { GoogleGenerativeAI } from '@google/generative-ai';

export interface GeminiVerificationResult {
  verified: boolean;
  winner: 'home' | 'away' | 'draw' | 'uncertain';
  finalVerdict: 'home' | 'away' | 'draw' | 'uncertain'; // Alias para compatibilidad
  confidence: number; // Para compatibilidad
  score: { home: number; away: number };
  reasoning: string;
  sources: string[];
  status: 'completed' | 'live' | 'postponed' | 'unknown';
  statusLabel: string; // "Finalizado", "En Vivo", etc.
}

export class GeminiSearchAgent {
  private genAI: GoogleGenerativeAI;
  private model: any;
  private readonly API_KEY: string;

  constructor() {
    // Se busca la key en variables de entorno (Standard para Gen 2)
    this.API_KEY = process.env.GEMINI_API_KEY || '';
    
    if (!this.API_KEY) {
      console.warn('⚠️ Gemini API Key no configurada. El agente fallará.');
    }

    this.genAI = new GoogleGenerativeAI(this.API_KEY);
    
    // Usamos gemini-2.0-flash-exp con la nueva sintaxis de tools
    this.model = this.genAI.getGenerativeModel({ 
      model: "gemini-2.0-flash-exp",
      tools: [{
        // @ts-ignore - La librería puede no tener los tipos actualizados aún
        googleSearch: {} 
      }],
      generationConfig: {
        responseMimeType: "application/json"
      }
    });
  }

  async verifyEventResult(event: any): Promise<GeminiVerificationResult> {
    if (!this.API_KEY) return this.getDefaultResult("Falta API Key");

    try {
      const prompt = this.buildPrompt(event);
      console.log(`🤖 Gemini Agent buscando: ${event.homeTeam} vs ${event.awayTeam}`);

      const result = await this.model.generateContent(prompt);
      const response = await result.response;
      const text = response.text();
      
      // Extraer metadatos de grounding si existen (fuentes)
      const groundingMetadata = response.candidates?.[0]?.groundingMetadata;
      const sources = groundingMetadata?.groundingChunks
        ?.map((chunk: any) => chunk.web?.uri)
        .filter((uri: string) => uri) || [];

      return this.parseResponse(text, sources);

    } catch (error: any) {
      console.error('❌ Error en Gemini Search Agent:', error);
      return this.getDefaultResult(error.message);
    }
  }

  private buildPrompt(event: any): string {
    let startDate = new Date();
    if (event.kickoffAt || event.startTime) {
      const d = new Date(event.kickoffAt || event.startTime);
      if (!isNaN(d.getTime())) {
        startDate = d;
      }
    }
    
    const dateStr = startDate.toLocaleDateString('es-ES', { 
      year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' 
    });
    
    let startTimeStr = '';
    try {
        startTimeStr = startDate.toISOString();
    } catch (e) {
        startTimeStr = new Date().toISOString();
    }

    // Detección de deporte para contexto (MMA, Boxeo, etc)
    const sportKey = (event.sportKey || '').toLowerCase();
    const league = (event.league || '').toLowerCase();
    
    const isMMA = sportKey.includes('mma') || league.includes('ufc') || league.includes('mma') || league.includes('pfl') || league.includes('bellator');
    const isBoxing = sportKey.includes('boxing') || league.includes('boxing') || league.includes('boxeo');
    
    let sportContext = event.league || 'Evento Deportivo';
    if (isMMA) sportContext = 'Combate de MMA (UFC, PFL, Bellator, etc)';
    if (isBoxing) sportContext = 'Combate de Boxeo';

    return `
    Actúa como un experto verificador de resultados deportivos.
    
    TAREA PRINCIPAL:
    Realiza una búsqueda en Google para encontrar el resultado.
    Queries sugeridas: 
    - "RESULTADO ${event.homeTeam} vs ${event.awayTeam}"
    - "Winner ${event.homeTeam} vs ${event.awayTeam}"
    - "${event.homeTeam} vs ${event.awayTeam} fight result"
    - "${event.homeTeam} vs ${event.awayTeam} score"
    
    OBJETIVO:
    Encontrar el resultado FINAL y OFICIAL del evento.

    DETALLES DEL EVENTO (Referencia):
    - Deporte/Contexto: ${sportContext}
    - Participante 1 (Local/Home): ${event.homeTeam}
    - Participante 2 (Visitante/Away): ${event.awayTeam}
    - Fecha de Inicio (UTC): ${startTimeStr}
    - Fecha aproximada (Texto): ${dateStr}

    REQUISITO CRÍTICO DE TIEMPO:
    - El evento comenzó el ${startTimeStr}.
    - Solo considera noticias, tweets o resultados publicados DESPUÉS de 1 hora del inicio del evento.
    - Ignora cualquier resultado de enfrentamientos previos (años anteriores o meses anteriores).
    - Verifica que la fecha de la noticia coincida con el evento actual.

    INSTRUCCIONES DE VERIFICACIÓN:
    1. Prioriza fuentes como Flashscore, ESPN, Sherdog (MMA), BoxRec (Boxeo), Google Sports, Tapology.
    2. Verifica si el evento ya finalizó. Si es HOY, busca reportes de "acaba de terminar" o "en vivo".
    3. Determina quién fue el GANADOR OFICIAL.
    4. Si es Fútbol/Basket/Tenis: Busca el marcador exacto.
    5. Si es MMA/Boxeo: Busca el ganador del combate (por KO, Decisión, Sumisión, etc.).
    6. IMPORTANTE: Si encuentras noticias contradictorias o solo previas, marca como "verified": false. NO ADIVINES.

    FORMATO DE RESPUESTA (JSON PURO):
    {
      "verified": boolean (true SOLO si encontraste un resultado definitivo y oficial, false si no),
      "winner": "home" | "away" | "draw" | "uncertain",
      "score": { "home": number, "away": number }, // Si es MMA/Boxeo y ganó Home, pon 1-0. Si ganó Away, 0-1.
      "reasoning": "Explicación detallada del resultado encontrado (ej: 'Ganó por KO en el 2do round')",
      "status": "completed" | "live" | "postponed" | "unknown"
    }
    `;
  }

  private parseResponse(text: string, sources: string[]): GeminiVerificationResult {
    try {
      let jsonStr = text;
      // Intentar extraer bloque JSON (con o sin etiqueta 'json')
      const jsonMatch = text.match(/```(?:json)?([\s\S]*?)```/);
      if (jsonMatch && jsonMatch[1]) {
        jsonStr = jsonMatch[1].trim();
      } else {
        // Fallback: buscar primer { y último }
        const firstBrace = text.indexOf('{');
        const lastBrace = text.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace !== -1) {
          jsonStr = text.substring(firstBrace, lastBrace + 1);
        }
      }
      
      // Limpieza adicional para JSON malformado común
      // Eliminar comentarios // o /* */ si existen (simple regex, no perfecto pero ayuda)
      jsonStr = jsonStr.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      
      const data = JSON.parse(jsonStr);

      const verified = data.verified && data.status === 'completed';

      const status = data.status || 'unknown';
      const statusMap: Record<string, string> = {
        'completed': 'Finalizado',
        'live': 'En Vivo',
        'postponed': 'Postergado',
        'unknown': 'Desconocido'
      };

      return {
        verified: verified,
        winner: data.winner,
        finalVerdict: data.winner, // Alias
        confidence: verified ? 0.95 : 0, // Estimación
        score: data.score || { home: 0, away: 0 },
        reasoning: data.reasoning,
        sources: sources.length > 0 ? sources : ['Google Search (Grounding)'],
        status: status,
        statusLabel: statusMap[status] || status
      };
    } catch (error) {
      console.error('❌ Error parseando JSON de Gemini:', text);
      return this.getDefaultResult("Error de formato JSON en respuesta IA");
    }
  }

  private getDefaultResult(reason: string): GeminiVerificationResult {
    return {
      verified: false,
      winner: 'uncertain',
      finalVerdict: 'uncertain',
      confidence: 0,
      score: { home: 0, away: 0 },
      reasoning: `Fallo en agente: ${reason}`,
      sources: [],
      status: 'unknown',
      statusLabel: 'Desconocido'
    };
  }
}
