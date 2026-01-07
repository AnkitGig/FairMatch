import { useState, useEffect } from 'react';
import { X, Loader2, Info, Clock } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid'; // ✅ UUID Importado
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { Slider } from '@/components/ui/slider';
import { Badge } from '@/components/ui/badge';
import { useBetSlip, useWallet } from '@/lib/store';
import { useLanguage } from '@/contexts/LanguageContext';
import { createBet, placeBetV3, CreateBetData } from '@/lib/betting-service';
import { usdtToMicro } from '@/lib/betting-firestore';
import { MIN_BET_AMOUNT_MICRO } from '@/lib/constants/financial-limits'; // ✅ Constante Importada
import { useAuth } from '@/contexts/AuthContext';
import { useUserBalance } from '@/hooks/useUserBalance';
import { toast } from 'sonner';
import MiniMarket from './MiniMarket';
import { COMMISSION_RATE } from '@/lib/constants';
import { db } from '@/lib/firebase';
import { isMarketClosed, getTimeUntilMarketClose, formatTimeRemaining } from '@/lib/events-service';
import { SportEvent } from '@/lib/mock-data';
import { format } from 'date-fns';
import { es, enUS } from 'date-fns/locale';

export default function BetSlip() {
  const { visible, selectedEvent, selectedOutcome, customOdds, setCustomOdds, setSelectedOutcome, close } = useBetSlip();
  const { mode } = useWallet();
  const { user } = useAuth();
  const { t, language } = useLanguage();
  const [amount, setAmount] = useState('');
  const [side, setSide] = useState<'back' | 'lay'>('back'); // ✅ Nuevo estado para Back/Lay
  const [allowPartial, setAllowPartial] = useState(true);
  const [isPlacingBet, setIsPlacingBet] = useState(false);
  const [balance, setBalance] = useState(0);
  const [balanceMicro, setBalanceMicro] = useState(0);
  const [timeRemaining, setTimeRemaining] = useState<number>(0);
  const [marketClosed, setMarketClosed] = useState(false);

  const isRealMode = mode === 'real';
  const dateLocale = language === 'es' ? es : enUS;

  // Hook de balance
  const { balanceMicro: realMicro, virtualBalanceMicro: virtualMicro } = useUserBalance();

  useEffect(() => {
    if (!selectedEvent?.kickoffAt) return;
    const checkMarketStatus = () => {
      const closed = isMarketClosed(new Date(selectedEvent.kickoffAt));
      const remaining = getTimeUntilMarketClose(new Date(selectedEvent.kickoffAt));
      setMarketClosed(closed);
      setTimeRemaining(remaining);
    };
    checkMarketStatus();
    const interval = setInterval(checkMarketStatus, 1000);
    return () => clearInterval(interval);
  }, [selectedEvent]);

  useEffect(() => {
    const newBalanceMicro = isRealMode ? realMicro : virtualMicro;
    setBalanceMicro(newBalanceMicro);
    setBalance(newBalanceMicro / 1_000000);
  }, [realMicro, virtualMicro, isRealMode]);

  useEffect(() => {
    if (!visible) {
      setAmount('');
    }
  }, [visible]);

  if (!visible || !selectedEvent || !selectedOutcome) return null;

  const event = selectedEvent;
  const outcome = selectedOutcome;

  const baseOdds =
    outcome === 'home'
      ? event.baseOdds.home
      : outcome === 'draw'
      ? event.baseOdds.draw || 0
      : event.baseOdds.away;

  const minOdds = 1.01;
  const maxOdds = Math.min(baseOdds * 5, 50.0);
  const percentageIncrease = ((customOdds - baseOdds) / baseOdds) * 100;

  const handleOddsChange = (value: number[]) => {
    // Round to nearest 0.01
    const roundedValue = Math.round(value[0] * 100) / 100;
    setCustomOdds(Math.max(1.01, roundedValue));
  };

  const handleOddsInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseFloat(e.target.value);
    if (!isNaN(value) && value >= minOdds && value <= maxOdds) {
      // Round to nearest 0.01
      const roundedValue = Math.round(value * 100) / 100;
      setCustomOdds(Math.max(1.01, roundedValue));
    }
  };

  const handleOutcomeChange = (newOutcome: 'home' | 'draw' | 'away') => {
    setSelectedOutcome(newOutcome);
    const newBaseOdds =
      newOutcome === 'home'
        ? event.baseOdds.home
        : newOutcome === 'draw'
        ? event.baseOdds.draw || 0
        : event.baseOdds.away;
    setCustomOdds(Math.max(1.01, newBaseOdds));
  };

  const handlePlaceBet = async () => {
    try {
      // Validación básica
      if (!event || !event.kickoffAt || !event.league) {
        throw new Error(t('errors.eventDataMissing'));
      }

      if (marketClosed) {
        throw new Error(t('betting.marketClosed'));
      }
      if (!user) {
        throw new Error(t('betting.loginToPlaceBet'));
      }

      // Validación de campos críticos
      const missingFields = [];
      if (!outcome) missingFields.push(t('betting.selection'));
      
      if (missingFields.length > 0) {
        throw new Error(t('betting.missingFields', { fields: missingFields.join(', ') }));
      }

      const betAmount = parseFloat(amount);
      if (!amount || betAmount <= 0) {
        throw new Error(t('betting.invalidAmountError'));
      }
      
      const stakeMicro = usdtToMicro(betAmount);
      if (stakeMicro < MIN_BET_AMOUNT_MICRO) {
        throw new Error(`${t('betting.minimumStake')}: ${(MIN_BET_AMOUNT_MICRO / 1_000_000).toFixed(2)} ${isRealMode ? 'USDT' : 'vUSDT'}`);
      }

      const safeOdds = Math.max(1.01, customOdds);
      
      // Cálculo de responsabilidad (Liability) para LAY
      let requiredBalance = betAmount;
      if (side === 'lay') {
        requiredBalance = betAmount * (safeOdds - 1);
      }

      const requiredBalanceMicro = usdtToMicro(requiredBalance);
      
      if (balanceMicro < requiredBalanceMicro) {
        throw new Error(`${t('betting.youNeed', { amount: requiredBalance.toFixed(2), currency: isRealMode ? 'USDT' : 'vUSDT' })}. ${t('navbar.balance')}: ${balance.toFixed(2)} ${isRealMode ? 'USDT' : 'vUSDT'}`);
      }

      setIsPlacingBet(true);

      console.log('✅ Datos validados correctamente:', {
        eventId: event.id,
        selection: outcome,
        side: side,
        odds: safeOdds,
        stakeMicro: usdtToMicro(betAmount),
        requiredBalanceMicro: requiredBalanceMicro,
        currency: isRealMode ? 'USDT' : 'vUSDT'
      });

      const kickoffAtDate = new Date(event.kickoffAt);
      
      const eventDataForBackend = {
        ...(event as SportEvent),
        startTime: {
          seconds: Math.floor(kickoffAtDate.getTime() / 1000),
          nanoseconds: (kickoffAtDate.getTime() % 1000) * 1000000,
        },
      };
      delete (eventDataForBackend as any).kickoffAt;

      const payload: CreateBetData = {
        requestId: uuidv4(), // ✅ UUID generado en cliente
        eventId: event.id,
        outcome: outcome,
        odds: safeOdds,
        stakeAmount: betAmount, // ✅ CORRECTO: Enviar valor en USDT (ej. 10.00) como fallback
        stakeMicro: usdtToMicro(betAmount), // ✅ CORRECTO: Enviar valor en micro (ej. 10,000,000) para backend V2
        selection: outcome,     // ✅ V2
        side: side,           // ✅ V2: Usar estado dinámico
        mode: isRealMode ? 'REAL' : 'VIRTUAL', // ✅ V2
        allowPartial: allowPartial, // ✅ V2: Permitir match parcial
        isRealMode: isRealMode,
        eventData: eventDataForBackend,
      };

      // 🚀 V3 MIGRATION: Admin Traffic Routing
      // Only specific users use the V3 engine for now.
      const V3_ALLOWED_EMAILS = ['eltubo48@gmail.com', 'admin@fairmatch.com'];
      const useV3 = user.email && V3_ALLOWED_EMAILS.includes(user.email);

      let response;
      if (useV3) {
          console.log('🚀 Using V3 Engine (Redis) for this bet');
          response = await placeBetV3(payload);
      } else {
          console.log('🐢 Using V2 Engine (Firestore) for this bet');
          response = await createBet(payload);
      }

      if (response.success) {
        toast.success(t('betting.betCreated'), {
          description: `${t('betting.stake')}: ${betAmount.toFixed(2)} ${isRealMode ? 'USDT' : 'vUSDT'}, ${t('betting.odds')}: ${customOdds.toFixed(2)}`,
        });
        close();
        setAmount('');
      } else {
        throw new Error(response.error || t('errors.tryAgain'));
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('errors.tryAgain');
      toast.error(t('errors.generic'), {
        description: errorMessage,
      });
      console.error('❌ Error al procesar apuesta:', error);
    } finally {
      setIsPlacingBet(false);
    }
  };

  const getOutcomeName = () => {
    if (outcome === 'home') return event.homeTeam;
    if (outcome === 'away') return event.awayTeam;
    return t('events.draw');
  };

  const stake = amount ? parseFloat(amount) : 0;
  
  // Cálculos dinámicos según Back/Lay
  const risk = side === 'back' ? stake : stake * (customOdds - 1);
  const potentialProfit = side === 'back' ? stake * (customOdds - 1) : stake;
  
  const commission = potentialProfit * COMMISSION_RATE;
  const netProfit = potentialProfit - commission;
  const totalReturn = (side === 'back' ? stake : risk) + netProfit;
  
  const opponentRisk = side === 'back' ? stake * (customOdds - 1) : stake;
  const currencyLabel = isRealMode ? 'USDT' : 'vUSDT';

  return (
    <div className="fixed inset-y-0 right-0 w-96 bg-[#0f1419] border-l border-[#2a3142] shadow-2xl z-50 flex flex-col">
      <div className="flex items-center justify-between p-4 border-b border-[#2a3142]">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-bold text-white">{t('betting.betSlip')}</h2>
          <Badge variant="secondary" className={isRealMode ? 'bg-green-500 text-white' : 'bg-blue-500 text-white'}>
            {isRealMode ? t('betting.realMode') : t('betting.virtualMode')}
          </Badge>
        </div>
        <button onClick={close} className="text-gray-400 hover:text-white transition-colors" disabled={isPlacingBet}>
          <X className="h-5 w-5" />
        </button>
      </div>

      {marketClosed ? (
        <div className="px-4 py-3 bg-red-500/20 border-b border-red-500/30">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-red-400" />
            <span className="text-sm font-semibold text-red-400">🔒 {t('betting.marketClosed')}</span>
          </div>
          <p className="text-xs text-red-300 mt-1">{t('betting.marketClosedDesc')}</p>
        </div>
      ) : timeRemaining < 5 * 60 * 1000 && timeRemaining > 0 ? (
        <div className="px-4 py-3 bg-orange-500/20 border-b border-orange-500/30">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-orange-400" />
            <span className="text-sm font-semibold text-orange-400">⚠️ {t('betting.marketClosing')}: {formatTimeRemaining(timeRemaining)}</span>
          </div>
          <p className="text-xs text-orange-300 mt-1">{t('betting.marketClosingDesc')}</p>
        </div>
      ) : null}

      <div className="px-4 py-2 bg-[#1a1f2e] border-b border-[#2a3142]">
        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-400">{t('betting.availableBalance')}:</span>
          <span className="text-lg font-bold text-[#00e701]">{balance.toFixed(2)} {currencyLabel}</span>
        </div>
        {mode === 'virtual' && balance <= 0.01 && (
          <div className="mt-1 text-xs text-blue-400">💡 {t('betting.balanceWillRenew')}</div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <Card className="bg-[#1a1f2e] border-[#2a3142] p-4">
          <div className="space-y-2">
            <div className="text-sm text-gray-400">{event.league}</div>
            <div className="font-bold text-white flex items-center justify-between gap-2">
              <div className="flex-1 text-right leading-tight">{event.homeTeam}</div>
              <div className="shrink-0 text-sm text-gray-500 px-1">{t('events.vs')}</div>
              <div className="flex-1 text-left leading-tight">{event.awayTeam}</div>
            </div>
            {event.kickoffAt && (
              <div className="text-xs text-gray-500 text-center mt-1">
                {format(new Date(event.kickoffAt), "d MMM, HH:mm", { locale: dateLocale })}
              </div>
            )}
          </div>
        </Card>

        <Card className="bg-[#1a1f2e] border-[#2a3142] p-4">
          <div className="mb-3">
            <label className="text-sm font-medium text-white block mb-3">{t('betting.selectOutcome')}:</label>
            <div className="flex gap-2 w-full">
              <button onClick={() => handleOutcomeChange('home')} disabled={isPlacingBet || marketClosed} className={`flex-1 min-w-0 p-3 rounded-lg border-2 transition-all ${outcome === 'home' ? 'border-[#00e701] bg-[#00e701]/10' : 'border-[#2a3142] hover:border-[#00e701]/50'} ${marketClosed ? 'opacity-50 cursor-not-allowed' : ''}`}>
                <div className="text-sm font-bold text-white truncate mb-1">{event.homeTeam}</div>
                <div className={`text-lg font-black ${outcome === 'home' ? 'text-[#00e701]' : 'text-white'}`}>{event.baseOdds.home.toFixed(2)}</div>
              </button>
              {event.baseOdds.draw && (
                <button onClick={() => handleOutcomeChange('draw')} disabled={isPlacingBet || marketClosed} className={`flex-1 min-w-0 p-3 rounded-lg border-2 transition-all ${outcome === 'draw' ? 'border-[#00e701] bg-[#00e701]/10' : 'border-[#2a3142] hover:border-[#00e701]/50'} ${marketClosed ? 'opacity-50 cursor-not-allowed' : ''}`}>
                  <div className="text-sm font-bold text-white mb-1">{t('events.draw')}</div>
                  <div className={`text-lg font-black ${outcome === 'draw' ? 'text-[#00e701]' : 'text-white'}`}>{event.baseOdds.draw.toFixed(2)}</div>
                </button>
              )}
              <button onClick={() => handleOutcomeChange('away')} disabled={isPlacingBet || marketClosed} className={`flex-1 min-w-0 p-3 rounded-lg border-2 transition-all ${outcome === 'away' ? 'border-[#00e701] bg-[#00e701]/10' : 'border-[#2a3142] hover:border-[#00e701]/50'} ${marketClosed ? 'opacity-50 cursor-not-allowed' : ''}`}>
                <div className="text-sm font-bold text-white truncate mb-1">{event.awayTeam}</div>
                <div className={`text-lg font-black ${outcome === 'away' ? 'text-[#00e701]' : 'text-white'}`}>{event.baseOdds.away.toFixed(2)}</div>
              </button>
            </div>
          </div>

          <div className="mb-4">
            <label className="text-sm font-medium text-white block mb-2">Tipo de Apuesta:</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setSide('back')}
                disabled={isPlacingBet || marketClosed}
                className={`p-2 rounded-lg border-2 font-bold transition-all ${
                  side === 'back'
                    ? 'bg-blue-600 border-blue-500 text-white'
                    : 'bg-[#0f1419] border-[#2a3142] text-gray-400 hover:border-blue-500/50'
                }`}
              >
                {t('betting.back')}
              </button>
              <button
                onClick={() => setSide('lay')}
                disabled={isPlacingBet || marketClosed}
                className={`p-2 rounded-lg border-2 font-bold transition-all ${
                  side === 'lay'
                    ? 'bg-pink-600 border-pink-500 text-white'
                    : 'bg-[#0f1419] border-[#2a3142] text-gray-400 hover:border-pink-500/50'
                }`}
              >
                {t('betting.lay')}
              </button>
            </div>
          </div>

          <div className={`mt-3 p-2 rounded border ${side === 'back' ? 'bg-blue-900/20 border-blue-500/30' : 'bg-pink-900/20 border-pink-500/30'}`}>
            <div className="text-xs text-gray-400">{t('betting.yourSelection')}:</div>
            <div className={`text-sm font-bold ${side === 'back' ? 'text-blue-400' : 'text-pink-400'}`}>
              {side === 'back' ? 'A FAVOR de' : 'EN CONTRA de'} {getOutcomeName()}
            </div>
          </div>
        </Card>

        <Card className="bg-[#1a1f2e] border-[#2a3142] p-4 space-y-4">
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-medium text-white">{t('betting.customOdds')}</label>
              {percentageIncrease > 0 && <Badge variant="secondary" className="bg-[#00e701] text-black">+{percentageIncrease.toFixed(0)}%</Badge>}
              {percentageIncrease < 0 && <Badge variant="secondary" className="bg-red-500 text-white">{percentageIncrease.toFixed(0)}%</Badge>}
            </div>
            <Input type="number" step="0.01" min={minOdds} max={maxOdds} value={customOdds.toFixed(2)} onChange={handleOddsInputChange} className="bg-[#0a0e14] border-[#2a3142] text-white text-center text-2xl font-bold mb-3" disabled={isPlacingBet || marketClosed} />
            <div className="space-y-2">
              <Slider value={[customOdds]} min={minOdds} max={maxOdds} step={0.01} onValueChange={handleOddsChange} className="w-full" disabled={isPlacingBet || marketClosed} />
              <div className="flex justify-between text-xs text-gray-400">
                <span>{t('betting.minimumStake')}: {minOdds.toFixed(2)}</span>
                <span>{t('betting.base')}: {baseOdds.toFixed(2)}</span>
                <span>{t('betting.maximumStake')}: {maxOdds.toFixed(2)}</span>
              </div>
            </div>
          </div>
        </Card>

        <Card className="bg-[#1a1f2e] border-[#2a3142] p-4">
          <label className="text-sm font-medium text-white mb-2 block">{t('betting.betAmount', { currency: currencyLabel })}</label>
          <Input type="number" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} className="bg-[#0a0e14] border-[#2a3142] text-white" disabled={isPlacingBet || marketClosed} />
          <div className="mt-2 text-xs text-gray-400">{t('betting.minimumStake')}: 1 {currencyLabel}</div>
        </Card>

        {amount && parseFloat(amount) > 0 && (
          <Card className="bg-[#1a1f2e] border-[#2a3142] p-4 space-y-3">
            <div className="flex justify-between items-center">
              <span className="text-sm text-gray-400">{side === 'back' ? t('betting.risk') : 'Riesgo (Liability)'}:</span>
              <span className="text-lg font-bold text-orange-500">{risk.toFixed(2)} {currencyLabel}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-gray-400">{t('betting.grossProfit')}:</span>
              <span className="text-base font-semibold text-gray-300">+{potentialProfit.toFixed(2)} {currencyLabel}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-gray-400">{t('betting.commission')} (9%):</span>
              <span className="text-base font-semibold text-red-400">-{commission.toFixed(2)} {currencyLabel}</span>
            </div>
            <div className="flex justify-between items-center pt-2 border-t border-[#2a3142]">
              <span className="text-sm text-gray-400">{t('betting.netProfit')}:</span>
              <span className="text-xl font-bold text-[#00e701]">+{netProfit.toFixed(2)} {currencyLabel}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-xs text-gray-500">{t('betting.totalReturn')}:</span>
              <span className="text-sm text-white font-semibold">{totalReturn.toFixed(2)} {currencyLabel}</span>
            </div>
            <div className="mt-3 p-3 bg-[#0a0e14] rounded-lg border border-[#2a3142]">
              <div className="text-xs text-gray-400 space-y-1">
                <div className="flex justify-between"><span>{t('betting.yourBet')}:</span><span className="text-white">{stake.toFixed(2)} {currencyLabel}</span></div>
                <div className="flex justify-between"><span>{t('betting.odds')}:</span><span className="text-white">{customOdds.toFixed(2)}x</span></div>
                <div className="flex justify-between"><span>{t('betting.opponentRisk')}:</span><span className="text-orange-400">{opponentRisk.toFixed(2)} {currencyLabel}</span></div>
              </div>
            </div>
            <div className="mt-2 p-2 bg-blue-500/10 border border-blue-500/20 rounded flex items-start gap-2">
              <Info className="h-4 w-4 text-blue-400 mt-0.5 flex-shrink-0" />
              <p className="text-xs text-blue-400">{t('betting.commissionNote')}</p>
            </div>
            {balanceMicro < usdtToMicro(risk) && (
              <div className="mt-2 p-2 bg-red-500/10 border border-red-500/20 rounded">
                <p className="text-xs text-red-400">⚠️ {t('betting.insufficientBalanceError')}. {t('betting.youNeed', { amount: risk.toFixed(2), currency: currencyLabel })}</p>
              </div>
            )}
          </Card>
        )}

        <div className="flex items-center space-x-2 px-1 py-2 bg-[#1a1f2e] border border-[#2a3142] rounded-lg p-3">
          <Checkbox 
            id="allowPartial" 
            checked={allowPartial} 
            onCheckedChange={(checked) => setAllowPartial(checked as boolean)} 
            className="border-white/50 data-[state=checked]:bg-[#00e701] data-[state=checked]:border-[#00e701]"
          />
          <div className="grid gap-1.5 leading-none">
            <Label htmlFor="allowPartial" className="text-sm font-medium text-white cursor-pointer">
              {t('betting.allowPartial')}
            </Label>
            <p className="text-xs text-gray-400">
              {t('betting.partialInfo')}
            </p>
          </div>
        </div>

        {!marketClosed && <MiniMarket event={event} outcome={outcome} side={side} />}
      </div>

      <div className="p-4 border-t border-[#2a3142]">
        <Button onClick={handlePlaceBet} className="w-full bg-[#00e701] hover:bg-[#00c001] text-black font-bold py-3" disabled={!amount || parseFloat(amount) <= 0 || isPlacingBet || !user || marketClosed}>
          {marketClosed ? (`🔒 ${t('betting.marketClosed')}`) : isPlacingBet ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" />{t('betting.creatingOrder')}</>) : !user ? (t('betting.loginToPlaceBet')) : (`${t('betting.placeOrder')} ${isRealMode ? t('betting.real') : t('betting.virtual')}`)}
        </Button>
      </div>
    </div>
  );
}
