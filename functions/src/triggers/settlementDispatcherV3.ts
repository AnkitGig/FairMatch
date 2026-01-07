import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';

const db = admin.firestore();

/**
 * Trigger: settlementDispatcherV3
 * Escucha cambios en 'events/{eventId}'.
 * Cuando un evento finaliza, crea un trabajo de liquidación en 'settlement_jobs'.
 */
export const settlementDispatcherV3 = functions.firestore
    .document('events/{eventId}')
    .onUpdate(async (change: functions.Change<functions.firestore.DocumentSnapshot>, context: functions.EventContext) => {
        const before = change.before.data();
        const after = change.after.data();
        const eventId = context.params.eventId;

        if (!before || !after) return null;

        // Solo actuar si el estado cambia a 'finished'
        if (before.status !== 'finished' && after.status === 'finished') {
            console.log(`🏁 Evento ${eventId} finalizado. Iniciando Dispatcher V3...`);

            const jobRef = db.collection('settlement_jobs').doc(eventId);
            
            // Verificar si ya existe un job para evitar duplicados
            const jobDoc = await jobRef.get();
            if (jobDoc.exists) {
                console.log(`⚠️ Job de liquidación ya existe para ${eventId}. Ignorando.`);
                return null;
            }

            // Crear el Job de Liquidación
            // Este documento orquestará el proceso por lotes (paginación)
            await jobRef.set({
                eventId: eventId,
                status: 'pending', // pending -> processing -> completed
                winnerSelection: after.winnerSelection || null, // Resultado del evento
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                processedCount: 0,
                totalBets: 0, // Se actualizará si es posible saberlo, o se cuenta al vuelo
                lastBetId: null, // Cursor para paginación
                errors: []
            });

            console.log(`✅ Job de liquidación creado para ${eventId}`);
        }

        return null;
    });
