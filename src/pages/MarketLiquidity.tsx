import { useState, useEffect } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Loader2, ArrowLeft, Filter, ArrowUpDown, CheckCircle2, ArrowUp, ArrowDown, Bug } from 'lucide-react';
import { MOCK_EVENTS, SportEvent } from '@/lib/mock-data';
import { Bet, subscribeToAllEventBets } from '@/lib/betting-matching';
import { acceptBet } from '@/lib/betting-service';
import { formatMicroUsdt } from '@/lib/betting-firestore';
import { useAuth } from '@/contexts/AuthContext';
import { useWallet } from '@/lib/store';
import { useLanguage } from '@/contexts/LanguageContext';
import { useEventLiquidity } from '@/hooks/useEventLiquidity';
import { toast } from 'sonner';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';

type SortField = 'odds' | 'stake' | 'risk' | 'profit';
type SortDirection = 'asc' | 'desc';

export default function MarketLiquidity() {
  const { eventId, outcome } = useParams<{ eventId: string; outcome: 'home' | 'draw' | 'away' }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { mode } = useWallet();
  const { t, language } = useLanguage();

  const [event, setEvent] = useState<SportEvent | null>(null);
  const [eventLoading, setEventLoading] = useState(true);
  const [matching, setMatching] = useState<string | null>(null);

  const [sortField, setSortField] = useState<SortField>('odds');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [limitCount, setLimitCount] = useState(20);

  const [minStake, setMinStake] = useState<string>('');
  const [maxStake, setMaxStake] = useState<string>('');
  const [fillType, setFillType] = useState<'all' | 'partial' | 'simple'>('all');
  const [userBalance, setUserBalance] = useState(0);
  const [selectedAmounts, setSelectedAmounts] = useState<Record<string, number>>({});
  
  // Estado para Back/Lay (Mi intención)
  const [side, setSide] = useState<'back' | 'lay'>('back');
  
  // Estado para todas las apuestas (sin filtrar)
  const [allBets, setAllBets] = useState<Bet[]>([]);
  const [loading, setLoading] = useState(true);

  const isRealMode = mode === 'real';
  const currencyLabel = isRealMode ? 'USDT' : 'vUSDT';

  // Suscribirse a TODAS las apuestas
  useEffect(() => {
    if (!eventId) return;
    setLoading(true);
    const unsubscribe = subscribeToAllEventBets(eventId, mode, (bets) => {
      setAllBets(bets);
      setLoading(false);
    });
    return () => unsubscribe();
  }, [eventId, mode]);

  // Filtrar apuestas según la lógica de MiniMarket
  const bets = allBets.filter(bet => {
    if (!outcome) return false;
    
    // Lógica de compatibilidad para visualización
    const isMyBet = bet.userId === user?.uid;
    
    // Lógica de compatibilidad actualizada para Cross-Matching
    const isDirectMatch = (bet.side !== side) && (bet.selection === outcome);
    const isCrossMatch = side === 'back' && bet.selection !== outcome && bet.side === 'back';
    
    // En MarketLiquidity mostramos las que son compatibles (INCLUYENDO las mías para visibilidad)
    // El usuario verá que son suyas porque el botón estará deshabilitado.
    return (isDirectMatch || isCrossMatch);
  });

  // Redirigir si no hay usuario
  useEffect(() => {
    if (!loading && !user) {
      toast.error(t('auth.loginRequired'), {
        description: t('auth.loginToViewBets')
      });
      navigate('/');
    }
  }, [user, loading, navigate, t]);

  // Load Event
  useEffect(() => {
    const loadEvent = async () => {
      setEventLoading(true);
      if (!eventId) {
        setEventLoading(false);
        return;
      }

      // 0. Try Location State
      if (location.state?.event) {
        setEvent(location.state.event);
        setEventLoading(false);
        return;
      }

      // 1. Try Mock Data
      const foundEvent = MOCK_EVENTS.find(e => e.id === eventId);
      if (foundEvent) {
        setEvent(foundEvent);
        setEventLoading(false);
        return;
      }

      // 2. Try Firestore
      try {
        const eventRef = doc(db, 'events', eventId);
        const eventDoc = await getDoc(eventRef);
        if (eventDoc.exists()) {
          setEvent({ id: eventDoc.id, ...eventDoc.data() } as SportEvent);
        }
      } catch (error) {
        console.error('Error loading event from Firestore:', error);
      } finally {
        setEventLoading(false);
      }
    };
    loadEvent();
  }, [eventId]);

  // Load Balance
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
        console.error('Error loading balance:', error);
      }
    };
    loadUserBalance();
  }, [user, isRealMode]);

  

  const handleMatch = async (betToMatch: Bet) => {
    if (!user) {
      toast.error(t('betting.loginToPlaceBet'));
      return;
    }
    
    const availableStake = betToMatch.remainingMicro !== undefined ? betToMatch.remainingMicro : betToMatch.stakeMicro;
    const amountToMatch = selectedAmounts[betToMatch.id] || availableStake;
    const liabilityMicro = Math.round(amountToMatch * (betToMatch.odds - 1));
    
    if (userBalance * 1_000000 < liabilityMicro) {
      toast.error(t('betting.insufficientBalanceError'), {
        description: `${t('betting.youNeed', { amount: formatMicroUsdt(liabilityMicro), currency: currencyLabel })}`
      });
      return;
    }

    setMatching(betToMatch.id);
    try {
      const modeToSend = betToMatch.mode; 
      const result = await acceptBet(betToMatch.id, modeToSend, amountToMatch);
      
      if (result.success) {
        toast.success(t('betting.betMatched'));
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
    if (!event) return selection;
    if (selection === 'home') return event.homeTeam;
    if (selection === 'away') return event.awayTeam;
    return t('events.draw');
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('desc');
    }
  };

  const filteredAndSortedBets = [...bets]
    .filter(bet => {
      const stake = (bet.remainingMicro !== undefined ? bet.remainingMicro : bet.stakeMicro) / 1_000000;
      
      if (minStake && stake < parseFloat(minStake)) return false;
      if (maxStake && stake > parseFloat(maxStake)) return false;

      if (fillType === 'partial' && !bet.allowPartial) return false;
      if (fillType === 'simple' && bet.allowPartial) return false;

      return true;
    })
    .sort((a, b) => {
      let valA = 0;
      let valB = 0;

      switch (sortField) {
        case 'odds':
          valA = a.odds;
          valB = b.odds;
          break;
        case 'stake':
        case 'profit': // Profit is same as stake
          valA = a.stakeMicro;
          valB = b.stakeMicro;
          break;
        case 'risk':
          // Si la apuesta es LAY, mi riesgo es Stake. Si es BACK, mi riesgo es Liability.
          const isLayA = a.side === 'lay' || a.side === 'LAY';
          const isLayB = b.side === 'lay' || b.side === 'LAY';
          valA = isLayA ? a.stakeMicro : a.stakeMicro * (a.odds - 1);
          valB = isLayB ? b.stakeMicro : b.stakeMicro * (b.odds - 1);
          break;
      }

      if (valA < valB) return sortDirection === 'asc' ? -1 : 1;
      if (valA > valB) return sortDirection === 'asc' ? 1 : -1;
      return 0;
    });

  const getSelectValue = () => {
    if (sortField === 'odds' && sortDirection === 'desc') return 'best-odds';
    if (sortField === 'stake' && sortDirection === 'desc') return 'highest-stake';
    if (sortField === 'stake' && sortDirection === 'asc') return 'lowest-stake';
    return '';
  };

  if (!event && !eventLoading) {
    return (
      <div className="p-8 text-center">
        <h2 className="text-xl font-bold text-white">
          {t('marketLiquidity.eventNotFound')}
        </h2>
        <Button onClick={() => navigate('/')} className="mt-4">
          {t('marketLiquidity.goHome')}
        </Button>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-4 max-w-6xl space-y-6">
      <Button 
        variant="ghost" 
        className="text-gray-400 hover:text-white pl-0"
        onClick={() => navigate('/')}
      >
        <ArrowLeft className="mr-2 h-4 w-4" />
        {t('common.back')}
      </Button>

      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div className="w-full md:w-auto">
          <div className="flex items-center gap-3 mb-1 w-full">
            {event ? (
              <div className="flex items-center justify-start gap-2 w-full">
                <h1 className={`text-2xl font-bold text-white flex-1 text-right leading-tight ${(event.sport?.toLowerCase().includes('basketball') || event.sport?.toLowerCase().includes('american')) ? 'whitespace-nowrap truncate' : ''}`}>
                  {event.homeTeam}
                </h1>
                <span className="text-gray-500 text-lg shrink-0 px-2">vs</span>
                <h1 className={`text-2xl font-bold text-white flex-1 text-left leading-tight ${(event.sport?.toLowerCase().includes('basketball') || event.sport?.toLowerCase().includes('american')) ? 'whitespace-nowrap truncate' : ''}`}>
                  {event.awayTeam}
                </h1>
              </div>
            ) : (
              <h1 className="text-2xl font-bold text-white">{t('common.loading')}</h1>
            )}
          </div>
            
            {/* Selector de Mercado */}
            <div className="flex items-center gap-2 bg-[#1a1f2e] px-3 py-1.5 rounded-md border border-[#00e701]/30">
               <span className="text-xs text-gray-400 uppercase font-bold">
                 {language === 'es' ? 'Mercado:' : 'Market:'}
               </span>
               <Select value={outcome} onValueChange={(val) => navigate(`/market/${eventId}/${val}`)}>
                 <SelectTrigger className="h-6 border-0 p-0 text-[#00e701] bg-transparent font-bold text-sm w-auto gap-1 focus:ring-0 hover:text-[#00c001]">
                   <SelectValue />
                 </SelectTrigger>
                 <SelectContent className="bg-[#1a1f2e] border-[#2a3142]">
                   <SelectItem value="home" className="text-white focus:bg-[#2a3142] focus:text-[#00e701] cursor-pointer">
                     {event?.homeTeam || 'Home'}
                   </SelectItem>
                   <SelectItem value="draw" className="text-white focus:bg-[#2a3142] focus:text-[#00e701] cursor-pointer">
                     {t('events.draw')}
                   </SelectItem>
                   <SelectItem value="away" className="text-white focus:bg-[#2a3142] focus:text-[#00e701] cursor-pointer">
                     {event?.awayTeam || 'Away'}
                   </SelectItem>
                 </SelectContent>
               </Select>
            </div>

          <p className="text-gray-400 mt-1">
            {t('betting.availableBetsFor')}: <span className="text-white font-semibold">{outcome && getOutcomeName(outcome)}</span>
          </p>
          
          {/* Back/Lay Toggle */}
          <div className="flex gap-2 mt-4 mb-2">
            <button
              onClick={() => setSide('back')}
              className={`px-4 py-2 rounded font-bold transition-all ${
                side === 'back'
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#0f1419] border border-[#2a3142] text-gray-400'
              }`}
            >
              {t('betting.back')}
            </button>
            <button
              onClick={() => setSide('lay')}
              className={`px-4 py-2 rounded font-bold transition-all ${
                side === 'lay'
                  ? 'bg-pink-600 text-white'
                  : 'bg-[#0f1419] border border-[#2a3142] text-gray-400'
              }`}
            >
              {t('betting.lay')}
            </button>
          </div>

          <p className={`text-xs mt-1 font-medium ${side === 'back' ? 'text-blue-400' : 'text-pink-400'}`}>
            ⚠️ {language === 'es' 
                ? `AL ACEPTAR APUESTA JUGARÍAS ${side === 'back' ? 'A FAVOR DE' : 'EN CONTRA DE'}` 
                : `BY ACCEPTING BET YOU WOULD PLAY ${side === 'back' ? 'BACKING' : 'LAYING'}`} {outcome && getOutcomeName(outcome).toUpperCase()}
          </p>
        </div>
        <div className="flex items-center gap-4">
           <div className="text-right">
              <p className="text-xs text-gray-400">{t('wallet.balance')}</p>
              <p className="text-lg font-bold text-[#00e701]">{userBalance.toFixed(2)} {currencyLabel}</p>
           </div>
        </div>
      </div>

      <Card className="bg-[#1a1f2e] border-[#2a3142]">
        <CardHeader className="pb-3 border-b border-[#2a3142]">
          <div className="flex flex-col md:flex-row gap-4 justify-between items-center">
            <CardTitle className="text-lg font-medium text-white flex items-center gap-2">
              <ArrowUpDown className="h-5 w-5 text-[#00e701]" />
              {t('marketLiquidity.orderBook')} ({filteredAndSortedBets.length})
            </CardTitle>
            
            <div className="flex items-center gap-3 w-full md:w-auto flex-wrap">
              <div className="relative w-32">
                <Filter className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
                <Input
                  placeholder="Min"
                  type="number"
                  value={minStake}
                  onChange={(e) => setMinStake(e.target.value)}
                  className="pl-9 bg-[#0a0e14] border-[#2a3142] h-9 text-xs"
                />
              </div>
              <div className="relative w-32">
                <Filter className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
                <Input
                  placeholder="Max"
                  type="number"
                  value={maxStake}
                  onChange={(e) => setMaxStake(e.target.value)}
                  className="pl-9 bg-[#0a0e14] border-[#2a3142] h-9 text-xs"
                />
              </div>

              <Select value={fillType} onValueChange={(val: any) => setFillType(val)}>
                <SelectTrigger className="w-[130px] h-9 bg-[#0a0e14] border-[#2a3142]">
                  <SelectValue placeholder="Type" />
                </SelectTrigger>
                <SelectContent className="bg-[#1a1f2e] border-[#2a3142]">
                  <SelectItem value="all">{t('common.all')}</SelectItem>
                  <SelectItem value="partial">{t('common.partial')}</SelectItem>
                  <SelectItem value="simple">{t('common.complete')}</SelectItem>
                </SelectContent>
              </Select>
              
              <Select 
                value={getSelectValue()} 
                onValueChange={(value) => {
                  if (value === 'best-odds') { setSortField('odds'); setSortDirection('desc'); }
                  if (value === 'highest-stake') { setSortField('stake'); setSortDirection('desc'); }
                  if (value === 'lowest-stake') { setSortField('stake'); setSortDirection('asc'); }
                }}
              >
                <SelectTrigger className="w-[180px] h-9 bg-[#0a0e14] border-[#2a3142]">
                  <SelectValue placeholder={t('marketLiquidity.sortBy')} />
                </SelectTrigger>
                <SelectContent className="bg-[#1a1f2e] border-[#2a3142]">
                  <SelectItem value="best-odds">🎯 {t('betting.bestOdds')}</SelectItem>
                  <SelectItem value="highest-stake">💰 {t('betting.highestStake')}</SelectItem>
                  <SelectItem value="lowest-stake">📉 {t('marketLiquidity.lowestStake')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-[#00e701]" />
            </div>
          ) : filteredAndSortedBets.length === 0 ? (
            <div className="text-center py-12 text-gray-400">
              <p>{t('betting.noBetsAvailable')}</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="bg-[#0a0e14]">
                  <TableRow className="border-[#2a3142] hover:bg-[#0a0e14]">
                    <TableHead 
                      className="text-gray-400 cursor-pointer hover:text-white transition-colors"
                      onClick={() => handleSort('odds')}
                    >
                      <div className="flex items-center gap-1">
                        {t('betting.odds')}
                        {sortField === 'odds' && (sortDirection === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                      </div>
                    </TableHead>
                    <TableHead 
                      className="text-gray-400 cursor-pointer hover:text-white transition-colors"
                      onClick={() => handleSort('stake')}
                    >
                      <div className="flex items-center gap-1">
                        {t('betting.stake')} ({currencyLabel})
                        {sortField === 'stake' && (sortDirection === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                      </div>
                    </TableHead>
                    <TableHead 
                      className="text-gray-400 cursor-pointer hover:text-white transition-colors"
                      onClick={() => handleSort('risk')}
                    >
                      <div className="flex items-center gap-1">
                        {t('marketLiquidity.yourRisk')}
                        {sortField === 'risk' && (sortDirection === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                      </div>
                    </TableHead>
                    <TableHead 
                      className="text-gray-400 cursor-pointer hover:text-white transition-colors"
                      onClick={() => handleSort('profit')}
                    >
                      <div className="flex items-center gap-1">
                        {t('marketLiquidity.yourProfit')}
                        {sortField === 'profit' && (sortDirection === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                      </div>
                    </TableHead>
                    <TableHead className="text-right text-gray-400">{t('marketLiquidity.action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredAndSortedBets.map((bet) => {
                    const availableStake = bet.remainingMicro !== undefined ? bet.remainingMicro : bet.stakeMicro;
                    const currentAmount = selectedAmounts[bet.id] || availableStake;
                    
                    // Calcular Liability y Potential Win según el lado de la apuesta encontrada
                    const isLayBet = bet.side === 'lay' || bet.side === 'LAY';
                    
                    // Si la apuesta encontrada es LAY, mi riesgo es solo el Stake.
                    // Si la apuesta encontrada es BACK, mi riesgo es la Responsabilidad.
                    const liabilityMicro = isLayBet 
                        ? currentAmount 
                        : Math.round(currentAmount * (bet.odds - 1));
                        
                    const potentialWinMicro = isLayBet
                        ? Math.round(currentAmount * (bet.odds - 1))
                        : currentAmount;
                    
                    return (
                      <TableRow key={bet.id} className="border-[#2a3142] hover:bg-[#252b3b]">
                        <TableCell className="font-bold text-[#00e701] text-lg">
                          {bet.odds.toFixed(2)}
                          <div className="text-[10px] font-normal text-gray-400">
                            {bet.side === 'lay' ? t('betting.lay') : t('betting.back')} {getOutcomeName(bet.selection)}
                          </div>
                        </TableCell>
                        <TableCell className="font-medium text-white">
                          <div className="flex flex-col gap-1">
                            <span>{formatMicroUsdt(availableStake)}</span>
                            {bet.allowPartial && (
                                <div className="w-48 pt-2">
                                    <div className="flex justify-between text-[10px] text-gray-400 mb-1">
                                        <span>Match: {formatMicroUsdt(currentAmount)}</span>
                                        <span>{Math.round((currentAmount / availableStake) * 100)}%</span>
                                    </div>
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
                                            if (percentage > 80) {
                                                newVal = availableStake;
                                            }
                                            setSelectedAmounts(prev => ({...prev, [bet.id]: newVal}));
                                        }}
                                        className="mb-2"
                                    />
                                </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-red-400">
                          {formatMicroUsdt(liabilityMicro)}
                        </TableCell>
                        <TableCell className="text-[#00e701]">
                          {formatMicroUsdt(potentialWinMicro)}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            onClick={() => handleMatch(bet)}
                            disabled={!user || matching === bet.id || bet.userId === user?.uid}
                            className={`font-bold min-w-[100px] ${bet.userId === user?.uid ? 'bg-gray-700 text-gray-400 cursor-not-allowed' : 'bg-green-600 hover:bg-green-700 text-white'}`}
                          >
                            {matching === bet.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : bet.userId === user?.uid ? (
                              t('betting.yourBetLabel')
                            ) : (
                              <>
                                <CheckCircle2 className="mr-1 h-4 w-4" />
                                {t('marketLiquidity.accept')}
                              </>
                            )}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          
          {/* Botón Cargar Más */}
          {bets.length >= limitCount && (
            <div className="p-4 text-center border-t border-[#2a3142]">
              <Button 
                variant="ghost" 
                className="text-[#00e701] hover:text-[#00c001] hover:bg-[#00e701]/10"
                onClick={() => setLimitCount(prev => prev + 20)}
                disabled={loading}
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <ArrowDown className="h-4 w-4 mr-2" />}
                {t('common.loadMoreSimple')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

