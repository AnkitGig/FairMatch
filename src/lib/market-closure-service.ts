// Servicio para manejar el cierre de mercado y cancelación automática de órdenes sin match
import { db } from './firebase';
import { 
  collection, 
  query, 
  where, 
  getDocs, 
  doc, 
  updateDoc, 
  runTransaction,
  Timestamp,
  addDoc 
} from 'firebase/firestore';
import { BettingMode } from './store';

interface UnmatchedBet {
  id: string;
  userId: string;
  eventId: string;
  stakeMicro: number;
  mode: BettingMode;
}

/**
 * Procesar cierre de mercado para un evento específico
 * Cancela todas las apuestas "open" y devuelve el stake a los usuarios
 */
export async function processMarketClosure(eventId: string): Promise<{
  success: boolean;
  unmatchedCount: number;
  error?: string;
}> {
  try {
    console.log(`🔒 ===== PROCESANDO CIERRE DE MERCADO =====`);
    console.log(`   Event ID: ${eventId}`);

    // Buscar todas las apuestas "open" de este evento
    const betsRef = collection(db, 'bets');
    const q = query(
      betsRef,
      where('eventId', '==', eventId),
      where('status', '==', 'open')
    );

    const snapshot = await getDocs(q);
    console.log(`   Apuestas open encontradas: ${snapshot.size}`);

    if (snapshot.size === 0) {
      return {
        success: true,
        unmatchedCount: 0,
      };
    }

    const unmatchedBets: UnmatchedBet[] = [];
    
    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      unmatchedBets.push({
        id: docSnap.id,
        userId: data.userId,
        eventId: data.eventId,
        stakeMicro: data.stakeMicro,
        mode: data.mode || 'virtual',
      });
    });

    // Procesar cada apuesta sin match
    let processedCount = 0;
    
    for (const bet of unmatchedBets) {
      try {
        await processUnmatchedBet(bet);
        processedCount++;
        console.log(`   ✅ Procesada apuesta ${bet.id}`);
      } catch (error) {
        console.error(`   ❌ Error procesando apuesta ${bet.id}:`, error);
      }
    }

    console.log(`✅ Cierre de mercado completado: ${processedCount}/${unmatchedBets.length} apuestas procesadas`);
    console.log(`==========================================\n`);

    return {
      success: true,
      unmatchedCount: processedCount,
    };
  } catch (error) {
    console.error('❌ Error en processMarketClosure:', error);
    return {
      success: false,
      unmatchedCount: 0,
      error: error instanceof Error ? error.message : 'Error desconocido',
    };
  }
}

/**
 * Procesar una apuesta individual sin match
 */
async function processUnmatchedBet(bet: UnmatchedBet): Promise<void> {
  await runTransaction(db, async (transaction) => {
    // 1. Actualizar apuesta a "unmatched"
    const betRef = doc(db, 'bets', bet.id);
    transaction.update(betRef, {
      status: 'unmatched',
      unmatchedAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });

    // 2. Devolver stake al usuario
    const userRef = doc(db, 'users', bet.userId);
    const userDoc = await transaction.get(userRef);

    if (!userDoc.exists()) {
      throw new Error(`Usuario ${bet.userId} no encontrado`);
    }

    const userData = userDoc.data();
    const balanceField = bet.mode === 'real' ? 'balanceMicro' : 'virtualBalanceMicro';
    const currentBalanceMicro = userData[balanceField] || 0;
    const newBalanceMicro = currentBalanceMicro + bet.stakeMicro;

    transaction.update(userRef, {
      [balanceField]: newBalanceMicro,
      updatedAt: Timestamp.now(),
    });

    console.log(`   💰 Balance devuelto: ${(bet.stakeMicro / 1_000000).toFixed(2)} ${bet.mode === 'real' ? 'USDT' : 'vUSDT'}`);
  });

  // 3. Crear notificación (fuera de la transacción)
  await createUnmatchedNotification(bet);
}

/**
 * Crear notificación para apuesta sin match
 */
async function createUnmatchedNotification(bet: UnmatchedBet): Promise<void> {
  try {
    const notificationsRef = collection(db, 'notifications');
    const amountUsdt = bet.stakeMicro / 1_000000;
    const currencyLabel = bet.mode === 'real' ? 'USDT' : 'vUSDT';

    await addDoc(notificationsRef, {
      userId: bet.userId,
      type: 'unmatched',
      title: '⏰ Orden Sin Match',
      message: `Tu orden de ${amountUsdt.toFixed(2)} ${currencyLabel} no encontró contraparte. El stake fue devuelto a tu balance.`,
      betId: bet.id,
      amount: bet.stakeMicro,
      read: false,
      createdAt: Timestamp.now(),
    });
  } catch (error) {
    console.error('Error creando notificación unmatched:', error);
  }
}

/**
 * Buscar eventos próximos a cerrar (dentro de los próximos 5 minutos)
 * y procesar su cierre de mercado
 */
export async function checkAndProcessUpcomingClosures(): Promise<void> {
  try {
    const now = Date.now();
    const fiveMinutesFromNow = now + (5 * 60 * 1000);

    // Buscar eventos que empiezan en los próximos 5 minutos
    const eventsRef = collection(db, 'events');
    const q = query(
      eventsRef,
      where('startTime', '>=', Timestamp.fromMillis(now)),
      where('startTime', '<=', Timestamp.fromMillis(fiveMinutesFromNow))
    );

    const snapshot = await getDocs(q);
    
    console.log(`🔍 Eventos próximos a cerrar: ${snapshot.size}`);

    for (const eventDoc of snapshot.docs) {
      const eventData = eventDoc.data();
      const startTime = eventData.startTime.toMillis();
      const twoMinutesBeforeStart = startTime - (2 * 60 * 1000);

      // Si ya pasaron los 2 minutos antes del inicio, procesar cierre
      if (now >= twoMinutesBeforeStart) {
        console.log(`🔒 Procesando cierre para evento ${eventDoc.id}`);
        await processMarketClosure(eventDoc.id);
      }
    }
  } catch (error) {
    console.error('Error en checkAndProcessUpcomingClosures:', error);
  }
}