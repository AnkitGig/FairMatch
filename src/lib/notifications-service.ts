// Servicio de notificaciones en tiempo real
import { db } from './firebase';
import { 
  collection, 
  query, 
  where, 
  orderBy, 
  limit,
  onSnapshot, 
  addDoc,
  updateDoc,
  doc,
  Timestamp,
  QuerySnapshot,
  DocumentData,
  deleteDoc
} from 'firebase/firestore';

export type NotificationType = 'match' | 'settled_won' | 'settled_lost' | 'expiring' | 'cancelled';

export interface Notification {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  betId: string;
  eventName?: string;
  amount?: number;
  currency?: string; // 'USDT' | 'vUSDT'
  read: boolean;
  createdAt: Timestamp;
}

/**
 * Escuchar notificaciones del usuario en tiempo real
 */
export function listenToNotifications(
  userId: string,
  callback: (notifications: Notification[]) => void
): () => void {
  const notificationsRef = collection(db, 'notifications');
  const q = query(
    notificationsRef,
    where('userId', '==', userId),
    orderBy('createdAt', 'desc'),
    limit(50)
  );

  const unsubscribe = onSnapshot(
    q,
    (snapshot: QuerySnapshot<DocumentData>) => {
      const notifications: Notification[] = [];

      snapshot.forEach((doc) => {
        const data = doc.data();
        notifications.push({
          id: doc.id,
          userId: data.userId,
          type: data.type,
          title: data.title,
          message: data.message,
          betId: data.betId,
          eventName: data.eventName,
          amount: data.amount,
          currency: data.currency || 'USDT',
          read: data.read || false,
          createdAt: data.createdAt,
        });
      });

      callback(notifications);
    },
    (error) => {
      console.error('Error escuchando notificaciones:', error);
      callback([]);
    }
  );

  return unsubscribe;
}

/**
 * Marcar notificación como leída
 */
export async function markNotificationAsRead(notificationId: string): Promise<void> {
  try {
    const notificationRef = doc(db, 'notifications', notificationId);
    await updateDoc(notificationRef, {
      read: true,
    });
  } catch (error) {
    console.error('Error marcando notificación como leída:', error);
  }
}

/**
 * Marcar todas las notificaciones como leídas
 */
export async function markAllNotificationsAsRead(notifications: Notification[]): Promise<void> {
  try {
    const promises = notifications
      .filter(n => !n.read)
      .map(n => markNotificationAsRead(n.id));
    
    await Promise.all(promises);
  } catch (error) {
    console.error('Error marcando todas las notificaciones como leídas:', error);
  }
}

/**
 * Eliminar notificación
 */
export async function deleteNotification(notificationId: string): Promise<void> {
  try {
    const notificationRef = doc(db, 'notifications', notificationId);
    await deleteDoc(notificationRef);
  } catch (error) {
    console.error('Error eliminando notificación:', error);
  }
}

/**
 * Crear notificación manualmente (para testing)
 */
export async function createNotification(
  userId: string,
  type: NotificationType,
  title: string,
  message: string,
  betId: string,
  eventName?: string,
  amount?: number
): Promise<void> {
  try {
    const notificationsRef = collection(db, 'notifications');
    await addDoc(notificationsRef, {
      userId,
      type,
      title,
      message,
      betId,
      eventName,
      amount,
      read: false,
      createdAt: Timestamp.now(),
    });
  } catch (error) {
    console.error('Error creando notificación:', error);
  }
}

/**
 * Obtener icono según tipo de notificación
 */
export function getNotificationIcon(type: NotificationType): string {
  switch (type) {
    case 'match':
      return '🎯';
    case 'settled_won':
      return '💰';
    case 'settled_lost':
      return '❌';
    case 'expiring':
      return '⏰';
    case 'cancelled':
      return '🚫';
    default:
      return '📢';
  }
}

/**
 * Obtener color según tipo de notificación
 */
export function getNotificationColor(type: NotificationType): string {
  switch (type) {
    case 'match':
      return 'text-blue-400';
    case 'settled_won':
      return 'text-[#00e701]';
    case 'settled_lost':
      return 'text-red-500';
    case 'expiring':
      return 'text-orange-400';
    case 'cancelled':
      return 'text-gray-400';
    default:
      return 'text-white';
  }
}

/**
 * Formatear tiempo relativo (ej: "hace 5 minutos")
 */
export function formatRelativeTime(timestamp: Timestamp): string {
  const now = Date.now();
  const then = timestamp.toMillis();
  const diffSeconds = Math.floor((now - then) / 1000);

  if (diffSeconds < 60) return 'Ahora mismo';
  if (diffSeconds < 3600) return `Hace ${Math.floor(diffSeconds / 60)} min`;
  if (diffSeconds < 86400) return `Hace ${Math.floor(diffSeconds / 3600)} h`;
  if (diffSeconds < 604800) return `Hace ${Math.floor(diffSeconds / 86400)} días`;
  return `Hace ${Math.floor(diffSeconds / 604800)} semanas`;
}