import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';

const db = admin.firestore();

/**
 * Cron: consistencySweeper
 * Ejecuta cada 5 minutos.
 * Busca trabajos de liquidación (settlement_jobs) que estén en estado 'processing'
 * pero que no hayan tenido actividad en los últimos 5 minutos (posible crash/timeout).
 * Los "empuja" actualizando su timestamp para reactivar el Worker.
 */
export const consistencySweeper = onSchedule({
    schedule: 'every 5 minutes',
    timeoutSeconds: 60,
    memory: '256MiB'
}, async (event) => {
    console.log('🧹 Iniciando Barrido de Consistencia (Sweeper)...');
    
    const now = Date.now();
    const STUCK_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutos
    const cutoffTime = admin.firestore.Timestamp.fromMillis(now - STUCK_THRESHOLD_MS);

    try {
        // Buscar jobs "pegados"
        const stuckJobsSnapshot = await db.collection('settlement_jobs')
            .where('status', '==', 'processing')
            .where('updatedAt', '<', cutoffTime)
            .get();

        if (stuckJobsSnapshot.empty) {
            console.log('✅ No se encontraron jobs estancados.');
            return;
        }

        console.log(`⚠️ Encontrados ${stuckJobsSnapshot.size} jobs estancados. Intentando recuperar...`);

        const batch = db.batch();
        let count = 0;

        stuckJobsSnapshot.forEach(doc => {
            // Actualizar el documento para disparar el trigger onWrite del Worker nuevamente
            batch.update(doc.ref, {
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                recoveryAttempt: admin.firestore.FieldValue.increment(1),
                lastRecoveryReason: 'stuck_detected_by_sweeper'
            });
            count++;
        });

        await batch.commit();
        console.log(`✅ Se enviaron señales de recuperación a ${count} jobs.`);

    } catch (error) {
        console.error('❌ Error en Consistency Sweeper:', error);
    }
});
