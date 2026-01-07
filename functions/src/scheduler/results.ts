import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import { OddsApiService } from '../services/oddsApi';
import { settleEventInternal } from '../bets/settlement';
import { UltimateResultVerifier } from '../services/ultimateResultVerifier';

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// Helper to determine max duration for zombie check
const getMaxDurationForSport = (sportKey: string): number => {
  if (sportKey.includes('soccer')) return 3.5; // 90 mins + HT + stoppage + potential delays
  if (sportKey.includes('basketball')) return 4; // NBA/NCAA usually < 3h
  if (sportKey.includes('americanfootball')) return 6; // NFL/NCAA can be long
  if (sportKey.includes('baseball')) return 5;
  if (sportKey.includes('icehockey')) return 3.5;
  if (sportKey.includes('tennis')) return 8; // Tennis can be very long
  if (sportKey.includes('cricket')) return 10; // T20/ODI. Test matches are days, but we might not support them fully auto yet.
  return 6; // Default (Updated to 6h)
};

export const runResultCheck = async (options: { force?: boolean } = {}) => {
  const oddsService = new OddsApiService();
  const verifier = new UltimateResultVerifier(); // ✅ Instanciar el Verificador Supremo
  const logs: string[] = [];
  const log = (msg: string) => { console.log(msg); logs.push(msg); };

  log(`💰 Iniciando Liquidación "Centrada en el Dinero" (Odds API)... ${options.force ? '[MODO FORZADO]' : ''}`);
  
  try {
    // 1. BUSCAR DÓNDE ESTÁ EL DINERO
    const betsSnapshot = await db.collection('bets')
      .where('status', '==', 'matched') 
      .get();

    if (betsSnapshot.empty) {
      log('💤 No hay apuestas activas (matched) en el sistema. Ahorrando recursos.');
      return logs;
    }

    // 2. EXTRAER LOS EVENTOS ÚNICOS
    const uniqueEventIds = new Set<string>();
    betsSnapshot.docs.forEach(doc => {
      const bet = doc.data();
      if (bet.eventId) {
        uniqueEventIds.add(bet.eventId);
      }
    });

    const totalActiveEvents = uniqueEventIds.size;
    log(`📊 Se encontraron ${betsSnapshot.size} apuestas activas en ${totalActiveEvents} eventos únicos.`);

    // 3. PROCESAR SOLO ESOS EVENTOS
    const eventIdsToCheck = Array.from(uniqueEventIds);

    for (const eventId of eventIdsToCheck) {
      const eventDoc = await db.collection('events').doc(eventId).get();
      
      if (!eventDoc.exists) {
        log(`⚠️ Apuesta apunta a evento inexistente: ${eventId}`);
        continue;
      }

      const event = eventDoc.data();

      // FIX: Permitir procesar eventos COMPLETED si tienen apuestas activas (caso de fallo de liquidación)
      if (event?.status === 'SETTLED') {
         continue; 
      }

      const startTime = event?.startTime instanceof admin.firestore.Timestamp 
        ? event.startTime.toDate() 
        : new Date(event?.startTime);
        
      const hoursSinceStart = (Date.now() - startTime.getTime()) / 1000 / 60 / 60;
      
      // Si es forzado, ignoramos la regla de las 2 horas
      if (!options.force && hoursSinceStart < 2) {
        // log(`⏳ Evento ${event?.homeTeam} vs ${event?.awayTeam} inició hace ${hoursSinceStart.toFixed(1)}h. Esperando 2h.`);
        continue;
      }

      log(`🎯 Verificando Evento con Apuestas: ${event?.homeTeam} vs ${event?.awayTeam} (ID: ${eventId})`);

      // --- LÓGICA DE API Y SELF-HEALING ---
      let oddsApiId = event?.oddsApiId;
      let oddsApiSportKey = event?.oddsApiSportKey;

      if (!oddsApiId || !oddsApiSportKey) {
        log(`🚑 Buscando ID técnico para evento con dinero...`);
        const foundEvent = await oddsService.findEventV2(
          event?.league, 
          event?.homeTeam, 
          event?.awayTeam, 
          startTime,
          event?.sport 
        );

        if (foundEvent) {
          await eventDoc.ref.update({
            oddsApiId: foundEvent.id,
            oddsApiSportKey: foundEvent.sport_key,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
          oddsApiId = foundEvent.id;
          oddsApiSportKey = foundEvent.sport_key;
          log(`✅ Self-healing exitoso: ID ${oddsApiId}`);
        } else {
          log(`❌ No se encontró ID en API. Requiere revisión manual (Hay dinero en riesgo).`);
          continue;
        }
      }

      // Buscar Resultado en la API
      let result = await oddsService.getEventScore(oddsApiSportKey, oddsApiId);

      // 🔄 SELF-HEALING V2: Si tenemos ID pero no devuelve resultado, intentar re-descubrir el evento
      // Esto maneja casos donde el ID cambió o expiró en la API pero el evento sigue ahí con otro ID
      if (!result) {
        log(`⚠️ ID ${oddsApiId} no devolvió datos. Intentando re-descubrir evento...`);
        const rediscoveredEvent = await oddsService.findEventV2(
          event?.league, 
          event?.homeTeam, 
          event?.awayTeam, 
          startTime,
          event?.sport 
        );

        if (rediscoveredEvent && rediscoveredEvent.id !== oddsApiId) {
          log(`🔄 Evento re-descubierto con nuevo ID: ${rediscoveredEvent.id}. Actualizando y reintentando...`);
          await eventDoc.ref.update({
            oddsApiId: rediscoveredEvent.id,
            oddsApiSportKey: rediscoveredEvent.sport_key,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
          oddsApiId = rediscoveredEvent.id;
          oddsApiSportKey = rediscoveredEvent.sport_key;
          
          // Reintentar fetch con nuevo ID
          result = await oddsService.getEventScore(oddsApiSportKey, oddsApiId);
        } else {
          log(`❌ Re-descubrimiento fallido. El evento parece haber desaparecido de la API.`);
        }
      }

      let isCompleted = result?.completed;
      const maxDuration = getMaxDurationForSport(oddsApiSportKey);

      // ZOMBIE CHECK (Solo si tenemos scores pero no está marcado como completed)
      if (!isCompleted && result?.scores && result.scores.length > 0) {
          if (hoursSinceStart > maxDuration) {
              log(`🧟 Evento "Zombie" detectado. Asumiendo finalizado.`);
              isCompleted = true;
          }
      } 
      
      // ZOMBIE SIN DATOS (CASO MALAYSIA) - Ya no hacemos continue, dejamos que el Shadow Agent investigue
      if (!isCompleted && (!result || !result.scores || result.scores.length === 0)) {
          if (hoursSinceStart > maxDuration + 2) {
             log(`🧟💀 Evento "Zombie Muerto" (Sin datos API tras ${hoursSinceStart.toFixed(1)}h). Activando Shadow Agent...`);
          }
      }

      // ✅ NUEVA LÓGICA DE VERIFICACIÓN SUPREMA
      // Determinamos si debemos ejecutar la verificación (API tiene resultado O el evento debería haber terminado)
      const shouldBeFinished = hoursSinceStart > maxDuration;
      const hasApiResult = result && (isCompleted || (result.scores && result.scores.length > 0));

      if (hasApiResult || shouldBeFinished) {
         
         // Llamamos al verificador (que chequeará el Feature Flag internamente)
         // Si result es null pero shouldBeFinished es true, el verificador usará "Modo Investigación" (Shadow Agent)
         const verification = await verifier.verifyEventResult(event, result);

         log(`🔍 Resultado Verificación: ${verification.verified ? 'APROBADO' : 'RECHAZADO'} (${verification.method})`);

         if (verification.verified && verification.finalResult !== 'uncertain') {
            // 🔒 STRICT MODE: Solo Odds API y TheRundown (Fallback) pueden autoliquidar. La IA es solo informativa.
            const isTrustedSource = verification.method === 'odds_api' || 
                                    verification.method === 'legacy_api_only' || 
                                    verification.method === 'therundown_api';

            if (isTrustedSource) {
                const winner = verification.finalResult as 'home' | 'away' | 'draw';
                log(`🏆 ¡RESULTADO CONFIRMADO POR ${verification.method.toUpperCase()}! Ganador: ${winner}. Liquidando...`);
                
                // 1. Guardar metadata de verificación PRIMERO
                await eventDoc.ref.update({
                  verificationData: verification.details
                });

                // 2. LIQUIDAR (PAGAR)
                // Bypass AI Check es true porque confiamos en Odds API
                const settlementResult = await settleEventInternal(eventId, winner, true, { bypassAiCheck: true });

                log(`✅ Liquidación completada. Fills pagados: ${settlementResult.settledFills}`);
            } else {
                log(`🤖 IA sugirió resultado (${verification.finalResult}) pero NO se autoliquida (Solo Odds API tiene permiso). Informe guardado para Admin.`);
            }
         } else {
            log(`⚠️ Resultado no verificado o confianza insuficiente. Esperando más datos.`);
            // Opcional: Crear alerta de revisión manual si hay discrepancia grave
            if (verification.method === 'manual_review') {
               await db.collection('adminAlerts').add({
                 type: 'settlement_review',
                 eventId,
                 verification,
                 createdAt: admin.firestore.FieldValue.serverTimestamp()
               });
            }
         }
      } else {
        log(`⏳ Evento sigue en juego o API no tiene resultado final aún.`);
      }
    }

    return logs;

  } catch (error: any) {
    console.error('❌ Error en Liquidación Centrada en Dinero:', error);
    logs.push(`Error crítico: ${error.message}`);
    return logs;
  }
};

// El trigger se mantiene igual, cada 15 minutos
export const checkEventResults = functions.pubsub.schedule('every 15 minutes').onRun(async (context) => {
  await runResultCheck();
  return null;
});

export const forceCheckNow = functions.https.onRequest(async (req, res) => {
  const logs = await runResultCheck();
  res.json({ logs });
});
