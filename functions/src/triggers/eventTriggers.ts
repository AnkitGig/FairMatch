import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import { OddsApiService } from '../services/oddsApi';
import { voidEventInternal } from '../bets/voidEvent';
import { settleEventInternal } from '../bets/settlement';

// Lazy instantiation inside the function to avoid top-level side effects
// const oddsService = new OddsApiService();

/**
 * TRIGGER V2 (ARQUITECTURA BLINDADA):
 * Este trigger es el ÚNICO responsable de iniciar la liquidación financiera.
 * Escucha cambios en el documento del evento. Si el estado cambia a 'FINISHED',
 * dispara la liquidación.
 * 
 * Ventajas:
 * 1. Desacoplamiento: El Cron solo detecta, el Trigger liquida.
 * 2. Fiabilidad: Firestore garantiza la ejecución del trigger "at least once".
 * 3. Atomicidad: Si el Cron muere después de escribir FINISHED, el Trigger revive el proceso.
 */
export const onEventStatusUpdate = functions
  .runWith({
    failurePolicy: true, // Reintenta automáticamente si falla (backoff exponencial)
    memory: '1GB',       // Memoria extra para liquidaciones masivas
    timeoutSeconds: 540  // 9 minutos (máximo para 1st gen)
  })
  .firestore
  .document('events/{eventId}')
  .onUpdate(async (change, context) => {
    const before = change.before.data();
    const after = change.after.data();
    const eventId = context.params.eventId;

    // STRICT GATEKEEPER: Solo actuar si el estado cambia EXACTAMENTE a 'FINISHED'
    // y antes NO estaba 'FINISHED' (para evitar bucles o re-entradas innecesarias).
    if (before.status !== 'FINISHED' && after.status === 'FINISHED') {
      console.log(`🔔 [TRIGGER V2] Evento ${eventId} marcado como FINISHED. Iniciando protocolo de liquidación...`);

      // Validar que tengamos un resultado para liquidar
      const result = after.result;
      if (!result || !result.winner) {
        console.error(`❌ [TRIGGER V2] Error CRÍTICO: Evento ${eventId} es FINISHED pero no tiene 'result.winner'. No se puede liquidar.`);
        return;
      }

      try {
        console.log(`💰 [TRIGGER V2] Ejecutando settleEventInternal para ${eventId} (Winner: ${result.winner})...`);
        // Llamamos a la liquidación interna.
        // bypassAiCheck: true porque confiamos en que updateLiveScores ya validó con OddsAPI.
        await settleEventInternal(eventId, result.winner, true, { bypassAiCheck: true });
        console.log(`✅ [TRIGGER V2] Liquidación completada exitosamente para ${eventId}.`);
      } catch (error) {
        console.error(`❌ [TRIGGER V2] Falló la liquidación para ${eventId}:`, error);
        // CRITICAL FIX: Re-lanzar el error para activar el failurePolicy (reintentos automáticos).
        // Sin esto, la función termina "exitosamente" y no se reintenta.
        throw error;
      }
    }
  });

/**
 * Trigger que se ejecuta cada vez que se crea un documento en la colección 'events'.
 * Asegura que el campo 'marketClosed' esté inicializado correctamente.
 * También intenta enriquecer el evento con datos de Odds API si faltan.
 */
export const onEventCreate = functions.firestore
  .document('events/{eventId}')
  .onCreate(async (snap, context) => {
    const oddsService = new OddsApiService();
    const newData = snap.data();
    const eventId = context.params.eventId;
    const updates: any = {};

    // 1. Fix marketClosed
    if (newData.marketClosed === undefined) {
      console.log(`🛠️ [AutoFix] Inicializando marketClosed=false para nuevo evento: ${eventId}`);
      updates.marketClosed = false;
    }

    // 2. Fix Odds API ID (Auto-Enrichment)
    if (!newData.oddsApiId && newData.league && newData.homeTeam && newData.awayTeam && newData.startTime) {
      console.log(`🔍 [AutoEnrich] Buscando en Odds API para: ${eventId}`);
      try {
        const startTime = newData.startTime.toDate();
        const match = await oddsService.findEventV2(
          newData.league,
          newData.homeTeam,
          newData.awayTeam,
          startTime
        );

        if (match) {
          console.log(`✅ [AutoEnrich] Match encontrado: ${match.id}`);
          updates.oddsApiId = match.id;
          updates.oddsApiSportKey = match.sport_key;
          updates.oddsApiExternalId = match.id;
        } else {
          console.log(`⚠️ [AutoEnrich] No se encontró match para: ${eventId}`);
        }
      } catch (error) {
        console.error(`❌ [AutoEnrich] Error:`, error);
      }
    }

    if (Object.keys(updates).length > 0) {
      updates.autoFixedAt = admin.firestore.FieldValue.serverTimestamp();
      return snap.ref.update(updates);
    }

    return null;
  });

/**
 * Trigger que se ejecuta cuando se actualiza un evento.
 * Detecta cambios de estado a 'CANCELLED' para disparar el reembolso automático.
 */
export const onEventUpdate = functions.firestore
  .document('events/{eventId}')
  .onUpdate(async (change, context) => {
    const newData = change.after.data();
    const oldData = change.before.data();
    const eventId = context.params.eventId;

    // Detectar cambio a CANCELLED
    if (newData.status === 'CANCELLED' && oldData.status !== 'CANCELLED') {
      console.log(`🔔 [Trigger] Evento ${eventId} marcado como CANCELLED. Iniciando reembolso...`);
      
      // Verificar si ya se inició el voiding para evitar bucles
      if (newData.voidStartedAt) {
          console.log(`ℹ️ [Trigger] El evento ${eventId} ya tiene proceso de void iniciado.`);
          return null;
      }

      try {
        await voidEventInternal(eventId, 'system_trigger');
        console.log(`✅ [Trigger] Reembolso completado para ${eventId}`);
      } catch (error) {
        console.error(`❌ [Trigger] Error ejecutando voidEventInternal para ${eventId}:`, error);
      }
    }

    return null;
  });

