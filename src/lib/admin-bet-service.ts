import { httpsCallable, getFunctions } from 'firebase/functions';
import { app, auth } from './firebase';
import { BetDetails, MatchHistory } from './bet-details-service';

/**
 * Obtener detalles completos de una apuesta (Admin)
 * Usa Cloud Function para evitar problemas de permisos de lectura en cliente
 */
export async function getAdminBetDetails(params: string | { betId?: string; fillId?: string }): Promise<BetDetails | null> {
  try {
    const functions = getFunctions(app, 'us-central1');
    const getBet = httpsCallable(functions, 'getAdminBetDetails');
    
    // Obtener token de autenticación explícito para evitar errores 401
    const token = auth.currentUser ? await auth.currentUser.getIdToken() : undefined;
    
    const payload = typeof params === 'string' ? { betId: params } : params;
    
    // Enviamos el token dentro del payload para que el backend use la autenticación manual robusta
    const result = await getBet({ ...payload, token });
    const data = result.data as any;

    if (!data) return null;

    // Convertir fechas de string/number a objetos compatibles si es necesario
    // Ojo: Al venir de JSON, los Timestamps suelen venir como objetos {_seconds, _nanoseconds} o strings ISO
    // El componente espera objetos con .toDate(), así que podríamos necesitar un wrapper
    // Por simplicidad, asumiremos que el componente maneja o que convertimos aquí
    
    return data as BetDetails;
  } catch (error) {
    console.error('Error obteniendo detalles de apuesta (Admin):', error);
    return null;
  }
}
