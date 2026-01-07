// Servicio para gestionar balance del usuario en Firestore
import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';
import { Timestamp } from 'firebase/firestore';

export interface Transaction {
  id: string;
  userId: string;
  type: 'deposit' | 'withdrawal' | 'bet_placed' | 'bet_won' | 'bet_lost' | 'bet_refund';
  amountMicro: number;
  balanceAfterMicro: number;
  description: string;
  relatedBetId?: string;
  createdAt: Timestamp;
}

/**
 * Obtener balance del usuario desde Firestore
 */
export async function getBalance(): Promise<number> {
  try {
    const getBalanceFn = httpsCallable(functions, 'getBalance');
    const result = await getBalanceFn({});
    const data = result.data as { success: boolean; balanceMicro: number };
    
    if (data.success) {
      return data.balanceMicro / 1_000000; // Convertir a USDT
    }
    
    throw new Error('Error obteniendo balance');
  } catch (error) {
    console.error('Error en getBalance:', error);
    throw error;
  }
}

/**
 * Depositar fondos (simulado)
 */
export async function deposit(amountUsdt: number): Promise<{ success: boolean; balanceUsdt: number; message: string }> {
  try {
    const amountMicro = Math.round(amountUsdt * 1_000000);
    
    const depositFn = httpsCallable(functions, 'deposit');
    const result = await depositFn({ amountMicro });
    const data = result.data as { success: boolean; balanceMicro: number; message: string };
    
    if (data.success) {
      return {
        success: true,
        balanceUsdt: data.balanceMicro / 1_000000,
        message: data.message,
      };
    }
    
    throw new Error('Error en depósito');
  } catch (error) {
    console.error('Error en deposit:', error);
    throw error;
  }
}

/**
 * Retirar fondos (simulado)
 */
export async function withdraw(amountUsdt: number): Promise<{ success: boolean; balanceUsdt: number; message: string }> {
  try {
    const amountMicro = Math.round(amountUsdt * 1_000000);
    
    const withdrawFn = httpsCallable(functions, 'withdraw');
    const result = await withdrawFn({ amountMicro });
    const data = result.data as { success: boolean; balanceMicro: number; message: string };
    
    if (data.success) {
      return {
        success: true,
        balanceUsdt: data.balanceMicro / 1_000000,
        message: data.message,
      };
    }
    
    throw new Error('Error en retiro');
  } catch (error) {
    console.error('Error en withdraw:', error);
    throw error;
  }
}

/**
 * Obtener historial de transacciones
 */
export async function getTransactions(limit: number = 50): Promise<Transaction[]> {
  try {
    const getTransactionsFn = httpsCallable(functions, 'getTransactions');
    const result = await getTransactionsFn({ limit });
    const data = result.data as { success: boolean; transactions: Transaction[] };
    
    if (data.success) {
      return data.transactions;
    }
    
    throw new Error('Error obteniendo transacciones');
  } catch (error) {
    console.error('Error en getTransactions:', error);
    throw error;
  }
}

/**
 * Sincronizar balance desde Firestore
 */
export async function syncBalance(): Promise<number> {
  try {
    const balanceUsdt = await getBalance();
    return balanceUsdt;
  } catch (error) {
    console.error('Error sincronizando balance:', error);
    // Si falla, retornar balance del localStorage como fallback
    const localBalance = localStorage.getItem('wallet_balance');
    return localBalance ? parseFloat(localBalance) : 1000;
  }
}