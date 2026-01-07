import { useState, useEffect } from 'react';
import { subscribeToMatchableBets, Bet } from '@/lib/betting-matching';
import { useAuth } from '@/contexts/AuthContext';
import { useWallet } from '@/lib/store';

interface UseEventLiquidityProps {
  eventId: string;
  outcome: 'home' | 'draw' | 'away';
  limitCount?: number;
  sortConfig?: { field: string, direction: 'asc' | 'desc' };
  side?: 'back' | 'lay'; // ✅ Nuevo prop
}

interface EventLiquidity {
  bets: Bet[];
  loading: boolean;
  error: Error | null;
}

export function useEventLiquidity({ 
  eventId, 
  outcome, 
  limitCount = 20, 
  sortConfig = { field: 'odds', direction: 'desc' },
  side = 'back' // Default to back (looking for lay)
}: UseEventLiquidityProps): EventLiquidity {
  const { user } = useAuth();
  const { mode } = useWallet();
  
  const [state, setState] = useState<EventLiquidity>({
    bets: [],
    loading: true,
    error: null
  });

  useEffect(() => {
    if (!eventId || !outcome) {
      setState(prev => ({ ...prev, loading: false }));
      return;
    }

    setState(prev => ({ ...prev, loading: true }));

    const unsubscribe = subscribeToMatchableBets(
      eventId,
      outcome,
      user?.uid,
      mode,
      (updatedBets) => {
        setState({
          bets: updatedBets,
          loading: false,
          error: null
        });
      },
      limitCount,
      sortConfig,
      side // ✅ Pass side
    );

    return () => unsubscribe();
  }, [eventId, outcome, user?.uid, mode, limitCount, sortConfig.field, sortConfig.direction, side]);

  return state;
}
