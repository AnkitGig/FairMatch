import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import { settleEventInternal } from '../bets/settlement';

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// Lógica determinista simple para pruebas
function determineEventOutcome(event: any): 'home' | 'away' | 'draw' {
  // Si ya tiene score final guardado
  if (event.finalScore) {
    const { home, away } = event.finalScore;
    if (home > away) return 'home';
    if (away > home) return 'away';
    return 'draw';
  }
  
  // Fallback: Aleatorio ponderado
  const random = Math.random();
  if (random < 0.45) return 'home';
  if (random < 0.80) return 'away';
  return 'draw';
}

export const autoSettlementScheduler = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async (context) => {
    console.log('🔄 Ejecutando verificación automática (MOCK/TEST)...');

    // 1. Buscar eventos SCHEDULED que ya deberían haber terminado
    const nowSeconds = Math.floor(Date.now() / 1000);
    const twoHoursAgoSeconds = nowSeconds - (2 * 60 * 60); 
    
    const unsettledEvents = await db.collection('events')
      .where('status', '==', 'SCHEDULED') 
      .where('startTime', '<', twoHoursAgoSeconds)
      .limit(20)
      .get();

    if (unsettledEvents.empty) {
        console.log('✅ No hay eventos pendientes de liquidación.');
        return null;
    }

    console.log(`📊 Encontrados ${unsettledEvents.size} eventos sin liquidar`);

    // 2. Para CADA evento, determinar resultado y liquidar
    for (const eventDoc of unsettledEvents.docs) {
      const event = eventDoc.data();
      console.log(`🎯 Procesando: ${event.homeTeam} vs ${event.awayTeam}`);
      
      try {
        const outcome = determineEventOutcome(event);
        
        if (outcome) {
          console.log(`✅ Liquidando: ${eventDoc.id} - Ganador: ${outcome}`);
          // true indica que es "isAuto"
          await settleEventInternal(eventDoc.id, outcome, true); 
        }
      } catch (error) {
        console.error(`❌ Error en ${eventDoc.id}:`, error);
      }
    }
    return null;
  });
