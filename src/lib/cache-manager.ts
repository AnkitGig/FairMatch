// Sistema de caché para eventos de The Odds API
// Reduce llamadas a la API almacenando eventos en localStorage

import { SportEvent } from './mock-data';

export interface CacheEntry {
  data: SportEvent[];
  timestamp: number;
  expiresAt: number;
}

const CACHE_KEY = 'fairmatch_events_cache_v6_fix_chrome';
const CACHE_DURATION = 120 * 60 * 1000; // 2 horas en milisegundos (optimizado para ahorrar llamadas)

/**
 * Guarda eventos en caché con timestamp
 */
export function saveToCache(data: SportEvent[]): void {
  const now = Date.now();
  const entry: CacheEntry = {
    data,
    timestamp: now,
    expiresAt: now + CACHE_DURATION,
  };
  
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(entry));
    console.log(`✅ Eventos guardados en caché (expira en ${CACHE_DURATION / 60000} minutos)`);
  } catch (error) {
    console.error('Error al guardar en caché:', error);
  }
}

/**
 * Obtiene eventos del caché si no han expirado
 */
export function getFromCache(): SportEvent[] | null {
  try {
    const cached = localStorage.getItem(CACHE_KEY);
    if (!cached) {
      console.log('📭 No hay caché disponible');
      return null;
    }

    const entry: CacheEntry = JSON.parse(cached);
    const now = Date.now();

    if (now > entry.expiresAt) {
      console.log('⏰ Caché expirado, se necesita actualización');
      localStorage.removeItem(CACHE_KEY);
      return null;
    }

    const minutesLeft = Math.floor((entry.expiresAt - now) / 60000);
    console.log(`✅ Usando caché (expira en ${minutesLeft} minutos)`);
    return entry.data;
  } catch (error) {
    console.error('Error al leer caché:', error);
    return null;
  }
}

/**
 * Limpia el caché manualmente
 */
export function clearCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
    console.log('🗑️ Caché limpiado');
  } catch (error) {
    console.error('Error al limpiar caché:', error);
  }
}

/**
 * Obtiene información sobre el estado del caché
 */
export function getCacheInfo(): { exists: boolean; minutesLeft: number; timestamp: Date | null } {
  try {
    const cached = localStorage.getItem(CACHE_KEY);
    if (!cached) {
      return { exists: false, minutesLeft: 0, timestamp: null };
    }

    const entry: CacheEntry = JSON.parse(cached);
    const now = Date.now();
    const minutesLeft = Math.max(0, Math.floor((entry.expiresAt - now) / 60000));
    const timestamp = new Date(entry.timestamp);

    return {
      exists: now <= entry.expiresAt,
      minutesLeft,
      timestamp,
    };
  } catch (error) {
    return { exists: false, minutesLeft: 0, timestamp: null };
  }
}