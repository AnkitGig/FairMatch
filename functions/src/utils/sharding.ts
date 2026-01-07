import * as admin from 'firebase-admin';

const NUM_SHARDS = 10;

/**
 * Incrementa contadores distribuidos (Shards) para un evento.
 * Evita la contención de escritura en el documento principal del evento.
 * 
 * @param txn Transacción de Firestore en curso
 * @param eventId ID del evento
 * @param updates Objeto con los campos a incrementar (volumeMatched, betsCount)
 */
export function incrementEventStats(
  txn: admin.firestore.Transaction, 
  eventId: string, 
  updates: { volumeMatched?: number, betsCount?: number }
) {
  const shardId = Math.floor(Math.random() * NUM_SHARDS).toString();
  const shardRef = admin.firestore().collection('events').doc(eventId).collection('shards').doc(shardId);

  const updateData: any = {};
  
  if (updates.volumeMatched) {
    updateData.volumeMatched = admin.firestore.FieldValue.increment(updates.volumeMatched);
  }
  
  if (updates.betsCount) {
    updateData.betsCount = admin.firestore.FieldValue.increment(updates.betsCount);
  }

  // Usamos set con merge: true para crear el shard si no existe
  txn.set(shardRef, updateData, { merge: true });
}
