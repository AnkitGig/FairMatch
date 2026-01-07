import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const normalizeTimestamp = (timestamp: any): Date => {
  if (!timestamp) return new Date();

  // Si es Timestamp de Firestore
  if (timestamp?.toDate && typeof timestamp.toDate === 'function') {
    return timestamp.toDate();
  }

  // Si ya es Date
  if (timestamp instanceof Date) {
    return timestamp;
  }

  // Si es string ISO
  if (typeof timestamp === 'string') {
    return new Date(timestamp);
  }

  // Si es número (milisegundos)
  if (typeof timestamp === 'number') {
    // Si es muy pequeño (segundos), convertir a milisegundos
    if (timestamp < 10000000000) {
      return new Date(timestamp * 1000);
    }
    return new Date(timestamp);
  }

  // Soporte para objetos con seconds (Firestore serializado)
  if (timestamp?.seconds) {
    return new Date(timestamp.seconds * 1000);
  }

  // Ignorar objetos vacíos (posiblemente serverTimestamp no resuelto o error de escritura)
  if (timestamp && typeof timestamp === 'object' && Object.keys(timestamp).length === 0) {
    return new Date();
  }

  // Fallback
  console.warn('Formato de timestamp no reconocido:', timestamp);
  return new Date();
};
