// Servicio para obtener información de eventos con caché
import { db } from './firebase';
import { doc, getDoc, collection, query, where, getDocs, Timestamp, orderBy, limit } from 'firebase/firestore';
import { SportEvent } from './mock-data';

export interface EventInfo {
  id: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  category?: string;
  sport?: string;
  startTime: Date;
  status?: 'upcoming' | 'live' | 'finished';
  liveScore?: { home: string; away: string };
}

// Caché en memoria para eventos
const eventsCache = new Map<string, EventInfo>();
const CACHE_DURATION = 5 * 60 * 1000; // 5 minutos
const cacheTimestamps = new Map<string, number>();

/**
 * Obtener información de un evento por ID
 * Busca primero en la colección 'events' de Firestore
 */
export async function getEventInfo(eventId: string): Promise<EventInfo | null> {
  try {
    // Verificar caché
    const cached = eventsCache.get(eventId);
    const cacheTime = cacheTimestamps.get(eventId);

    if (cached && cacheTime && Date.now() - cacheTime < CACHE_DURATION) {
      console.log(`✅ Evento ${eventId} encontrado en caché`);
      return cached;
    }

    console.log(`🔍 Buscando información del evento: ${eventId}`);

    // Buscar directamente en la colección 'events'
    const eventRef = doc(db, 'events', eventId);
    const eventDoc = await getDoc(eventRef);

    if (eventDoc.exists()) {
      const data = eventDoc.data();
      console.log(`✅ Evento encontrado en colección 'events':`, data);

      const eventInfo: EventInfo = {
        id: eventDoc.id,
        homeTeam: data.homeTeam || 'Equipo Local',
        awayTeam: data.awayTeam || 'Equipo Visitante',
        league: data.league || data.leagueTitle || 'Liga',
        category: data.category || data.sport,        sport: data.sport || data.category,        startTime: typeof data.startTime === 'number'
          ? new Date(data.startTime * 1000)
          : (data.startTime as Timestamp)?.toDate?.() || new Date(),
        status: data.status,
        liveScore: data.liveScore,
      };

      // Guardar en caché
      eventsCache.set(eventId, eventInfo);
      cacheTimestamps.set(eventId, Date.now());

      return eventInfo;
    }

    console.log(`❌ Evento ${eventId} no encontrado en Firestore`);
    return null;
  } catch (error) {
    console.error('❌ Error obteniendo evento:', error);
    return null;
  }
}

export async function getAllActiveEvents(): Promise<SportEvent[]> {
  try {
    const now = Timestamp.now();
    const eventsRef = collection(db, 'events');
    // Traemos todos los eventos 'upcoming' futuros
    // Nota: Si son muchos, convendría paginar o limitar, pero por ahora traemos todo
    // para reemplazar el mock.
    const q = query(
      eventsRef,
      where('status', '==', 'upcoming'),
      where('startTime', '>', now),
      orderBy('startTime', 'asc'),
      limit(2000) // Aumentado a 2000 para asegurar que se vean todos los eventos
    );

    const snapshot = await getDocs(q);
    const events: SportEvent[] = [];

    snapshot.forEach(doc => {
      const data = doc.data();
      // Mapeo manual para asegurar compatibilidad con la interfaz SportEvent
      events.push({
        id: doc.id,
        sport: data.sport || 'unknown',
        league: data.league || 'Unknown League',
        oddsApiSportKey: data.sportKey,
        homeTeam: data.homeTeam,
        awayTeam: data.awayTeam,
        kickoffAt: data.startTime instanceof Timestamp ? data.startTime.toMillis() : new Date(data.startTime).getTime(),
        cutoffAt: (data.startTime instanceof Timestamp ? data.startTime.toMillis() : new Date(data.startTime).getTime()) - 120000,
        status: data.status,
        baseOdds: {
          home: data.initialOdds?.home || 0,
          draw: data.initialOdds?.draw,
          away: data.initialOdds?.away || 0
        }
      });
    });

    console.log(`[getAllActiveEvents] Recuperados ${events.length} eventos reales de Firestore`);
    return events;
  } catch (error) {
    console.error('Error fetching active events:', error);
    return [];
  }
}

/**
 * Obtener información de múltiples eventos (batch)
 */
export async function getEventsInfo(eventIds: string[]): Promise<Map<string, EventInfo>> {
  const results = new Map<string, EventInfo>();

  // Filtrar IDs únicos
  const uniqueIds = [...new Set(eventIds)];

  console.log(`🔍 Buscando información de ${uniqueIds.length} eventos...`);

  // Obtener eventos en paralelo
  const promises = uniqueIds.map(id => getEventInfo(id));
  const events = await Promise.all(promises);

  events.forEach((event, index) => {
    if (event) {
      results.set(uniqueIds[index], event);
      console.log(`✅ Evento ${uniqueIds[index]} cargado:`, event.homeTeam, 'vs', event.awayTeam);
    } else {
      console.log(`❌ Evento ${uniqueIds[index]} no encontrado`);
    }
  });

  console.log(`✅ Total de eventos cargados: ${results.size} de ${uniqueIds.length}`);

  return results;
}

/**
 * Verificar si un evento está cerrado para apuestas (2 minutos antes)
 */
export function isMarketClosed(startTime: Date): boolean {
  const now = Date.now();
  const eventStart = startTime.getTime();
  const twoMinutesBeforeStart = eventStart - (2 * 60 * 1000); // 2 minutos antes

  return now >= twoMinutesBeforeStart;
}

/**
 * Obtener tiempo restante hasta el cierre del mercado
 */
export function getTimeUntilMarketClose(startTime: Date): number {
  const now = Date.now();
  const eventStart = startTime.getTime();
  const twoMinutesBeforeStart = eventStart - (2 * 60 * 1000);

  return Math.max(0, twoMinutesBeforeStart - now);
}

/**
 * Formatear tiempo restante en formato legible
 */
export function formatTimeRemaining(milliseconds: number): string {
  if (milliseconds <= 0) return 'Mercado Cerrado';

  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

/**
 * Limpiar caché de eventos
 */
export function clearEventsCache(): void {
  eventsCache.clear();
  cacheTimestamps.clear();
}

/**
 * SCALABILITY V1: Fetch events from static CDN JSON.
 * Falls back to Firestore if CDN is unavailable or empty.
 */
export async function getAllActiveEventsFromCDN(): Promise<SportEvent[]> {
  try {
    const bucket = import.meta.env.VITE_FIREBASE_STORAGE_BUCKET;
    if (!bucket) {
      console.warn('[CDN] No bucket config found, falling back to Firestore');
      return getAllActiveEvents();
    }

    const url = `https://storage.googleapis.com/${bucket}/public/active_events.json?t=${Date.now()}`; // Bust browser cache
    // console.log(`[CDN] Fetching events from: ${url}`);

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`CDN fetch failed: ${response.statusText}`);
    }

    const data = await response.json();
    if (!data || !data.events || !Array.isArray(data.events)) {
      throw new Error('Invalid JSON structure from CDN');
    }

    console.log(`[CDN] ✅ Successfully loaded ${data.events.length} events from CDN (Generated: ${new Date(data.updatedAt).toISOString()})`);

    // Return raw events but ensure they match SportEvent interface if needed
    // The JSON generator already maps them to SportEvent-like structure
    return data.events as SportEvent[];

  } catch (error) {
    console.warn(`[CDN] ⚠️ Error fetching from CDN, using Firestore Fallback:`, error);
    return getAllActiveEvents();
  }
}