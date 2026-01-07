import { useState, useEffect } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/contexts/AuthContext';

export interface UserBalance {
  balanceMicro: number;
  virtualBalanceMicro: number;
  loading: boolean;
  error: Error | null;
}

export function useUserBalance(userId?: string): UserBalance {
  const { user } = useAuth();
  const targetUserId = userId || user?.uid;

  const [balance, setBalance] = useState<UserBalance>({
    balanceMicro: 0,
    virtualBalanceMicro: 0,
    loading: true,
    error: null,
  });

  useEffect(() => {
    if (!targetUserId) {
      setBalance(prev => ({ ...prev, loading: false }));
      return;
    }

    const userRef = doc(db, 'users', targetUserId);
    
    const unsubscribe = onSnapshot(userRef, 
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          setBalance({
            balanceMicro: data.balanceMicro || 0,
            virtualBalanceMicro: data.virtualBalanceMicro || 0,
            loading: false,
            error: null,
          });
        } else {
           setBalance(prev => ({ ...prev, loading: false }));
        }
      },
      (error) => {
        console.error("Error fetching user balance:", error);
        setBalance(prev => ({ ...prev, loading: false, error }));
      }
    );

    return () => unsubscribe();
  }, [targetUserId]);

  return balance;
}
