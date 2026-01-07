import * as functions from 'firebase-functions';

export interface AIVerification {
  consistent: boolean;
  confidence: number;
  discrepancies: string[];
  finalVerdict: 'home' | 'away' | 'draw' | 'uncertain';
  reasoning: string;
  suggestedAction: 'auto_settle' | 'manual_review' | 'wait';
}

export class AIConsistencyChecker {
  private readonly OPENAI_API_KEY: string;

  constructor() {
    this.OPENAI_API_KEY = (functions as any).config().openai?.api_key || process.env.OPENAI_API_KEY || '';
    
    if (!this.OPENAI_API_KEY) {
      console.warn('⚠️ OpenAI API Key no configurada. La verificación IA fallará.');
    }
  }

  async verifyConsistency(googleResult: any, oddsApiResult: any, event: any): Promise<AIVerification> {
    try {
      if (!this.OPENAI_API_KEY) return this.getDefaultVerification();

      const prompt = this.buildVerificationPrompt(googleResult, oddsApiResult, event);
      const aiResponse = await this.callOpenAI(prompt);
      return this.parseAIResponse(aiResponse);
    } catch (error) {
      console.error('❌ Error en IA Consistency Checker:', error);
      return this.getDefaultVerification();
    }
  }

  private buildVerificationPrompt(googleResult: any, oddsApiResult: any, event: any): string {
    const snippets = googleResult.rawData?.snippets ? googleResult.rawData.snippets.join('\n---\n') : 'No hay snippets disponibles.';

    return `
ANÁLISIS DE CONSISTENCIA - VERIFICADOR DE RESULTADOS DEPORTIVOS

**INFORMACIÓN DEL EVENTO:**
- Partido: ${event.homeTeam} vs ${event.awayTeam}
- Fecha: ${new Date(event.kickoffAt || event.startTime).toLocaleDateString()}
- Liga: ${event.league || 'No especificada'}
- Deporte: ${event.sport || 'No especificado'}

**RESULTADO DE GOOGLE (Fuente Primaria - Búsqueda Web):**
- Marcador Detectado (Regex): ${googleResult.scores?.home || 'N/A'} - ${googleResult.scores?.away || 'N/A'}
- Ganador Detectado (Regex): ${googleResult.winner || 'N/A'} 

**FRAGMENTOS DE BÚSQUEDA (RAW TEXT):**
Analiza estos textos cuidadosamente para encontrar el resultado real, especialmente si el Regex falló o es un deporte complejo (Cricket, Béisbol, etc.):
${snippets}

**RESULTADO DE ODDS API (Fuente Secundaria):**
- Marcador: ${oddsApiResult?.scores?.home || 'N/A'} - ${oddsApiResult?.scores?.away || 'N/A'}
- Ganador: ${oddsApiResult?.winner || 'N/A'}
- Estado: ${oddsApiResult?.completed ? 'FINALIZADO' : 'EN JUEGO'}

**INSTRUCCIONES PARA EL ANÁLISIS:**
1. Tu tarea PRINCIPAL es determinar quién ganó basándote en los "FRAGMENTOS DE BÚSQUEDA" y "ODDS API".
2. Si es Cricket, Béisbol o deportes con marcadores complejos (ej: 164/7), IGNORA el "Marcador Detectado (Regex)" si parece incorrecto y usa tu comprensión lectora de los fragmentos.
3. Si los fragmentos dicen claramente "X beat Y" o "X won by...", confía en eso.
4. Verificar si los marcadores son consistentes entre fuentes.

**RESPONDER EXCLUSIVAMENTE EN FORMATO JSON:**
{
  "consistent": boolean,
  "confidence": number (0-1),
  "discrepancies": string[],
  "finalVerdict": "home" | "away" | "draw" | "uncertain",
  "reasoning": "explicación concisa de 1-2 frases",
  "suggestedAction": "auto_settle" | "manual_review" | "wait"
}
    `;
  }

  private async callOpenAI(prompt: string): Promise<string> {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-3.5-turbo',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.1,
        max_tokens: 300
      })
    });

    if (!response.ok) {
      throw new Error(`OpenAI API error: ${response.status}`);
    }

    const data = await response.json();
    return data.choices[0].message.content;
  }

  private parseAIResponse(aiResponse: string): AIVerification {
    try {
      const parsed = JSON.parse(aiResponse);
      
      if (typeof parsed.consistent !== 'boolean' || 
          typeof parsed.confidence !== 'number' ||
          !Array.isArray(parsed.discrepancies)) {
        throw new Error('Respuesta IA con estructura inválida');
      }
      
      return parsed;
    } catch (error) {
      console.error('❌ Error parseando respuesta IA:', aiResponse);
      return this.getDefaultVerification();
    }
  }

  private getDefaultVerification(): AIVerification {
    return {
      consistent: false,
      confidence: 0,
      discrepancies: ['Error en verificación IA'],
      finalVerdict: 'uncertain',
      reasoning: 'No se pudo completar la verificación automática',
      suggestedAction: 'manual_review'
    };
  }
}
