import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';

const db = admin.firestore();
const BATCH_SIZE = 200; // Procesar 200 apuestas por ejecución (permite actualizaciones de usuario en el mismo batch)

/**
 * Worker: settlementWorkerV3
 * Escucha cambios en 'settlement_jobs/{jobId}'.
 * Procesa lotes de apuestas de forma recursiva hasta completar la liquidación.
 */
export const settlementWorkerV3 = functions.firestore
    .document('settlement_jobs/{jobId}')
    .onWrite(async (change: functions.Change<functions.firestore.DocumentSnapshot>, context: functions.EventContext) => {
        console.log('DEBUG: Worker triggered. Change keys:', Object.keys(change));
        console.log('DEBUG: Worker triggered for jobId:', context.params.jobId);
        const after = change.after.exists ? change.after.data() : null;
        const jobId = context.params.jobId;

        // Condiciones de salida:
        // 1. Documento borrado
        // 2. Estado completado o fallido
        // 3. No hay datos
        if (!after || after.status === 'completed' || after.status === 'failed') {
            return null;
        }

        // Solo procesar si está en 'pending' o 'processing'
        // Para evitar condiciones de carrera, podríamos usar un campo 'processing_now' o lease,
        // pero en este diseño simple secuencial (triggered by update), el riesgo es bajo si
        // la escritura del cursor es lo último que hacemos.
        
        const eventId = after.eventId;
        const winnerSelection = after.winnerSelection;
        const lastBetId = after.lastBetId;

        console.log(`⚙️ Worker V3 ejecutando para ${jobId}. Cursor: ${lastBetId || 'INICIO'}`);

        try {
            // 1. Obtener lote de apuestas
            let query = db.collection('bets')
                .where('eventId', '==', eventId)
                .where('status', '==', 'open') // Solo liquidar apuestas abiertas
                .orderBy(admin.firestore.FieldPath.documentId())
                .limit(BATCH_SIZE);

            if (lastBetId) {
                query = query.startAfter(lastBetId);
            }

            const snapshot = await query.get();

            if (snapshot.empty) {
                // No hay más apuestas -> Trabajo terminado
                console.log(`✅ Liquidación completada para ${jobId}`);
                await change.after.ref.update({
                    status: 'completed',
                    completedAt: admin.firestore.FieldValue.serverTimestamp()
                });
                return null;
            }

            // 2. Procesar el lote
            const batch = db.batch();
            let processedInBatch = 0;
            let lastProcessedId = lastBetId;

            for (const doc of snapshot.docs) {
                const bet = doc.data();
                lastProcessedId = doc.id;
                processedInBatch++;

                // Lógica de Liquidación (Simplificada para V3)
                // Ganancia = (stake * odds) - stake [si es Back y gana]
                // Pérdida = stake [si es Back y pierde]
                
                let newStatus = 'void';
                let pnl = 0;
                let payout = 0;

                if (winnerSelection === 'void' || winnerSelection === 'cancelled') {
                    newStatus = 'void'; // Reembolso
                    payout = bet.amount;
                } else if (bet.side === 'back') {
                    if (bet.selection === winnerSelection) {
                        newStatus = 'won';
                        pnl = (bet.amount * (bet.odds - 1)); 
                        payout = bet.amount + pnl;
                    } else {
                        newStatus = 'lost';
                        pnl = -bet.amount;
                        payout = 0;
                    }
                } else if (bet.side === 'lay') {
                    if (bet.selection !== winnerSelection) {
                        newStatus = 'won';
                        pnl = bet.amount; // Ganancia del Lay es el stake del backer (simplificado)
                        payout = bet.amount + pnl; // Devolver responsabilidad + ganancia? 
                        // NOTA: En Lay, el usuario arriesga (stake * (odds-1)). 
                        // Si gana, recupera su riesgo + gana el stake del backer.
                        // Esta lógica simplificada asume que 'amount' en Lay es el stake del backer.
                        // Ajustar según modelo de datos real. Asumiremos modelo Betfair standard:
                        // Lay Amount = Backer's Stake. Liability = Amount * (Odds - 1).
                        // Si Lay gana: Payout = Liability (devuelta) + Amount (ganancia).
                        const liability = bet.amount * (bet.odds - 1);
                        payout = liability + bet.amount;
                    } else {
                        newStatus = 'lost';
                        pnl = -(bet.amount * (bet.odds - 1)); // Responsabilidad perdida
                        payout = 0;
                    }
                }

                // Redondeo de Seguridad (2 decimales)
                pnl = Math.round(pnl * 100) / 100;
                payout = Math.round(payout * 100) / 100;

                console.log(`[Worker] Bet ${doc.id}: PnL=${pnl}, Payout=${payout}`);

                // Actualizar la apuesta
                const betRef = db.collection('bets').doc(doc.id);
                batch.update(betRef, {
                    status: newStatus,
                    pnl: pnl,
                    payout: payout,
                    settledAt: admin.firestore.FieldValue.serverTimestamp()
                });
                
                // Actualizar balance de usuario (Atomicidad Garantizada)
                if (payout > 0) {
                    const userRef = db.collection('users').doc(bet.userId);
                    batch.update(userRef, {
                        balance: admin.firestore.FieldValue.increment(payout)
                    });
                }
            }

            // 3. Actualizar Job para disparar siguiente lote
            // Actualizamos el cursor y contadores
            await batch.commit(); // Commit de las apuestas

            await change.after.ref.update({
                status: 'processing',
                lastBetId: lastProcessedId,
                processedCount: admin.firestore.FieldValue.increment(processedInBatch),
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });

            console.log(`🔄 Lote procesado (${processedInBatch}). Siguiente lote...`);

        } catch (error) {
            console.error(`❌ Error en Worker V3 para ${jobId}:`, error);
            // Registrar error pero no detener necesariamente si es transitorio
            // Si es fatal, marcar como failed
            await change.after.ref.update({
                status: 'failed',
                error: error instanceof Error ? error.message : 'Unknown error'
            });
        }

        return null;
    });
