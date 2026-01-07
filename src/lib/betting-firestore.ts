// API client para apuestas usando Firestore directamente (sin Cloud Functions)
import { db, auth } from './firebase';
import { 
  collection, 
  addDoc, 
  updateDoc, 
  doc, 
  serverTimestamp,
  Timestamp,
  runTransaction,
  getDoc
} from 'firebase/firestore';
import { BettingMode } from './store';

/**
 * Convertir USDT a micro-USDT
 */
export function usdtToMicro(usdt: number): number {
  return Math.round(usdt * 1_000000);
}

/**
 * Convertir micro-USDT a USDT
 */
export function microToUsdt(micro: number): number {
  return micro / 1_000000;
}

/**
 * Formatear micro-USDT como string con 2 decimales
 */
export function formatMicroUsdt(micro: number): string {
  return (micro / 1_000000).toFixed(2);
}