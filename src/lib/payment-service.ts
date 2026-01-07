import { functions } from './firebase';
import { httpsCallable } from 'firebase/functions';

export interface DepositResponse {
  paymentId: string;
  payAddress: string;
  payAmount: number;
  currency: string;
}

export const createDeposit = async (amount: number, network: 'trx' | 'bsc' = 'trx'): Promise<DepositResponse> => {
  const createDepositFn = httpsCallable(functions, 'createDeposit');
  const result = await createDepositFn({ amount, network });
  return result.data as DepositResponse;
};

export const requestWithdrawal = async (amount: number, address: string, network: string = 'trx'): Promise<any> => {
  const requestWithdrawalFn = httpsCallable(functions, 'requestWithdrawal');
  const result = await requestWithdrawalFn({ amount, address, network });
  return result.data;
};
