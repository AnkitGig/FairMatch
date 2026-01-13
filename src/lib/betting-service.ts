import { auth } from './firebase';
import { stripUndefinedDeep } from './stripUndefined';
import { SportEvent } from './mock-data';
import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';
import { v4 as uuidv4 } from 'uuid';

// URL de la Cloud Function V2 (Cloud Run)
// ✅ VERIFICADO: URL obtenida de `firebase functions:list`
const CREATE_BET_URL = (import.meta.env.VITE_API_URL_CREATE_BET || 'https://createbetv2-codqmyfvjq-uc.a.run.app')
  .replace(/\/api\/createBet\b/i, '/createBetV2');
const FILL_BET_URL = (import.meta.env.VITE_API_URL_FILL_BET || 'https://fillbetv2-codqmyfvjq-uc.a.run.app')
  .replace(/\/api\/fillBet\b/i, '/fillBetV2');

export interface CreateBetData {
  eventId: string;
  outcome: 'home' | 'draw' | 'away';
  odds: number;
  stakeAmount: number;
  requestId: string; // ✅ OBLIGATORIO: Trazabilidad única
  stakeMicro?: number; // ✅ NUEVO: Campo explícito para micro-unidades
  selection?: string;  // ✅ NUEVO: Campo V2
  side?: string;       // ✅ NUEVO: Campo V2
  mode?: string;       // ✅ NUEVO: Campo V2
  allowPartial?: boolean; // ✅ NUEVO: Fills Parciales
  isRealMode: boolean;
  eventData: SportEvent & { startTime: { seconds: number; nanoseconds: number; } };
  isShadow?: boolean; // ✅ NUEVO: Flag para Shadow Mode
}

/**
 * Crear una nueva apuesta (orden) usando Cloud Functions V2
 */
export async function createBet(data: CreateBetData): Promise<{ success: boolean, betId?: string, error?: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Usuario no autenticado.');
  }

  if (!data.eventData.league) {
    throw new Error("La liga (league) es requerida");
  }

  const payload = stripUndefinedDeep(data);
  const idToken = await user.getIdToken();
  
  // Generar Idempotency Key única (UUID v4) para evitar colisiones y caching incorrecto
  const idempotencyKey = uuidv4();

  try {
    const response = await fetch(CREATE_BET_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({ data: payload }),
    });

    // ✅ MANEJO SEGURO DE RESPUESTAS NO-JSON
    if (!response.ok) {
      let errorMessage;
      
      // Intentar leer como texto primero
      const responseText = await response.text();
      
      try {
        // Si es JSON, extraer mensaje de error
        const errorData = JSON.parse(responseText);
        errorMessage = errorData.error || errorData.message || response.statusText;
      } catch {
        // Si no es JSON, usar el texto crudo o status
        errorMessage = responseText || `Error ${response.status}: ${response.statusText}`;
      }
      
      console.error('❌ Error del servidor:', {
        status: response.status,
        message: errorMessage
      });
      
      throw new Error(errorMessage);
    }

    // ✅ PROCESAR RESPUESTA EXITOSA
    const responseData = await response.json();
    
    // ✅ FIX: Mapear respuesta del backend (ok: true) a lo que espera el frontend (success: true)
    // Algunos backends devuelven { result: ... } o { data: ... }
    const resultData = responseData.data || responseData.result || responseData;

    // ----------------------------------------------------------------
    // 🛡️ SHADOW LAUNCH V3 (FIRE-AND-FORGET)
    // Enviamos la apuesta a V3 en segundo plano sin esperar respuesta
    // y sin afectar el flujo principal.
    // ----------------------------------------------------------------
    try {
        // Usamos la función local placeBetV3 que apunta al motor Redis (HTTP)
        // en lugar de la función Callable antigua.
        placeBetV3({
            ...data,
            isShadow: true // 🕵️‍♂️ MODO SOMBRA
        }).catch(err => {
          // Ignorar errores de mantenimiento o servicio no disponible en modo sombra
          if (err.message && (err.message.includes('maintenance') || err.message.includes('Service Unavailable'))) {
             return;
          }
          console.warn('⚠️ Shadow V3 Error (Ignored):', err);
        });
    } catch (shadowError) {
        console.warn('⚠️ Failed to initiate Shadow V3:', shadowError);
    }
    // ----------------------------------------------------------------
    
    return {
      success: true,
      betId: resultData.betId || responseData.betId,
      ...resultData
    };

  } catch (error) {
    console.error('❌ Error calling createBet HTTP Function:', error);
    return { success: false, error: (error as Error).message };
  }
}

/**
 * Aceptar una apuesta existente (Taker) usando Cloud Functions V2
 */
export const acceptBet = async (betId: string, mode: string, amountMicro?: number) => {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Usuario no autenticado.');
  }

  const idToken = await user.getIdToken();

  try {
    const response = await fetch(FILL_BET_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`,
        'Idempotency-Key': 'fill_' + Date.now() + '_' + Math.random()
      },
      body: JSON.stringify({ 
        betId, 
        amountMicro 
      }),
    });

    if (!response.ok) {
      let errorMessage;
      const responseText = await response.text();
      try {
        const errorData = JSON.parse(responseText);
        errorMessage = errorData.error || errorData.message || response.statusText;
      } catch {
        errorMessage = responseText || `Error ${response.status}: ${response.statusText}`;
      }
      throw new Error(errorMessage);
    }

    const responseData = await response.json();
    const resultData = responseData.data || responseData.result || responseData;
    
    return {
      success: true,
      fillId: resultData.fillId,
      ...resultData
    };

  } catch (error) {
    console.error('❌ Error calling fillBet HTTP Function:', error);
    return { success: false, error: (error as Error).message };
  }
};

/**
 * V3: Place Bet (Unified Maker/Taker) via Redis Engine
 * This is the high-performance entry point.
 */
export async function placeBetV3(data: CreateBetData): Promise<{ success: boolean, betId?: string, error?: string, matchedAmount?: number }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Usuario no autenticado.');
  }

  const idToken = await user.getIdToken();
  const V3_ENDPOINT = 'https://us-central1-fairmatch-evo.cloudfunctions.net/placeBetRedis';

  try {
    // Prepare payload matching what placeBetLogic expects
    const payload = {
        eventId: data.eventId,
        selection: data.selection || data.outcome,
        side: (data.side || 'BACK').toLowerCase(), // Redis logic expects lowercase
        stake: data.stakeAmount,
        odds: data.odds,
        requestId: data.requestId,
        mode: data.mode || (data.isRealMode ? 'real' : 'virtual'),
        isShadow: data.isShadow // Pass shadow flag
    };

    const response = await fetch(V3_ENDPOINT, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${idToken}`
        },
        body: JSON.stringify({ data: payload }) // ✅ FIXED: Wrapped in { data: ... } for Callable Protocol
    });

    if (!response.ok) {
        const errorText = await response.text();
        let errorMessage = errorText;
        try {
            const errorJson = JSON.parse(errorText);
            // Firebase Callable Errors usually have { error: { message: "..." } }
            errorMessage = errorJson.error?.message || errorJson.error || errorJson.message || errorText;
        } catch (e) {}
        throw new Error(errorMessage);
    }

    const responseJson = await response.json();
    // Callable response is { result: ... }
    const dataResult = responseJson.result || responseJson;

    return {
        success: true,
        betId: dataResult.betId,
        matchedAmount: dataResult.matchedAmount,
        ...dataResult
    };

  } catch (error) {
    console.error('❌ Error calling placeBetV3 (Redis):', error);
    return { success: false, error: (error as Error).message };
  }
}

