import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';

const db = admin.firestore();
const NUM_SHARDS = 10;

/**
 * Trigger: aggregateMarket
 * Escucha cambios en la colección 'bets' y actualiza los contadores agregados
 * en 'market_aggregates' usando Sharding para evitar Hotspotting.
 */
export const aggregateMarket = functions.firestore
    .document('bets/{betId}')
    .onWrite(async (change: functions.Change<functions.firestore.DocumentSnapshot>, context: functions.EventContext) => {
        const before = change.before.exists ? change.before.data() : null;
        const after = change.after.exists ? change.after.data() : null;

        // Si no hay cambios relevantes en montos o estado, ignorar
        // (Por ejemplo, si solo cambia un timestamp de lectura)
        if (before && after && 
            before.amount === after.amount && 
            before.status === after.status &&
            before.filledAmount === after.filledAmount &&
            before.remainingAmount === after.remainingAmount) {
            return null;
        }

        const eventId = after ? after.eventId : before!.eventId;
        if (!eventId) return null; // Should not happen

        // Elegir un shard aleatorio para distribuir la escritura
        const shardId = Math.floor(Math.random() * NUM_SHARDS).toString();
        const shardRef = db.collection('market_aggregates')
            .doc(eventId)
            .collection('shards')
            .doc(shardId);

        const batch = db.batch();

        // Helper para calcular claves de agregación
        // Ej: "home_back_1.5"
        const getKey = (data: any) => {
            if (!data) return null;
            // Normalizar claves
            const sel = data.selection || 'draw';
            const side = (data.side || 'back').toLowerCase();
            const odds = data.odds || 0;
            // Reemplazar puntos en odds para que sea clave válida en Firestore (ej 1.5 -> 1_5)
            const oddsKey = odds.toString().replace('.', '_');
            return `${sel}_${side}_${oddsKey}`;
        };

        // 1. Revertir el estado anterior (si existía)
        if (before) {
            // Solo nos importa la liquidez disponible (remainingAmount)
            // Si la apuesta está 'open' o 'partial', contribuye al Order Book.
            // Si está 'matched' o 'cancelled', su contribución es 0 (o lo que quede).
            
            // NOTA: En este modelo simplificado de agregación para UI, 
            // sumamos el 'remainingAmount' al bucket de precio.
            
            const key = getKey(before);
            const amount = Number(before.remainingAmount || 0);
            
            if (key && amount > 0 && (before.status === 'open' || before.status === 'partial')) {
                batch.set(shardRef, {
                    [key]: admin.firestore.FieldValue.increment(-amount),
                    [`${key}_count`]: admin.firestore.FieldValue.increment(-1)
                }, { merge: true });
            }
        }

        // 2. Aplicar el nuevo estado (si existe)
        if (after) {
            const key = getKey(after);
            const amount = Number(after.remainingAmount || 0);

            if (key && amount > 0 && (after.status === 'open' || after.status === 'partial')) {
                batch.set(shardRef, {
                    [key]: admin.firestore.FieldValue.increment(amount),
                    [`${key}_count`]: admin.firestore.FieldValue.increment(1)
                }, { merge: true });
            }
        }

        // Commit
        await batch.commit();
        return null;
    });
