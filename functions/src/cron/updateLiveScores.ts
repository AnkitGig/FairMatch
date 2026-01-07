import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import { OddsApiService } from '../services/oddsApi';
import { Timestamp } from 'firebase-admin/firestore';
import { cancelOpenBetsForEvent } from '../scheduler/marketCloser';

const db = admin.firestore();
const oddsService = new OddsApiService();

export const updateLiveScores = onSchedule({
  schedule: 'every 6 minutes',
  timeoutSeconds: 540,
  memory: '512MiB',
  region: 'us-central1',
}, async (event) => {
  console.log('⚽ Iniciando actualización de marcadores y autoliquidación (Odds API)...');
  
  const now = Timestamp.now();
  const nowMillis = now.toMillis();
  
  // Ventana de tiempo: 
  // - Buscamos eventos de hasta 24 horas atrás para atrapar los que acaban de vencer o se han retrasado.
  // - FIX: Ampliado de 6h a 24h para evitar el problema del "Evento Invisible".
  const twentyFourHoursAgo = Timestamp.fromMillis(nowMillis - (24 * 60 * 60 * 1000));

  // 1. ESTRATEGIA DUAL DE BÚSQUEDA (100% CERTEZA)
  // A. Buscar TODOS los eventos que ya están marcados como 'live' (sin importar la hora)
  const liveSnapshot = await db.collection('events')
    .where('status', '==', 'live')
    .get();

  // B. Buscar eventos por hora (para atrapar los 'upcoming' que acaban de empezar)
  const timeSnapshot = await db.collection('events')
    .where('startTime', '<', now)
    .where('startTime', '>', twentyFourHoursAgo)
    .where('status', '==', 'upcoming') // Solo upcoming, los live ya los tenemos
    .get();

  // Fusionar resultados (Map para evitar duplicados)
  const allEventsMap = new Map<string, admin.firestore.QueryDocumentSnapshot>();
  
  liveSnapshot.docs.forEach(doc => allEventsMap.set(doc.id, doc));
  timeSnapshot.docs.forEach(doc => allEventsMap.set(doc.id, doc));

  if (allEventsMap.size === 0) {
    console.log('📭 No hay eventos activos (Live o Upcoming iniciados) para actualizar.');
    return;
  }

  console.log(`🔍 Analizando ${allEventsMap.size} eventos candidatos (Live: ${liveSnapshot.size}, Time-based: ${timeSnapshot.size})...`);

  const scoresCache: { [key: string]: any[] } = {};
  const batch = db.batch();
  let updateCount = 0;

  // Agrupar eventos por sportKey para optimizar llamadas y asegurar consistencia
  const eventsBySportKey: { [key: string]: any[] } = {};
  
  for (const doc of allEventsMap.values()) {
    const data = doc.data();
    const eventId = doc.id;
    
    // Si ya está completado/liquidado, ignorar
    if (data.completed === true || data.status === 'completed' || data.status === 'SETTLED' || data.status === 'FINISHED') continue;
    
    // Calcular edad del evento en minutos
    const startTimeMillis = data.startTime.toDate().getTime();
    const minutesRunning = (nowMillis - startTimeMillis) / (1000 * 60);

    // REGLA: Minuto 1441+ -> Timeout -> MANUAL_CHECK
    if (minutesRunning > 1440) {
        if (data.status !== 'MANUAL_CHECK') {
            console.log(`🛑 Evento ${eventId} expiró (>24h). Marcando para revisión manual.`);
            batch.update(doc.ref, { 
                status: 'MANUAL_CHECK', 
                manualCheckReason: 'Timeout: > 24 hours without Odds API result' 
            });
            updateCount++;
        }
        continue; // NO consultamos API para este evento
    }

    const league = data.league || 'Unknown';
    const sport = data.sport || 'Unknown';
    const sportKey = oddsService.getSportKey(league, sport);

    if (sportKey) {
        if (!eventsBySportKey[sportKey]) {
            eventsBySportKey[sportKey] = [];
        }
        eventsBySportKey[sportKey].push({ id: doc.id, ...data });
    } else {
        console.log(`⚠️ No se encontró sportKey para evento ${eventId} (${league} - ${sport})`);
    }
  }

  // Procesar cada sportKey
  for (const [sportKey, events] of Object.entries(eventsBySportKey)) {
    // Obtener scores de la API (con caché)
    let scores = scoresCache[sportKey];
    if (!scores) {
      console.log(`📡 Consultando API para ${sportKey} (${events.length} eventos)...`);
      try {
          scores = await oddsService.getScores(sportKey, 3); // 3 días atrás
          scoresCache[sportKey] = scores;
      } catch (err) {
          console.error(`❌ Error consultando API para ${sportKey}:`, err);
          continue;
      }
    }

    // Matching y actualización
    for (const myEvent of events) {
      let match = null;
      let maxScore = 0;

      // 1. Intentar match por ID (si guardamos el ID de OddsAPI en algún lado)
      if (myEvent.oddsApiId) {
          match = scores.find(s => s.id === myEvent.oddsApiId);
      }

      // 2. Si no, match por nombres (Fuzzy)
      if (!match) {
        for (const apiEvent of scores) {
          const homeScore = oddsService.calculateSimilarity(myEvent.homeTeam, apiEvent.home_team);
          const awayScore = oddsService.calculateSimilarity(myEvent.awayTeam, apiEvent.away_team);
          const totalScore = (homeScore + awayScore) / 2;

          if (totalScore > 0.85 && totalScore > maxScore) { // Umbral alto para seguridad
            maxScore = totalScore;
            match = apiEvent;
          }
        }
      }

      if (match && match.scores && match.scores.length > 0) {
        // Encontrar score del home y away (API perspective)
        const apiHomeScoreObj = match.scores.find((s: any) => s.name === match?.home_team);
        const apiAwayScoreObj = match.scores.find((s: any) => s.name === match?.away_team);

        if (apiHomeScoreObj && apiAwayScoreObj) {
          // 🛡️ TEAM ALIGNMENT CHECK (CRITICAL FIX)
          // Verificar si los equipos están invertidos en nuestra DB respecto a la API.
          // Calculamos similitud para saber quién es quién.
          const simHomeHome = oddsService.calculateSimilarity(myEvent.homeTeam, match.home_team);
          const simHomeAway = oddsService.calculateSimilarity(myEvent.homeTeam, match.away_team);
          
          let finalHomeScore = apiHomeScoreObj.score;
          let finalAwayScore = apiAwayScoreObj.score;

          // Si nuestro Home se parece más al Away de la API, están invertidos.
          if (simHomeAway > simHomeHome) {
              console.log(`🔄 SWAP DETECTED for ${myEvent.id}: DB Home (${myEvent.homeTeam}) matches API Away (${match.away_team}). Swapping scores.`);
              finalHomeScore = apiAwayScoreObj.score;
              finalAwayScore = apiHomeScoreObj.score;
          }

          const newScore = {
            home: finalHomeScore,
            away: finalAwayScore,
            status: match.completed ? 'Finished' : 'In Play',
            lastUpdate: Timestamp.now()
          };

          // A. ACTUALIZAR LIVE SCORE (Siempre)
          const currentScore = myEvent.liveScore;
          const hasChanged = !currentScore || 
                             currentScore.home !== newScore.home || 
                             currentScore.away !== newScore.away;

          // REGLA: Detectar Cancelados/Suspendidos
          const badStatuses = ['Cancelled', 'Postponed', 'Suspended', 'Canceled', 'Abandoned'];
          if (badStatuses.includes(match.status)) {
             console.log(`🛑 Evento ${myEvent.id} está ${match.status}. Marcando MANUAL_CHECK.`);
             batch.update(db.collection('events').doc(myEvent.id), {
                 status: 'MANUAL_CHECK',
                 manualCheckReason: `Odds API status: ${match.status}`,
                 liveScore: newScore // Guardamos el último estado conocido
             });
             updateCount++;
             continue; // Saltamos liquidación automática
          }

          // 🛡️ LOGICA COMBINADA: SAFETY LOCK + LIVE UPDATES
          let updates: any = {};
          let shouldUpdate = false;

          // 1. SAFETY LOCK: Cierre de Mercado de Emergencia
          const isLiveNow = newScore.status === 'In Play' || myEvent.status === 'live';
          if (isLiveNow && !myEvent.marketClosed) {
             console.log(`🔒 SAFETY LOCK: Cerrando mercado para evento EN VIVO ${myEvent.id}`);
             // Ejecutar cancelación inmediata (Await crítico)
             await cancelOpenBetsForEvent(myEvent.id).catch(e => console.error(`❌ Error Safety Lock ${myEvent.id}:`, e));
             
             updates.marketClosed = true;
             updates.closedAt = Timestamp.now();
             shouldUpdate = true;
          }

          // 2. LIVE SCORE UPDATE
          if (hasChanged) {
            updates.liveScore = newScore;
            updates.scoreUpdatedAt = Timestamp.now();

            // Si el evento está 'upcoming' pero la API dice que está en juego, actualizamos el estado principal
            if (myEvent.status === 'upcoming' && newScore.status === 'In Play') {
                updates.status = 'live';
                console.log(`▶️ Evento ${myEvent.id} pasó a EN VIVO.`);
            }
            
            shouldUpdate = true;
            console.log(`✅ Actualizando ${myEvent.homeTeam} vs ${myEvent.awayTeam}: ${newScore.home}-${newScore.away}`);
          }

          if (shouldUpdate) {
            batch.update(db.collection('events').doc(myEvent.id), updates);
            updateCount++;
          }

          // B. AUTOLIQUIDACIÓN (Solo si completed: true)
          if (match.completed) {
              console.log(`🏆 Evento ${myEvent.id} FINALIZADO en API. Iniciando liquidación...`);
              
              // Determinar ganador (Soporte para Penales/OT)
              // Formato esperado: "1" o "1 (4)"
              const parseScore = (val: string | number) => {
                  const s = String(val);
                  const mainMatch = s.match(/^(\d+)/);
                  const main = mainMatch ? parseInt(mainMatch[1]) : 0;
                  const penMatch = s.match(/\((\d+)\)/);
                  const pen = penMatch ? parseInt(penMatch[1]) : 0;
                  return { main, pen };
              };

              const h = parseScore(newScore.home);
              const a = parseScore(newScore.away);
              
              let winner: 'home' | 'away' | 'draw' = 'draw';
              
              // 1. Comparar resultado principal (90 min + OT si está incluido en el número principal)
              if (h.main > a.main) winner = 'home';
              else if (a.main > h.main) winner = 'away';
              else {
                  // 2. Si hay empate, mirar penales (si existen en paréntesis)
                  if (h.pen > a.pen) winner = 'home';
                  else if (a.pen > h.pen) winner = 'away';
                  else winner = 'draw';
              }

              // Para guardar en DB, usamos el score principal numérico para compatibilidad
              const hScore = h.main;
              const aScore = a.main;

              // 1. ACTUALIZAR ESTADO VISUAL PRIMERO (Para que la UI no muestre "En Vivo")
              // IMPORTANTE: scoreUpdatedAt es vital para el filtro de seguridad del stuckEventSettler
              batch.update(db.collection('events').doc(myEvent.id), { 
                  status: 'FINISHED',
                  completed: true,
                  result: { winner, homeScore: hScore, awayScore: aScore },
                  scoreUpdatedAt: Timestamp.now()
              });
              updateCount++;

              // ARQUITECTURA V2 (EVENT-DRIVEN):
              // Ya no llamamos a settleEventInternal aquí directamente.
              // Al guardar status: 'FINISHED', el Trigger 'onEventStatusUpdate' detectará el cambio
              // y ejecutará la liquidación de forma asíncrona y garantizada.
              console.log(`🚀 [V2] Evento ${myEvent.id} marcado como FINISHED. La liquidación será manejada por el Trigger.`);
              
              /* 
              // CÓDIGO LEGACY (V1) - ELIMINADO PARA V2
              try {
                  // LLAMADA CRÍTICA: Bypass AI Check = true
                  await settleEventInternal(myEvent.id, winner, true, { bypassAiCheck: true });
                  console.log(`💰 Liquidación disparada exitosamente para ${myEvent.id}`);
              } catch (err) {
                  console.error(`❌ Error liquidando ${myEvent.id} (El estado ya es FINISHED):`, err);
              }
              */
          }
        }
      }
    }
  }

  if (updateCount > 0) {
    await batch.commit();
    console.log(`💾 Guardados ${updateCount} cambios en Firestore.`);
  } else {
    console.log('👍 Sin cambios pendientes.');
  }
});
