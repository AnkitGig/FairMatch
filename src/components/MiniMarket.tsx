import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Slider } from '@/components/ui/slider';
import { Loader2, TrendingUp, ArrowUpDown, AlertCircle, Info, CheckCircle2, ExternalLink, ArrowRight, Bug } from 'lucide-react';
import { SportEvent } from '@/lib/mock-data';
import { Bet, subscribeToEventBetCount, subscribeToAllEventBets } from '@/lib/betting-matching';
import { acceptBet } from '@/lib/betting-service';
import { formatMicroUsdt } from '@/lib/betting-firestore';
import { useAuth } from '@/contexts/AuthContext';
import { useWallet } from '@/lib/store';
import { useLanguage } from '@/contexts/LanguageContext';
import { useEventLiquidity } from '@/hooks/useEventLiquidity';
import { toast } from 'sonner';
import { COMMISSION_RATE } from '@/lib/constants';
import { Timestamp } from 'firebase/firestore';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface MiniMarketProps {
  event: SportEvent;
  outcome: 'home' | 'draw' | 'away';
  side?: 'back' | 'lay'; // ✅ Nuevo prop
}

type SortOption = 'best-odds' | 'highest-stake';

export default function MiniMarket({ event, outcome, side = 'back' }: MiniMarketProps) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { mode } = useWallet();
  const { t, language } = useLanguage();
  const [matching, setMatching] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SortOption>('best-odds');
  const [userBalance, setUserBalance] = useState(0);
  const [totalBetsCount, setTotalBetsCount] = useState(0);
  const [selectedAmounts, setSelectedAmounts] = useState<Record<string, number>>({});
  
  // DEBUG STATE
  const [debugBets, setDebugBets] = useState<Bet[]>([]);
  const [showDebug, setShowDebug] = useState(false);

  const isRealMode = mode === 'real';
  const currencyLabel = isRealMode ? 'USDT' : 'vUSDT';

  // Configurar ordenamiento para el hook
  let sortConfig = { field: 'odds', direction: 'desc' } as const;
  if (sortBy === 'highest-stake') {
    sortConfig = { field: 'stakeMicro', direction: 'desc' };
  }

  // Usar hook para liquidez (Mantenemos el hook pero usaremos una suscripción general para mostrar TODO)
  const { bets: matchableBets, loading } = useEventLiquidity({
    eventId: event.id,
    outcome,
    sortConfig,
    side // ✅ Pass side
  });

  // ESTADO PARA MOSTRAR TODAS LAS APUESTAS (SIN FILTROS)
  const [allBets, setAllBets] = useState<Bet[]>([]);

  useEffect(() => {
    // Suscribirse a TODAS las apuestas del evento sin importar el lado
    const unsubscribe = subscribeToAllEventBets(event.id, mode, (bets) => {
      setAllBets(bets);
    });
    return () => unsubscribe();
  }, [event.id, mode]);

  // Decidir qué mostrar: Filtrar según la lógica solicitada
  // "Si selecciono Bayern (Home), ver apuestas de Empate o Pierde (Away)"
  const betsToShow = allBets.filter(bet => {
    // 1. Direct Match: Misma selección, lado opuesto (Back vs Lay)
    const isDirectMatch = bet.selection === outcome && bet.side !== side;
    
    // 2. Cross Match (Solo si yo soy BACK): Ver apuestas BACK a otras selecciones
    // Si yo apuesto A FAVOR de Home, quiero ver quién apuesta A FAVOR de Draw o Away.
    // Al aceptar esas apuestas, yo estaría apostando EN CONTRA de Draw/Away, lo cual es consistente con A FAVOR de Home (en doble oportunidad).
    const isCrossMatch = side === 'back' && bet.selection !== outcome && bet.side === 'back';

    return isDirectMatch || isCrossMatch;
  }); 

  useEffect(() => {
    const unsubscribe = subscribeToEventBetCount(event.id, mode, (count) => {
      setTotalBetsCount(count);
    });
    return () => unsubscribe();
  }, [event.id, mode]);

  useEffect(() => {
    const loadUserBalance = async () => {
      if (!user) return;
      try {
        const userRef = doc(db, 'users', user.uid);
        const userDoc = await getDoc(userRef);
        if (userDoc.exists()) {
          const userData = userDoc.data();
          const balanceField = isRealMode ? 'balanceMicro' : 'virtualBalanceMicro';
          setUserBalance((userData[balanceField] ?? 0) / 1_000000);
        }
      } catch (error) {
        console.error('Error cargando balance del usuario:', error);
      }
    };
    loadUserBalance();
  }, [user, isRealMode]);



  const handleMatch = async (betToMatch: Bet) => {
    if (!user) {
      toast.error(t('betting.loginToPlaceBet'));
      return;
    }
    
    // Calcular liability (riesgo)
    const availableStake = betToMatch.remainingMicro !== undefined ? betToMatch.remainingMicro : betToMatch.stakeMicro;
    const amountToMatch = selectedAmounts[betToMatch.id] || availableStake;
    
    // Si la apuesta en el mercado es LAY, yo soy BACKer -> Mi riesgo es el Stake.
    // Si la apuesta en el mercado es BACK, yo soy LAYer -> Mi riesgo es Stake * (Odds - 1).
    const isLayBet = betToMatch.side === 'LAY' || betToMatch.side === 'lay';
    const liabilityMicro = isLayBet 
        ? amountToMatch 
        : Math.round(amountToMatch * (betToMatch.odds - 1));
    
    if (userBalance * 1_000000 < liabilityMicro) {
      toast.error(t('betting.insufficientBalanceError'), {
        description: `${t('betting.youNeed', { amount: formatMicroUsdt(liabilityMicro), currency: currencyLabel })}`
      });
      return;
    }

    setMatching(betToMatch.id);
    try {
      const modeToSend = betToMatch.mode; 
      // Pass the specific amount to match
      const result = await acceptBet(betToMatch.id, modeToSend, amountToMatch);
      
      if (result.success) {
        toast.success(t('betting.betMatched'));
        // Clear selection
        setSelectedAmounts(prev => {
            const next = { ...prev };
            delete next[betToMatch.id];
            return next;
        });
      } else {
        toast.error(result.message || t('betting.matchError'));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setMatching(null);
    }
  };

  const getOutcomeName = (selection: 'home' | 'draw' | 'away') => {
    if (selection === 'home') return event.homeTeam;
    if (selection === 'away') return event.awayTeam;
    return t('events.draw');
  };

  const getOppositeSelectionsText = () => {
    const orWord = t('betting.or');
    const opposites = 
      outcome === 'home' 
        ? [event.awayTeam, t('events.draw')]
        : outcome === 'away'
          ? [event.homeTeam, t('events.draw')]
          : [event.homeTeam, event.awayTeam];
    return opposites.join(` ${orWord} `);
  };

  const getOpponentLosingConditionText = (opponentSelection: 'home' | 'draw' | 'away') => {
    const H = event.homeTeam;
    const A = event.awayTeam;
    const orWord = t('betting.or');
    const wins = t('betting.wins');
    const drawWord = t('betting.draws');

    if (opponentSelection === 'home') {
      // If opponent picked Home, I win if Away wins OR Draw
      // Spanish: "Away gana o empata" (or "Away gana o Empate")
      // English: "Away wins or draws"
      return `${A} ${wins} ${orWord} ${language === 'es' ? t('events.draw') : drawWord}`;
    }
    if (opponentSelection === 'away') {
      // If opponent picked Away, I win if Home wins OR Draw
      return `${H} ${wins} ${orWord} ${language === 'es' ? t('events.draw') : drawWord}`;
    }
    // If opponent picked Draw, I win if Home wins OR Away wins
    return `${H} ${wins} ${orWord} ${A} ${wins}`;
  };

  const sortedBets = [...betsToShow].sort((a, b) => {
    if (sortBy === 'best-odds') return b.odds - a.odds;
    if (sortBy === 'highest-stake') return b.stakeMicro - a.stakeMicro;
    return 0;
  });

  if (loading) {
    return (
      <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
        <div className="flex items-center justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-[#00e701]" /></div>
      </Card>
    );
  }

  return (
    <Card className="bg-[#1a1f2e] border-[#2a3142] p-5">
      <div className="space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-[#2a3142]">
          <div className="flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-[#00e701]" />
            <h3 className="text-base font-bold text-white">{t('betting.availableBets')}</h3>
            <Badge className={isRealMode ? "bg-green-500" : "bg-blue-500"}>{currencyLabel}</Badge>
          </div>
          <span className="text-sm text-gray-400">{betsToShow.length} {t('betting.orderCount', { count: betsToShow.length })}</span>
        </div>

                <Button 
          variant="outline" 
          className="w-full border-[#2a3142] text-gray-400 hover:text-white hover:bg-[#2a3142]"
          onClick={() => {
            if (!user) {
              toast.error(t('auth.loginRequired'), {
                description: t('auth.loginToViewBets')
              });
              // Aquí deberíamos abrir el modal de auth, pero MiniMarket no tiene acceso directo a setAuthModalOpen
              // Sin embargo, el toast ya informa al usuario.
              return;
            }
            navigate(`/market/${event.id}/${outcome}`);
          }}
        >
          {language === 'es' 
            ? `Ver Apuestas Del Mercado (${totalBetsCount >= 99 ? '99+' : totalBetsCount})` 
            : `View Full Market Liquidity (${totalBetsCount >= 99 ? '99+' : totalBetsCount})`}
          <ArrowRight className="ml-2 h-4 w-4" />
        </Button>

        <div className="bg-[#0a0e14] rounded-lg p-3 space-y-2 border border-[#2a3142]">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-4 w-4 text-blue-400 mt-0.5 flex-shrink-0" />
            <div className="text-xs text-gray-400 space-y-1">
              <div><span className="text-white font-semibold">{t('betting.yourSelection')}:</span> {getOutcomeName(outcome)}</div>
              <div><span className="text-gray-400">{t('betting.availableBetsFor')}:</span> {getOppositeSelectionsText()}</div>
              <div><span className="text-[#00e701] font-semibold">{t('betting.byMatchingYouBetFor')}:</span> {getOutcomeName(outcome)}</div>
            </div>
          </div>
        </div>

        {betsToShow.length > 0 && (
          <div className="flex items-center gap-2">
            <ArrowUpDown className="h-4 w-4 text-gray-400" />
            <Select value={sortBy} onValueChange={(value) => setSortBy(value as SortOption)}>
              <SelectTrigger className="w-[200px] h-9 bg-[#0a0e14] border-[#2a3142] text-sm"><SelectValue /></SelectTrigger>
              <SelectContent className="bg-[#1a1f2e] border-[#2a3142]">
                <SelectItem value="best-odds" className="text-sm">🎯 {t('betting.bestOdds')}</SelectItem>
                <SelectItem value="highest-stake" className="text-sm">💰 {t('betting.highestStake')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}

        {betsToShow.length === 0 ? (
          <div className="text-center py-8 text-gray-400">
            <p className="text-sm">{t('betting.noOpposingBets')}</p>
            <p className="text-xs mt-2 text-gray-500">{t('betting.createYourOwnBet')}</p>
          </div>
        ) : (
          <div className="space-y-3 max-h-[400px] overflow-y-auto pr-1">
            {sortedBets.map((bet) => {
              const availableStake = bet.remainingMicro !== undefined ? bet.remainingMicro : bet.stakeMicro;
              const currentAmount = selectedAmounts[bet.id] || availableStake;
              
              // Lógica de compatibilidad para visualización
              const isMyBet = bet.userId === user?.uid;
              
              // Lógica de compatibilidad actualizada para Cross-Matching
              const isDirectMatch = (bet.side !== side) && (bet.selection === outcome);
              const isCrossMatch = side === 'back' && bet.selection !== outcome && bet.side === 'back';
              
              const canMatch = !isMyBet && (isDirectMatch || isCrossMatch);

              // Calcular Liability y Potential Win
              // Si es Direct Match (Lay vs Back):
              //   - Si encuentro LAY, yo soy BACK. Riesgo = Stake.
              //   - Si encuentro BACK, yo soy LAY. Riesgo = Stake * (Odds - 1).
              
              // Si es Cross Match (Back vs Back en diferente selección):
              //   - Yo soy BACK Home. Encuentro BACK Away.
              //   - Al aceptar, yo estoy LAYING Away.
              //   - Riesgo = Stake * (Odds - 1).
              
              const isLayBet = bet.side === 'lay' || bet.side === 'LAY';
              
              // Si la apuesta encontrada es LAY, mi riesgo es solo el Stake.
              // Si la apuesta encontrada es BACK (ya sea Direct o Cross), mi riesgo es la Responsabilidad.
              const liabilityMicro = isLayBet 
                  ? currentAmount 
                  : Math.round(currentAmount * (bet.odds - 1));
                  
              const potentialWinMicro = isLayBet
                  ? Math.round(currentAmount * (bet.odds - 1))
                  : currentAmount;
              
              return (
                <Card key={bet.id} className={`border-[#2a3142] p-4 ${canMatch ? 'bg-[#0a0e14]' : 'bg-[#0a0e14]/50 opacity-70'}`}>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between pb-2 border-b border-[#2a3142]/50">
                      <div className="flex items-center gap-2">
                        <div className="text-sm font-bold text-white">
                          {bet.side === 'lay' ? t('betting.lay') : t('betting.back')}
                        </div>
                        {!canMatch && (
                           <Badge variant="secondary" className="text-[10px] h-5 bg-gray-700 text-gray-300">
                             {isMyBet ? t('betting.yourBetLabel') : t('betting.notCompatible')}
                           </Badge>
                        )}
                        {isCrossMatch && (
                           <Badge variant="secondary" className="text-[10px] h-5 bg-purple-900 text-purple-300 border-purple-700">
                             CROSS-MATCH
                           </Badge>
                        )}
                      </div>
                      <Badge variant="outline" className="border-[#00e701] text-[#00e701]">
                        {bet.odds.toFixed(2)}x
                      </Badge>
                    </div>

                    <div className="text-sm text-gray-300">
                      {t('betting.userBets')} <span className="font-bold text-white">{formatMicroUsdt(availableStake)} {currencyLabel}</span> 
                      {isLayBet ? ' EN CONTRA de ' : ` ${t('betting.that')} `}
                      <span className="font-bold text-blue-400">{getOutcomeName(bet.selection)}</span> 
                      {isLayBet ? '' : ` ${t('betting.wins')}`}
                    </div>

                    <div className="bg-green-900/20 border border-green-900/30 rounded p-2 flex items-start gap-2">
                      <CheckCircle2 className="h-4 w-4 text-green-400 mt-0.5 flex-shrink-0" />
                      <div className="text-xs text-green-300">
                        <span className="font-bold">{t('betting.byAcceptingYouWinIf')}</span> 
                        {isLayBet 
                            ? ` ${getOutcomeName(bet.selection)} ${t('betting.wins')}`
                            : ` ${getOpponentLosingConditionText(bet.selection)}`
                        }
                      </div>
                    </div>

                    {/* Partial Fill UI */}
                    {bet.allowPartial && (
                      <div className="py-2 px-1">
                        {(() => {
                           const originalStake = bet.stakeMicro;
                           const isSmallRemnant = availableStake <= (originalStake * 0.20);
                           const isBelowThreshold = availableStake < 20000000; // 20 USDT
                           const forceFullFill = isSmallRemnant && isBelowThreshold;

                           return (
                             <>
                                <div className="flex justify-between text-xs text-gray-400 mb-2">
                                  <span>{t('betting.amountToMatch')}: <span className="text-white font-bold">{formatMicroUsdt(currentAmount)} {currencyLabel}</span></span>
                                  <span>{Math.round((currentAmount / availableStake) * 100)}%</span>
                                </div>
                                
                                {forceFullFill ? (
                                   <div className="text-xs text-amber-400 mb-3 bg-amber-900/20 p-2 rounded border border-amber-900/50 text-center">
                                      ⚠️ {t('betting.forceFullFill')}
                                   </div>
                                ) : (
                                  <Slider
                                    value={[currentAmount]}
                                    min={Math.max(Math.round(availableStake * 0.20), 500000)} 
                                    max={availableStake}
                                    step={100000} 
                                    onValueChange={(vals) => {
                                      let newVal = vals[0];
                                      const minVal = Math.max(Math.round(availableStake * 0.20), 500000);
                                      if (newVal < minVal) newVal = minVal; // Enforce min strictly

                                      const percentage = (newVal / availableStake) * 100;
                                      if (percentage > 80) newVal = availableStake;
                                      setSelectedAmounts(prev => ({...prev, [bet.id]: newVal}));
                                    }}
                                    className="mb-3"
                                  />
                                )}

                                <div className="flex gap-2 justify-between">
                                  {[20, 25, 50, 75, 100].map(pct => {
                                      const amount = Math.round(availableStake * (pct/100));
                                      const min = Math.max(Math.round(availableStake * 0.20), 500000);
                                      // Si forceFullFill es true, solo habilitar 100%
                                      // Si no, aplicar lógica normal
                                      const isAllowed = forceFullFill 
                                          ? pct === 100 
                                          : (amount >= min || amount === availableStake);
                                      
                                      return (
                                      <Button 
                                        key={pct} 
                                        variant="outline" 
                                        size="sm" 
                                        disabled={!isAllowed}
                                        className={`text-xs h-6 px-2 ${Math.round((currentAmount / availableStake) * 100) === pct ? 'bg-blue-600 text-white border-blue-500' : 'bg-[#1a1f2e] border-[#2a3142]'} ${!isAllowed ? 'opacity-50' : ''}`}
                                        onClick={() => isAllowed && setSelectedAmounts(prev => ({...prev, [bet.id]: amount}))}
                                      >
                                        {pct}%
                                      </Button>
                                  )})}
                                </div>
                             </>
                           );
                        })()}
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-3 bg-[#1a1f2e] p-2 rounded border border-[#2a3142]">
                      <div>
                        <div className="text-xs text-gray-400 mb-1">{t('betting.yourRisk')}</div>
                        <div className="text-sm font-bold text-red-400">{formatMicroUsdt(liabilityMicro)} {currencyLabel}</div>
                      </div>
                      <div>
                        <div className="text-xs text-gray-400 mb-1">{t('betting.toWin')}</div>
                        <div className="text-sm font-bold text-[#00e701]">{formatMicroUsdt(potentialWinMicro)} {currencyLabel}</div>
                      </div>
                    </div>

                    <Button 
                      onClick={() => handleMatch(bet)} 
                      disabled={!user || matching === bet.id || !canMatch} 
                      className={`w-full font-bold mt-2 ${canMatch ? 'bg-green-600 hover:bg-green-700 text-white' : 'bg-gray-700 text-gray-400 cursor-not-allowed'}`}
                      size="sm"
                    >
                      {matching === bet.id ? (
                        <><Loader2 className="mr-2 h-4 w-4 animate-spin" />{t('betting.processing')}</>
                      ) : !canMatch ? (
                        isMyBet ? t('betting.yourBetLabel') : t('betting.notCompatible')
                      ) : (
                        `✅ ${t('betting.acceptBet')} (${formatMicroUsdt(currentAmount)} ${currencyLabel})`
                      )}
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}

        {/* DEBUG SECTION */}
        <div className="mt-4 pt-4 border-t border-[#2a3142]">
          <Button 
            variant="ghost" 
            size="sm" 
            onClick={() => setShowDebug(!showDebug)}
            className="w-full text-xs text-gray-500 hover:text-white"
          >
            <Bug className="h-3 w-3 mr-2" />
            {showDebug ? 'Ocultar Debug' : 'Ver Todas las Apuestas (Debug)'}
          </Button>
          
          {showDebug && (
            <div className="mt-2 space-y-2">
              <div className="text-xs text-gray-400 mb-2">
                Mostrando TODAS las apuestas abiertas para este evento ({debugBets.length}):
              </div>
              {debugBets.map(bet => (
                <div key={bet.id} className="bg-black/30 p-2 rounded text-xs font-mono border border-gray-800">
                  <div className="flex justify-between">
                    <span className={bet.side === 'back' ? 'text-blue-400' : 'text-pink-400'}>
                      {bet.side === 'lay' ? t('betting.lay') : t('betting.back')}
                    </span>
                    <span className="text-white">{bet.selection}</span>
                    <span className="text-[#00e701]">{bet.odds}x</span>
                  </div>
                  <div className="text-gray-500 mt-1">
                    ID: {bet.id.substring(0, 6)}... | User: {bet.userId === user?.uid ? 'YO' : 'OTRO'}
                  </div>
                  <div className="text-gray-500">
                    Stake: {formatMicroUsdt(bet.stakeMicro)} | Mode: {bet.mode}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}













