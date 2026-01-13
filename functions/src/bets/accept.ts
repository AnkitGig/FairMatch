/**
 * ============================================================
 * ACCEPT BET V2 - CLOUD FUNCTION
 * ============================================================
 * 
 * Permite a un usuario aceptar una apuesta BACK existente.
 * El usuario que acepta toma el lado LAY implícitamente.
 * 
 * FLUJO:
 * 1. Usuario B ve apuesta de Usuario A en minimercado
 * 2. Usuario B acepta (toma el lado opuesto)
 * 3. Se bloquean fondos del Usuario B (liability)
 * 4. Se crea Fill (registro del match)
 * 5. Se actualiza estado de la apuesta original a "matched"
 * 
 * CÁLCULO DE LIABILITY:
 * liability = stakeAmount * (odds - 1)
 * 
 * EJEMPLO:
 * Usuario A: BACK Boca 100 USDT a 2.5x
 * Usuario B acepta: debe bloquear 150 USDT (100 * (2.5 - 1))
 */

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { z } from 'zod';
import * as admin from 'firebase-admin';
import { T2_SECONDS } from './helpers';
import { MIN_BET_AMOUNT_MICRO } from '../constants/financial-limits';

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = getFirestore();

// ============================================================
// SCHEMA DE VALIDACIÓN
// ============================================================

const acceptBetSchema = z.object({
  requestId: z.string().uuid(), // ✅ OBLIGATORIO
  betId: z.string().min(1, 'betId requerido'),
  mode: z.enum(['virtual', 'real']).default('virtual'),
  amount: z.number().positive().optional(),
});

// ============================================================
// CONSTANTES
// ============================================================

const COMMISSION_RATE = 0.09; // 9% commission on net winnings

// Helper function to settle bets and distribute winnings
// Define interface for Fill document data
interface FillData {
  status: string;
  stakeMicro: number;
  commissionRate: number;
  liabilityMicro: number;
  betBackId: string;
  betLayId: string;
  sideBackUserId: string;
  sideLayUserId: string;
  mode: 'real' | 'virtual';
  [key: string]: any; // For other properties we might not know about
}

async function settleBet(fillId: string, winningSide: 'back' | 'lay') {
  const db = getFirestore();
  const fillDoc = await db.collection('fills').doc(fillId).get();
  
  if (!fillDoc.exists) {
    throw new Error('Fill not found');
  }
  
  const fill = fillDoc.data() as FillData;
  
  // Don't process already settled fills
  if (fill.status === 'settled') {
    return { success: true, alreadySettled: true };
  }

  const commission = Math.round(fill.stakeMicro * fill.commissionRate);

  const batch = db.batch();
  const now = FieldValue.serverTimestamp();
  
  // Update fill status
  batch.update(fillDoc.ref, {
    status: 'settled',
    settledAt: now,
    winningSide,
    commissionTaken: winningSide === 'back' ? commission : 0, // Only take commission from backer winnings
    updatedAt: now
  });

  // Update back bet status
  const backBetRef = db.collection('bets').doc(fill.betBackId);
  batch.update(backBetRef, {
    status: 'settled',
    result: winningSide === 'back' ? 'won' : 'lost',
    settledAt: now,
    updatedAt: now,
    // Add any other required fields that might be missing
    ...(fill.mode && { mode: fill.mode })
  } as { [key: string]: any });

  // Update lay bet status
  const layBetRef = db.collection('bets').doc(fill.betLayId);
  batch.update(layBetRef, {
    status: 'settled',
    result: winningSide === 'lay' ? 'won' : 'lost',
    settledAt: now,
    updatedAt: now,
    // Add any other required fields that might be missing
    ...(fill.mode && { mode: fill.mode })
  } as { [key: string]: any });

  // Calculate amounts to credit
  let backerCredit = 0;
  let layerCredit = 0;

  if (winningSide === 'back') {
    // Backer wins: gets winnings (stake + profit - commission)
    backerCredit = fill.stakeMicro + fill.liabilityMicro - commission;
    // Layer loses: gets nothing
    layerCredit = 0;
  } else {
    // Layer wins: gets back their liability
    layerCredit = fill.liabilityMicro;
    // Backer loses: gets nothing (already deducted when bet was placed)
    backerCredit = 0;
  }

  // Update user balances
  const backerRef = db.collection('users').doc(fill.sideBackUserId);
  const layerRef = db.collection('users').doc(fill.sideLayUserId);
  const balanceField: 'balanceMicro' | 'virtualBalanceMicro' =
    fill.mode === 'real' ? 'balanceMicro' : 'virtualBalanceMicro';
  
  if (backerCredit > 0) {
    batch.update(backerRef, {
      [balanceField]: FieldValue.increment(backerCredit),
      updatedAt: now
    });
  }

  if (layerCredit > 0) {
    batch.update(layerRef, {
      [balanceField]: FieldValue.increment(layerCredit),
      updatedAt: now
    });
  }

  // Update commission stats if commission was taken
  if (commission > 0 && winningSide === 'back') {
    const statsRef = db.collection('admin').doc('stats');
    const updateData: { [key: string]: any } = {
      updatedAt: now,
      totalCommission: FieldValue.increment(commission)
    };
    
    // Use type assertion to allow dynamic key
    updateData[`${fill.mode}Commission` as const] = FieldValue.increment(commission);
    
    batch.set(statsRef, updateData, { merge: true });
  }

  await batch.commit();
  return { success: true };
}

// ============================================================
// FUNCIÓN PRINCIPAL
// ============================================================

// Endpoint to settle a fill (determine winner and distribute winnings)
export const settleFill = onCall(
  {
    region: 'us-central1',
    enforceAppCheck: false
  },
  async (request) => {
    const { fillId, winningSide } = request.data;
    const userId = request.auth?.uid;
    
    if (!userId) {
      throw new HttpsError('unauthenticated', 'User not authenticated');
    }

    // Add admin check if needed
    // const userDoc = await getFirestore().collection('users').doc(userId).get();
    // if (!userDoc.data()?.isAdmin) {
    //   throw new HttpsError('permission-denied', 'Admin access required');
    // }

    if (!fillId || (winningSide !== 'back' && winningSide !== 'lay')) {
      throw new HttpsError('invalid-argument', 'Invalid fillId or winningSide');
    }

    try {
      const result = await settleBet(fillId, winningSide);
      return { 
        success: true, 
        message: result.alreadySettled ? 'Fill was already settled' : 'Bet settled successfully' 
      };
    } catch (error: any) {
      console.error('Settlement error:', error);
      throw new HttpsError('internal', error.message || 'Failed to settle bet');
    }
  }
);

// Endpoint to accept a bet
export const acceptBetV2 = onCall(
  {
    region: 'us-central1',
    enforceAppCheck: false,
    memory: '256MiB',
    maxInstances: 20, // 🚀 SCALED UP
    concurrency: 80
  },
  async (request) => {
    try {
      // ==================== AUTENTICACIÓN ====================
      let userId = request.auth?.uid;
      
      // BYPASS FOR LOAD TESTING
      if (!userId && (request.data as any).loadTestSecret === 'fairmatch-load-test-2025') {
          userId = (request.data as any).loadTestUid || 'load_tester';
          logger.warn('⚠️ LOAD TEST BYPASS ACTIVATED', { userId });
      }

      if (!userId) {
        throw new HttpsError('unauthenticated', 'Usuario no autenticado');
      }

      const rawData = request.data;

      logger.info('🎯 acceptBetV2 iniciado', {
        userId,
        rawData,
      });

      // ==================== VALIDACIÓN ====================
      const validatedData = acceptBetSchema.parse(rawData);
      const { betId, mode, amount } = validatedData;

      // ==================== TRANSACCIÓN MONOLÍTICA ====================
      const result = await db.runTransaction(async (transaction) => {
        // 1. LEER APUESTA (DENTRO DE TRANSACCIÓN)
        const betRef = db.collection('bets').doc(betId);
        const betSnap = await transaction.get(betRef);

        if (!betSnap.exists) {
          throw new HttpsError('not-found', 'Apuesta no encontrada');
        }

        const betData = betSnap.data()!;

        // 2. VALIDACIONES DE ESTADO (DENTRO DE TRANSACCIÓN)
        if (betData.status !== 'open') {
          throw new HttpsError(
            'failed-precondition',
            `Apuesta no disponible (estado: ${betData.status})`
          );
        }

        if (betData.userId === userId) {
          throw new HttpsError(
            'failed-precondition',
            'No puedes aceptar tu propia apuesta'
          );
        }

        if (betData.mode.toLowerCase() !== mode.toLowerCase()) {
          throw new HttpsError(
            'failed-precondition',
            `Modo incorrecto. La apuesta es ${betData.mode}, pero solicitaste ${mode}`
          );
        }

        // 3. LEER EVENTO (DENTRO DE TRANSACCIÓN)
        const eventRef = db.collection('events').doc(betData.eventId);
        const eventSnap = await transaction.get(eventRef);

        if (!eventSnap.exists) {
          throw new HttpsError('not-found', 'Evento no encontrado');
        }

        const eventData = eventSnap.data()!;
        const now = Timestamp.now();
        const startTime = eventData.startTime;

        if (startTime) {
          const timeToKickoffSeconds = (startTime.toMillis() - now.toMillis()) / 1000;
          if (timeToKickoffSeconds < T2_SECONDS) {
            throw new HttpsError(
              'failed-precondition',
              'El mercado está cerrado (Regla T-2: 2 minutos antes del inicio)'
            );
          }
        }

        // 4. CÁLCULO DE MONTOS (PARTIAL FILL LOGIC)
        const availableStakeMicro = betData.stakeMicro || 0;
        const requestedStakeMicro = amount ? Math.round(amount * 1_000_000) : availableStakeMicro;
        
        // Nunca tomar más de lo disponible
        const matchStakeMicro = Math.min(requestedStakeMicro, availableStakeMicro);
        
        // 🛡️ GUARD CLAUSE: Anti-Dusting
        if (matchStakeMicro < MIN_BET_AMOUNT_MICRO) {
           throw new HttpsError('invalid-argument', 'El monto a igualar es menor al mínimo permitido (0.50 USDT)');
        }
        
        if (matchStakeMicro <= 0) {
           throw new HttpsError('failed-precondition', 'Monto a igualar inválido o cero');
        }

        const odds = betData.odds || 1;
        const liabilityMicro = Math.round(matchStakeMicro * (odds - 1));
        const liabilityRequired = liabilityMicro / 1_000_000;

        // 5. LEER USUARIO (DENTRO DE TRANSACCIÓN)
        const userRef = db.collection('users').doc(userId);
        const userSnap = await transaction.get(userRef);

        if (!userSnap.exists) {
          throw new HttpsError('not-found', 'Usuario no encontrado');
        }

        const userData = userSnap.data()!;
        const balanceField = mode === 'real' ? 'balanceMicro' : 'virtualBalanceMicro';
        const currentBalance = userData[balanceField] || 0;

        if (currentBalance < liabilityMicro) {
          throw new HttpsError(
            'failed-precondition',
            `Balance insuficiente. Tienes: ${(currentBalance / 1_000_000).toFixed(2)}, necesitas: ${liabilityRequired.toFixed(2)}`
          );
        }

        // 6. EJECUTAR ESCRITURAS
        const fillId = db.collection('fills').doc().id;

        // 6.1 Bloquear fondos
        transaction.update(userRef, {
          [balanceField]: FieldValue.increment(-liabilityMicro),
        });

        // 6.2 Actualizar Apuesta Original y Gestionar Split
        const remainingStakeMicro = availableStakeMicro - matchStakeMicro;
        let finalMakerBetId = betId; // Por defecto, usamos la original

        if (remainingStakeMicro > 0) {
            // === PARTIAL MATCH: BET SPLITTING ===
            // 1. Reducir la apuesta original (se mantiene OPEN)
            transaction.update(betRef, {
                stakeMicro: remainingStakeMicro,
                stake: remainingStakeMicro / 1000000, // Update float
                remainingMicro: remainingStakeMicro, // Update remaining
                remainingStakeMicro: remainingStakeMicro, // Update remaining
                remainingStake: remainingStakeMicro / 1000000, // Update remaining float
                updatedAt: FieldValue.serverTimestamp()
            });

            // 2. Crear nueva apuesta MATCHED por la parte igualada
            const childBetRef = db.collection('bets').doc();
            finalMakerBetId = childBetRef.id; // El fill apuntará a esta nueva apuesta

            const childBetData = {
                ...betData, // Copiar datos originales
                stakeMicro: matchStakeMicro, // Solo el monto igualado
                status: 'matched',
                matchedWith: userId,
                matchedAt: FieldValue.serverTimestamp(),
                fillId: fillId,
                parentId: betId, // Trazabilidad
                createdAt: betData.createdAt, // Mantener fecha original de creación
                updatedAt: FieldValue.serverTimestamp(),
                isSplit: true
            };
            
            // Limpiar ID si venía en el spread (aunque data() no trae el ID del doc)
            // Asegurar que no se copien campos de estado incorrectos si los hubiera
            delete (childBetData as any).id; 

            transaction.set(childBetRef, childBetData);

        } else {
            // === FULL MATCH ===
            // Se cierra la apuesta original
            transaction.update(betRef, {
                status: 'matched',
                matchedWith: userId,
                matchedAt: FieldValue.serverTimestamp(),
                fillId: fillId,
                stakeMicro: matchStakeMicro, // Mantener el stake original (que ahora es igual al match)
                // NOTA: Antes se ponía a 0, pero para historial es mejor dejar el valor real matched.
                // Si la lógica depende de stakeMicro=0 para algo, revisar. 
                // Pero 'matched' implica que ese stake está en juego.
            });
            
            // Remover del mercado activo
            const marketRef = db.collection('activeMarket').doc(betId);
            transaction.delete(marketRef);
        }

        // 6.3 Crear Fill
        const fillRef = db.collection('fills').doc(fillId);
        const layBetRef = db.collection('bets').doc();

        const fillData = {
          eventId: betData.eventId,
          betBackId: finalMakerBetId, // ✅ Points to child (if split) or original (if full)
          betLayId: layBetRef.id,
          sideBackUserId: betData.userId,
          sideLayUserId: userId,
          selection: betData.selection,
          odds: betData.odds,
          stakeMicro: matchStakeMicro,
          liabilityMicro: liabilityMicro,
          mode: mode,
          status: 'open',
          commissionRate: COMMISSION_RATE,
          commissionTaken: 0, // Will be set on settlement
          isPartial: remainingStakeMicro > 0,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        };

        transaction.set(fillRef, fillData);

        // 6.4 Crear Apuesta Lay (Espejo para el aceptante)
        const layBetData = {
          userId: userId,
          eventId: betData.eventId,
          selection: betData.selection,
          side: 'lay',
          odds: betData.odds,
          stakeMicro: matchStakeMicro,
          liabilityMicro: liabilityMicro,
          mode: mode,
          status: 'matched',
          matchedWith: betData.userId,
          fillId: fillId,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        };

        transaction.set(layBetRef, layBetData);

        // 6.5 Notificación
        const notifRef = db.collection('notifications').doc();
        const eventName = `${eventData.homeTeam} vs ${eventData.awayTeam}`;
        
        transaction.set(notifRef, {
          userId: betData.userId,
          type: 'bet_matched',
          title: 'Apuesta Aceptada',
          message: `Tu apuesta en ${eventName} ha sido aceptada por otro usuario (${(matchStakeMicro/1e6).toFixed(2)} USDT)`,
          betId: betId,
          fillId: fillId,
          eventName: eventName,
          read: false,
          createdAt: FieldValue.serverTimestamp(),
        });

        return {
            fillId,
            matchStakeMicro,
            liabilityMicro,
            remainingStakeMicro
        };
      });

      // ==================== RESPUESTA EXITOSA ====================
      logger.info('🎉 acceptBetV2 completado exitosamente', {
        betId,
        fillId: result.fillId,
        userId,
      });

      return {
        success: true,
        fillId: result.fillId,
        message: 'Apuesta aceptada exitosamente',
        details: {
          stakeAmount: result.matchStakeMicro / 1_000_000,
          liabilityBlocked: result.liabilityMicro / 1_000_000,
          remainingStake: result.remainingStakeMicro / 1_000_000,
          odds: 0, // No lo tenemos fuera de la txn fácilmente, pero no es crítico
        },
      };
    } catch (error: any) {
      logger.error('❌ Error en acceptBetV2', {
        error: error.message,
        stack: error.stack,
      });

      if (error instanceof HttpsError) {
        throw error;
      }

      if (error.name === 'ZodError') {
        throw new HttpsError(
          'invalid-argument',
          `Datos inválidos: ${JSON.stringify(error.errors)}`
        );
      }

      throw new HttpsError('internal', `Error al aceptar apuesta: ${error.message}`);
    }
  }
);
