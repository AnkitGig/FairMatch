import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { subscribeToEventBetCount } from '@/lib/betting-matching';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useWallet } from '@/lib/store';
import { useAuth } from '@/contexts/AuthContext';
import { SportEvent } from '@/lib/mock-data';
import { toast } from 'sonner';

interface EventBetCountButtonProps {
  event: SportEvent;
  className?: string;
  onAuthRequired?: () => void;
}

export function EventBetCountButton({ event, className, onAuthRequired }: EventBetCountButtonProps) {
  const [betCount, setBetCount] = useState(0);
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { mode } = useWallet();
  const { user } = useAuth();

  useEffect(() => {
    const unsubscribe = subscribeToEventBetCount(event.id, mode, (count) => {
      setBetCount(count);
    });
    return () => unsubscribe();
  }, [event.id, mode]);

  return (
    <Button 
      variant="ghost" 
      size="sm"
      className={className}
      onClick={(e) => {
        e.stopPropagation();
        
        if (!user) {
          toast.error(t('auth.loginRequired'), {
            description: t('auth.loginToViewBets')
          });
          if (onAuthRequired) {
            onAuthRequired();
          }
          return;
        }

        navigate(`/market/${event.id}/home`, { state: { event } });
      }}
    >
      {t('home.viewMarketBets')} ({betCount > 99 ? '99+' : betCount})
    </Button>
  );
}
