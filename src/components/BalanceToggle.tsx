import { useEffect, useState } from 'react';
import { useWallet } from '@/lib/store';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useUserBalance } from '@/hooks/useUserBalance';
import { Button } from '@/components/ui/button';
import { ArrowLeftRight } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export default function BalanceToggle() {
  const { user } = useAuth();
  const { mode, toggleMode } = useWallet();
  const { t } = useLanguage();

  // Usar el hook personalizado para obtener balances en tiempo real
  const { balanceMicro, virtualBalanceMicro } = useUserBalance();
  
  const realBalance = balanceMicro / 1_000000;
  const virtualBalance = virtualBalanceMicro / 1_000000;

  const activeBalance = mode === 'real' ? realBalance : virtualBalance;
  const isRealMode = mode === 'real';

  return (
    <DropdownMenu>      <DropdownMenuTrigger asChild>
        <Button 
          variant="outline" 
          className={`gap-2 ${isRealMode ? 'border-green-500 text-green-600' : 'border-blue-500 text-blue-600'}`}
        >
          <ArrowLeftRight className="h-4 w-4" />
          <span className="font-semibold">
            {activeBalance.toFixed(2)} {isRealMode ? 'USDT' : 'vUSDT'}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem 
          onClick={toggleMode}
          className="cursor-pointer"
        >
          <div className="flex flex-col gap-1 w-full">
            <div className="flex items-center justify-between">
              <span className="font-medium text-green-600">{t('wallet.realBalance')}</span>
              <span className="text-sm">{realBalance.toFixed(2)}</span>
            </div>
            <div className="text-xs text-muted-foreground">
              {t('navbar.realMode')}
            </div>
          </div>
        </DropdownMenuItem>
        <DropdownMenuItem 
          onClick={toggleMode}
          className="cursor-pointer"
        >
          <div className="flex flex-col gap-1 w-full">
            <div className="flex items-center justify-between">
              <span className="font-medium text-blue-600">{t('wallet.virtualBalance')}</span>
              <span className="text-sm">{virtualBalance.toFixed(2)}</span>
            </div>
            <div className="text-xs text-muted-foreground">
              {t('navbar.virtualMode')}
            </div>
          </div>
        </DropdownMenuItem>
        <div className="px-2 py-1.5 text-xs text-muted-foreground border-t mt-1">
          {t('betting.status')}: <span className={isRealMode ? 'text-green-600 font-medium' : 'text-blue-600 font-medium'}>
            {isRealMode ? t('wallet.realBalance') : t('wallet.virtualBalance')}
          </span>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}