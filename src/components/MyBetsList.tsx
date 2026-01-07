import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { getUserBets, cancelBet } from '@/lib/betting-matching';
import { getEventInfo } from '@/lib/events-service';
import { getPublicUserProfile } from '@/lib/auth-service';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Progress } from '@/components/ui/progress';
import { Loader2, X, CheckCircle2, Clock, XCircle, ArrowUpDown, AlertCircle, TrendingUp, Trophy, Target, TrendingDown, Percent, PlayCircle, User as UserIcon } from 'lucide-react';
import { toast } from 'sonner';
import { formatMicroUsdt } from '@/lib/betting-firestore';
import { useWallet } from '@/lib/store';
import { Timestamp } from 'firebase/firestore';
import { COMMISSION_RATE } from '@/lib/constants';
import { LiveScoreBadge } from '@/components/LiveScoreBadge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { normalizeTimestamp } from '@/lib/utils';

interface Bet {
  id: string;
  readableId?: string; // ID legible para el usuario
  userId: string;
  eventId: string;
  selection: 'home' | 'draw' | 'away';
  side: 'back' | 'lay';
  odds: number;
  stakeMicro: number;
  liabilityMicro: number;
  filledMicro?: number;
  filledStakeMicro?: number;
  remainingMicro?: number;
  mode: 'real' | 'virtual';
  status: 'open' | 'matched' | 'cancelled' | 'settled' | 'unmatched';
  result?: 'won' | 'lost';
  profitMicro?: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  matchedWith?: string;
  matchedAt?: Timestamp;
  settledAt?: Timestamp;
  unmatchedAt?: Timestamp;
  rivalNickname?: string; // Apodo del rival
  eventInfo?: {
    homeTeam: string;
    awayTeam: string;
    category: string;
    sport: string;
    league?: string;
    startTime: Timestamp;
    liveScore?: { home: string; away: string };
    status?: 'upcoming' | 'live' | 'finished';
  };
}

type SortOption = 'date_desc' | 'date_asc' | 'stake' | 'odds' | 'profit' | 'status';
type ModeFilter = 'all' | 'real' | 'virtual';

interface MyBetsListProps {
  showHeader?: boolean;
  compact?: boolean;
}

export function MyBetsList({ showHeader = true, compact = false }: MyBetsListProps) {
  const { user } = useAuth();
  const { mode } = useWallet();
  const { t, language } = useLanguage();
  const [bets, setBets] = useState<Bet[]>([]);
  const [loading, setLoading] = useState(true);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('date_desc');

  const isRealMode = mode === 'real';

  useEffect(() => {
    if (user) {
      loadBets();
    }
  }, [user, modeFilter]);

  const loadBets = async () => {
    if (!user) return;
    
    setLoading(true);
    try {
      const filterMode = modeFilter === 'all' ? undefined : modeFilter;
      // Cast to local Bet type which includes optional eventInfo
      const userBets = (await getUserBets(user.uid, filterMode)) as unknown as Bet[];
      
      // 🆕 FETCH RIVAL NICKNAMES
      const rivalIds = new Set<string>();
      userBets.forEach(bet => {
        if (bet.status === 'matched' || bet.status === 'settled') {
          // Si soy el creador, el rival es matchedWith
          if (bet.userId === user.uid && bet.matchedWith) {
            rivalIds.add(bet.matchedWith);
          } 
          // Si soy el taker (matchedWith == me), el rival es userId (creador)
          else if (bet.matchedWith === user.uid) {
            rivalIds.add(bet.userId);
          }
        }
      });

      if (rivalIds.size > 0) {
        const rivalMap = new Map<string, string>();
        
        // Fetch en paralelo
        await Promise.all(Array.from(rivalIds).map(async (uid) => {
          const profile = await getPublicUserProfile(uid);
          if (profile) {
            rivalMap.set(uid, profile.nickname);
          }
        }));

        // Asignar apodos
        userBets.forEach(bet => {
          let rivalId = null;
          if (bet.userId === user.uid && bet.matchedWith) rivalId = bet.matchedWith;
          else if (bet.matchedWith === user.uid) rivalId = bet.userId;

          if (rivalId && rivalMap.has(rivalId)) {
            bet.rivalNickname = rivalMap.get(rivalId);
          }
        });
      }
      
      // 🔍 Cargar información actualizada de eventos para TODAS las apuestas (para tener status y score fresco)
      const eventIds = [...new Set(userBets.map(bet => bet.eventId))];
      
      if (eventIds.length > 0) {
        // Cargar información de eventos en paralelo
        const eventInfoPromises = eventIds.map(async (eventId) => {
          const eventInfo = await getEventInfo(eventId);
          return { eventId, eventInfo };
        });
        
        const eventInfoResults = await Promise.all(eventInfoPromises);
        const eventInfoMap = new Map(
          eventInfoResults
            .filter(result => result.eventInfo !== null)
            .map(result => [result.eventId, result.eventInfo!])
        );
        
        // Actualizar apuestas con la información de eventos encontrada
        userBets.forEach(bet => {
          if (eventInfoMap.has(bet.eventId)) {
            const eventInfo = eventInfoMap.get(bet.eventId)!;
            bet.eventInfo = {
              homeTeam: eventInfo.homeTeam,
              awayTeam: eventInfo.awayTeam,
              category: eventInfo.category || 'Otros',
              sport: eventInfo.category || eventInfo.sport || 'soccer',
              league: eventInfo.league,
              startTime: Timestamp.fromDate(eventInfo.startTime),
              liveScore: eventInfo.liveScore,
              status: eventInfo.status,
            };
          }

          // 🛠️ CORRECCIÓN: Calcular resultado si falta, usando el marcador en vivo/final
          if (bet.status === 'settled' && !bet.result && bet.eventInfo?.liveScore) {
            const { home, away } = bet.eventInfo.liveScore;
            // Asegurar que tenemos scores válidos
            if (home !== undefined && away !== undefined && home !== '' && away !== '') {
              const h = parseInt(home);
              const a = parseInt(away);
              
              let winner = 'draw';
              if (h > a) winner = 'home';
              if (a > h) winner = 'away';
              
              const selection = (bet.selection || '').toLowerCase();
              const side = (bet.side || 'back').toLowerCase();
              
              let calculatedResult: 'won' | 'lost' = 'lost';
              
              if (side === 'back') {
                calculatedResult = selection === winner ? 'won' : 'lost';
              } else {
                // Lay gana si la selección NO es el ganador
                calculatedResult = selection !== winner ? 'won' : 'lost';
              }
              
              bet.result = calculatedResult;
              
              // Calcular profit estimado si falta
              if (bet.profitMicro === undefined) {
                const filled = Number(bet.filledMicro || bet.stakeMicro || 0);
                const odds = Number(bet.odds || 0);
                const COMMISSION = 0.09;
                
                if (calculatedResult === 'won') {
                  if (side === 'back') {
                    const gross = filled * (odds - 1);
                    bet.profitMicro = Math.round(gross * (1 - COMMISSION));
                  } else {
                    bet.profitMicro = Math.round(filled * (1 - COMMISSION));
                  }
                } else {
                  if (side === 'back') {
                    bet.profitMicro = -filled;
                  } else {
                    bet.profitMicro = -Math.round(filled * (odds - 1));
                  }
                }
              }
            }
          }
        });
      }
      
      setBets(userBets);
    } catch (error) {
      console.error('Error cargando apuestas:', error);
      toast.error(t('betting.betError'));
    } finally {
      setLoading(false);
    }
  };

  const handleCancelBet = async (betId: string) => {
    setCancelling(betId);
    try {
      const result = await cancelBet(betId);
      
      if (result.success) {
        toast.success(t('betting.betCancelled'));
        loadBets();
      } else {
        toast.error(result.error || t('betting.cancelError'));
      }
    } catch (error) {
      console.error('Error:', error);
      toast.error(t('errors.generic'));
    } finally {
      setCancelling(null);
    }
  };

  const sortBets = (betsToSort: Bet[]): Bet[] => {
    const sorted = [...betsToSort];
    
    switch (sortBy) {
      case 'date_desc':
        return sorted.sort((a, b) => normalizeTimestamp(b.createdAt).getTime() - normalizeTimestamp(a.createdAt).getTime());
      case 'date_asc':
        return sorted.sort((a, b) => normalizeTimestamp(a.createdAt).getTime() - normalizeTimestamp(b.createdAt).getTime());
      case 'stake':
        return sorted.sort((a, b) => b.stakeMicro - a.stakeMicro);
      case 'odds':
        return sorted.sort((a, b) => b.odds - a.odds);
      case 'profit':
        return sorted.sort((a, b) => {
          const profitA = a.profitMicro || 0;
          const profitB = b.profitMicro || 0;
          return profitB - profitA;
        });
      case 'status':
        return sorted.sort((a, b) => {
          const statusPriority: Record<string, number> = {
            'live': 3,
            'upcoming': 2,
            'finished': 1,
            'completed': 1
          };
          const statusA = a.eventInfo?.status ? (statusPriority[a.eventInfo.status] || 0) : 0;
          const statusB = b.eventInfo?.status ? (statusPriority[b.eventInfo.status] || 0) : 0;
          return statusB - statusA;
        });
      default:
        return sorted;
    }
  };

  if (!user) {
    return (
      <div className="min-h-[200px] flex items-center justify-center">
        <Card className="bg-[#1a1f2e] border-[#2a3142] p-8 text-center">
          <p className="text-white text-lg">{t('betting.loginToPlaceBet')}</p>
        </Card>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-[200px] flex items-center justify-center">
        <Loader2 className="h-12 w-12 animate-spin text-[#00e701]" />
      </div>
    );
  }

  // Filtros reorganizados según requerimiento
  // ACTIVAS: 1. Sin match (open), 2. En juego (matched)
  const openBets = sortBets(bets.filter(b => b.status === 'open'));
  const matchedBets = sortBets(bets.filter(b => b.status === 'matched'));
  const activeBets = sortBets([...openBets, ...matchedBets]);

  // FINALIZADAS: 1. Perdidas (settled + lost), 2. Ganadas (settled + won), 3. Canceladas/Sin match (cancelled + unmatched)
  const lostBets = sortBets(bets.filter(b => b.status === 'settled' && b.result === 'lost'));
  const wonBets = sortBets(bets.filter(b => b.status === 'settled' && b.result === 'won'));
  const cancelledBets = sortBets(bets.filter(b => b.status === 'cancelled'));
  const unmatchedBets = sortBets(bets.filter(b => b.status === 'unmatched'));
  const cancelledAndUnmatchedBets = sortBets([...cancelledBets, ...unmatchedBets]);
  const finishedBets = sortBets([...lostBets, ...wonBets, ...cancelledAndUnmatchedBets]);

  const allBets = sortBets(bets);
  const settledBets = sortBets(bets.filter(b => b.status === 'settled'));

  // Calcular estadísticas
  const stats = {
    totalBets: settledBets.length,
    wonBets: settledBets.filter(b => b.result === 'won').length,
    lostBets: settledBets.filter(b => b.result === 'lost').length,
    totalStaked: settledBets.reduce((sum, bet) => {
      const stake = bet.side === 'back' ? bet.stakeMicro : bet.liabilityMicro;
      return sum + stake;
    }, 0) / 1_000000,
    totalProfit: settledBets.reduce((sum, bet) => sum + (bet.profitMicro || 0), 0) / 1_000000,
    winRate: settledBets.length > 0 ? (settledBets.filter(b => b.result === 'won').length / settledBets.length) * 100 : 0,
  };
  
  const roi = stats.totalStaked > 0 ? (stats.totalProfit / stats.totalStaked) * 100 : 0;

  const getStatusBadge = (bet: Bet) => {
    const { status, result } = bet;
    switch (status) {
      case 'open':
        return <Badge className="bg-blue-500 text-[10px] px-1.5 py-0">{language === 'es' ? 'Sin Match' : 'No Match'}</Badge>;
      case 'matched':
        // Check if event is upcoming (more than 2 minutes before start)
        const startTime = bet.eventInfo?.startTime ? normalizeTimestamp(bet.eventInfo.startTime) : null;
        const now = new Date();
        // 2 minutes buffer
        const isUpcoming = startTime && now.getTime() < (startTime.getTime() - 2 * 60 * 1000);

        if (isUpcoming) {
           return <Badge className="bg-yellow-500 text-black text-[10px] px-1.5 py-0">{language === 'es' ? 'Próximo a comenzar' : 'Upcoming'}</Badge>;
        }
        return <Badge className="bg-[#00e701] text-black text-[10px] px-1.5 py-0">{language === 'es' ? 'En Juego' : 'In Play'}</Badge>;
      case 'settled':
        if (result === 'won') {
          return <Badge className="bg-green-500 text-[10px] px-1.5 py-0">{language === 'es' ? 'Ganada' : 'Won'}</Badge>;
        } else if (result === 'lost') {
          return <Badge className="bg-red-500 text-[10px] px-1.5 py-0">{language === 'es' ? 'Perdida' : 'Lost'}</Badge>;
        }
        return <Badge className="bg-gray-500 text-[10px] px-1.5 py-0">{t('betting.settledAt')}</Badge>;
      case 'cancelled':
        return <Badge className="bg-orange-500 text-[10px] px-1.5 py-0">{t('betting.cancelled')}</Badge>;
      case 'unmatched':
        return <Badge className="bg-orange-500 text-[10px] px-1.5 py-0">{language === 'es' ? 'Sin Match' : 'Unmatched'}</Badge>;
      default:
        return <Badge className="text-[10px] px-1.5 py-0">{status}</Badge>;
    }
  };

  const getModeBadge = (betMode: 'real' | 'virtual') => {
    return betMode === 'real' ? (
      <Badge className="bg-green-500 text-white text-[10px] px-1.5 py-0">USDT</Badge>
    ) : (
      <Badge className="bg-blue-500 text-white text-[10px] px-1.5 py-0">vUSDT</Badge>
    );
  };

  const getBetConditions = (bet: Bet) => {
    const homeTeam = bet.eventInfo?.homeTeam || 'Equipo Local';
    const awayTeam = bet.eventInfo?.awayTeam || 'Equipo Visitante';
    const draw = t('events.draw');
    const wins = language === 'es' ? 'gana' : 'wins';
    const or = language === 'es' ? 'o' : 'or';

    const conditions = {
      back: {
        home: { 
          win: `${homeTeam} ${wins}`, 
          lose: `${draw} ${or} ${awayTeam} ${wins}` 
        },
        away: { 
          win: `${awayTeam} ${wins}`, 
          lose: `${draw} ${or} ${homeTeam} ${wins}` 
        },
        draw: { 
          win: `${draw}`, 
          lose: `${homeTeam} ${or} ${awayTeam} ${wins}` 
        }
      },
      lay: {
        home: { 
          win: `${draw} ${or} ${awayTeam} ${wins}`, 
          lose: `${homeTeam} ${wins}` 
        },
        away: { 
          win: `${draw} ${or} ${homeTeam} ${wins}`, 
          lose: `${awayTeam} ${wins}` 
        },
        draw: { 
          win: `${homeTeam} ${or} ${awayTeam} ${wins}`, 
          lose: `${draw}` 
        }
      }
    };

    const sideKey = (bet.side || 'back').toLowerCase();
    const selectionKey = (bet.selection || 'home').toLowerCase();
    
    return {
      win: conditions[sideKey]?.[selectionKey]?.win || 'Condición no definida',
      lose: conditions[sideKey]?.[selectionKey]?.lose || 'Condición no definida'
    };
  };

  const getEventStatusBadge = (betStatus: string, status?: string, startTime?: Timestamp, liveScore?: { home: string; away: string }) => {
    // 0. SUPER PRIORIDAD: Si la apuesta ya está liquidada (settled) O CANCELADA, el evento ya terminó para el usuario.
    if (betStatus === 'settled' || betStatus === 'cancelled' || betStatus === 'unmatched') {
      return <Badge className="bg-gray-600 text-white text-[10px] px-1.5 py-0 border-0">{language === 'es' ? 'FINALIZADO' : 'FINISHED'}</Badge>;
    }

    // 1. Prioridad: Si está finalizado, mostrar FINALIZADO
    if (status === 'finished' || status === 'completed') {
      return <Badge className="bg-gray-600 text-white text-[10px] px-1.5 py-0 border-0">{language === 'es' ? 'FINALIZADO' : 'FINISHED'}</Badge>;
    }

    // 2. Prioridad: Si está marcado como live O tiene score (y no está finalizado), mostrar EN VIVO
    if (status === 'live' || liveScore) {
      return <Badge className="bg-red-600/90 text-white text-[10px] px-1.5 py-0 animate-pulse border-0">{language === 'es' ? 'EN VIVO' : 'LIVE'}</Badge>;
    }

    // 3. Fallback: Inferencia por tiempo si no hay status explícito
    if (!status && startTime) {
       const now = new Date();
       const start = normalizeTimestamp(startTime);
       if (now < start) {
         return <Badge className="bg-yellow-600/90 text-white text-[10px] px-1.5 py-0 border-0">{language === 'es' ? 'POR JUGAR' : 'UPCOMING'}</Badge>;
       }
    }

    // 4. Si es explícitamente upcoming (y no tiene score, ver punto 2)
    if (status === 'upcoming') {
      return <Badge className="bg-yellow-600/90 text-white text-[10px] px-1.5 py-0 border-0">{language === 'es' ? 'POR JUGAR' : 'UPCOMING'}</Badge>;
    }

    return null;
  };

  const renderBetCard = (bet: Bet, index: number) => {
    const betCurrency = bet.mode === 'real' ? 'USDT' : 'vUSDT';
    const betSide = (bet.side || 'back').toLowerCase(); // Normalizar side
    
    // 1. Saneamiento de datos (Robustez mejorada)
    // FIX: Usar filledStakeMicro/filledMicro si está disponible y el estado es matched/settled para mostrar el riesgo real
    let effectiveStakeMicro = Number(bet.stakeMicro) || 0;
    
    if ((bet.status === 'matched' || bet.status === 'settled') && (bet.filledMicro || 0) > 0) {
        effectiveStakeMicro = Number(bet.filledMicro);
    } else if ((bet.status === 'matched' || bet.status === 'settled') && (bet.filledStakeMicro || 0) > 0) {
         // Fallback por si acaso
        effectiveStakeMicro = Number(bet.filledStakeMicro);
    }

    const safeStakeMicro = Math.max(0, effectiveStakeMicro);
    const safeOdds = Math.max(1.01, Number(bet.odds) || 1.01);
    
    // Liability inteligente
    // Si usamos el stake efectivo (filled), recalculamos el liability basado en ese stake
    // para asegurar consistencia visual, a menos que sea una apuesta LAY donde el liability es lo primario.
    // Pero incluso en LAY, si se llenó parcialmente, el liability real bajó.
    const calculatedLiabilityMicro = Math.round(safeStakeMicro * (safeOdds - 1));
      
    const safeLiabilityMicro = betSide === 'lay' ? calculatedLiabilityMicro : 0;

    // 2. Cálculos Financieros
    let amountAtRisk = 0;
    let potentialWinUsdt = 0;
    let totalReturn = 0;

    if (betSide === 'back') {
      // BACK: Arriesgas Stake, Ganas (Stake * (Odds - 1))
      const stakeUsdt = safeStakeMicro / 1_000000;
      amountAtRisk = stakeUsdt;
      
      const grossProfit = stakeUsdt * (safeOdds - 1);
      const commission = grossProfit * COMMISSION_RATE;
      potentialWinUsdt = grossProfit - commission;
      totalReturn = stakeUsdt + potentialWinUsdt;
    } else {
      // LAY: Arriesgas Liability, Ganas Stake del otro (StakeMicro)
      const liabilityUsdt = safeLiabilityMicro / 1_000000;
      amountAtRisk = liabilityUsdt;
      
      const stakeUsdt = safeStakeMicro / 1_000000; // El stake del backer es tu ganancia bruta
      const grossProfit = stakeUsdt;
      const commission = grossProfit * COMMISSION_RATE;
      potentialWinUsdt = grossProfit - commission;
      totalReturn = liabilityUsdt + potentialWinUsdt;
    }

    const conditions = getBetConditions(bet);
    const eventDate = bet.eventInfo?.startTime ? normalizeTimestamp(bet.eventInfo.startTime) : null;
    const formattedDate = eventDate?.toLocaleDateString(language, { day: '2-digit', month: 'short' });
    const formattedTime = eventDate?.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });

    return (
      <Card
        key={bet.id}
        className="bg-[#1a1f2e] border-[#2a3142] p-0 overflow-hidden hover:border-[#00e701]/50 transition-colors animate-in fade-in slide-in-from-bottom-2 w-full max-w-lg mx-auto"
        style={{ animationDelay: `${index * 30}ms` }}
      >
        <div className="p-3 border-b border-[#2a3142] bg-[#1a1f2e]">
          {/* Encabezado Compacto */}
          <div className="flex justify-between items-start mb-2">
            <div className="flex-1 pr-2">
              <div className="text-lg font-bold text-white leading-tight">
                {bet.eventInfo ? (
                  bet.eventInfo.liveScore ? (
                    <span className="flex flex-wrap items-center gap-x-2">
                      <span>{bet.eventInfo.homeTeam}</span>
                      <span className="text-[#00e701] text-base bg-black/30 px-1.5 rounded border border-[#00e701]/30 whitespace-nowrap">
                        {bet.eventInfo.liveScore.home} - {bet.eventInfo.liveScore.away}
                      </span>
                      <span>{bet.eventInfo.awayTeam}</span>
                    </span>
                  ) : (
                    `${bet.eventInfo.homeTeam} vs ${bet.eventInfo.awayTeam}`
                  )
                ) : (bet.readableId || bet.id)}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400 mt-1">
                {getEventStatusBadge(bet.status, bet.eventInfo?.status, bet.eventInfo?.startTime, bet.eventInfo?.liveScore)}
                <span>{formattedDate}, {formattedTime}</span>
                {(bet.eventInfo?.sport || bet.eventInfo?.league) && (
                  <span className="uppercase text-gray-500 font-semibold">
                    {bet.eventInfo.sport || 'Sport'} - {bet.eventInfo.league || 'League'}
                  </span>
                )}
                {bet.rivalNickname && (
                  <div className="flex items-center gap-1">
                    <UserIcon className="w-3 h-3" />
                    <span>vs</span>
                    <span className="text-white font-medium">{bet.rivalNickname}</span>
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
              {getStatusBadge(bet)}
              {getModeBadge(bet.mode)}
            </div>
          </div>

          {/* LÍNEA RESUMEN INTELIGENTE */}
          <div className="px-3 mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            {betSide === 'back' ? (
              <>
                <div className="flex items-center gap-1">
                  <span className="text-blue-400 font-medium">{language === 'es' ? 'Tu apuesta:' : 'Your bet:'}</span>
                  <span className="text-white font-bold">{amountAtRisk.toFixed(2)} {betCurrency}</span>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-gray-400">{language === 'es' ? 'Cuota:' : 'Odds:'}</span>
                  <span className="text-[#00e701] font-bold">{safeOdds.toFixed(2)}x</span>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-1">
                  <span className="text-red-400 font-medium">{language === 'es' ? 'Tu riesgo:' : 'Your risk:'}</span>
                  <span className="text-white font-bold">{amountAtRisk.toFixed(2)} {betCurrency}</span>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-gray-400">{language === 'es' ? 'Cuota:' : 'Odds:'}</span>
                  <span className="text-[#00e701] font-bold">{safeOdds.toFixed(2)}x</span>
                </div>
              </>
            )}

            <div className="flex items-center gap-1">
              <span className="text-blue-300 font-medium">{language === 'es' ? 'Si ganas Cobras:' : 'Payout:'}</span>
              <span className="text-white font-bold">{totalReturn.toFixed(2)} {betCurrency}</span>
            </div>
          </div>

          {/* Condiciones Compactas */}
          <div className="mt-2 px-1">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="text-green-400 w-4 h-4 mt-0.5 flex-shrink-0" />
              <div className="text-sm leading-tight">
                <span className="text-green-400 font-bold uppercase mr-1">{language === 'es' ? 'Ganas si:' : 'Win if:'}</span>
                <span className="text-white font-medium">{conditions.win}</span>
              </div>
            </div>
          </div>

          {/* Resultado Final Compacto */}
          {bet.status === 'settled' && bet.result && (
            <div className={`mt-2 mx-1 p-2 rounded border flex items-center justify-between ${bet.result === 'won' ? 'bg-green-500/10 border-green-500/30' : 'bg-red-500/10 border-red-500/30'}`}>
              <div className="flex flex-col">
                <span className={`font-bold text-sm ${bet.result === 'won' ? 'text-green-400' : 'text-red-400'}`}>
                  {bet.result === 'won' ? (language === 'es' ? '¡GANASTE!' : 'WON!') : (language === 'es' ? 'PERDISTE' : 'LOST')}
                </span>
                <span className="text-[10px] text-gray-500">
                  {language === 'es' ? 'Inc. 9% comisión' : 'Inc. 9% comm'}
                </span>
              </div>
              <div className={`text-lg font-bold ${bet.result === 'won' ? 'text-green-400' : 'text-red-400'}`}>
                {bet.result === 'won' ? '+' : ''}{formatMicroUsdt(bet.profitMicro || 0)} {betCurrency}
              </div>
            </div>
          )}

          {/* Apuesta Cancelada Compacto */}
          {bet.status === 'cancelled' && (
            <div className="mt-2 mx-1 p-2 rounded border flex items-center justify-between bg-orange-500/10 border-orange-500/30">
              <div className="flex flex-col">
                <span className="font-bold text-sm text-orange-400">
                  {language === 'es' ? 'CANCELADA' : 'CANCELLED'}
                </span>
                <span className="text-[10px] text-gray-500">
                  {language === 'es' ? 'Reembolso total' : 'Full refund'}
                </span>
              </div>
              <div className="text-lg font-bold text-orange-400">
                +{formatMicroUsdt(safeStakeMicro)} {betCurrency}
              </div>
            </div>
          )}

          {/* Botón Cancelar y Barra de Progreso */}
          {bet.status === 'open' && (
            <div className="mt-3 space-y-3">
                {/* Progress Bar for Partial Fills */}
                {(bet.filledStakeMicro || 0) > 0 && (
                    <div className="space-y-1">
                        <div className="flex justify-between text-xs mb-1">
                            <span className="text-[#00e701] font-medium">
                                {Math.round(((bet.filledStakeMicro || 0) / bet.stakeMicro) * 100)}% {language === 'es' ? 'Matcheado' : 'Matched'} ({formatMicroUsdt(bet.filledStakeMicro || 0)} {betCurrency})
                            </span>
                            <span className="text-gray-400 font-medium">
                                {Math.round(((bet.remainingMicro || 0) / bet.stakeMicro) * 100)}% {language === 'es' ? 'Buscando' : 'Waiting'} ({formatMicroUsdt(bet.remainingMicro || 0)} {betCurrency})
                            </span>
                        </div>
                        <Progress value={((bet.filledStakeMicro || 0) / bet.stakeMicro) * 100} className="h-2 bg-[#0a0e14]" indicatorClassName="bg-[#00e701]" />
                    </div>
                )}

                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() => handleCancelBet(bet.id)}
                        disabled={cancelling === bet.id}
                        className="w-full bg-red-600 hover:bg-red-700 disabled:bg-gray-600 text-white font-bold h-9 text-sm"
                      >
                        {cancelling === bet.id ? (
                          <><Loader2 className="mr-2 h-3 w-3 animate-spin" />{t('betting.cancelling')}</>
                        ) : (
                          <><X className="mr-2 h-3 w-3" />
                            {(bet.filledStakeMicro || 0) > 0 
                                ? (language === 'es' ? `Cancelar Restante (${formatMicroUsdt(bet.remainingMicro || 0)} ${betCurrency})` : `Cancel Remaining (${formatMicroUsdt(bet.remainingMicro || 0)} ${betCurrency})`)
                                : (language === 'es' ? `Cancelar (${formatMicroUsdt(bet.remainingMicro || 0)} ${betCurrency})` : `Cancel (${formatMicroUsdt(bet.remainingMicro || 0)} ${betCurrency})`)
                            }
                          </>
                        )}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p className="max-w-xs text-xs text-center">
                        {(bet.filledStakeMicro || 0) > 0
                          ? (language === 'es' 
                              ? `Apuesta parcialmente igualada. ${formatMicroUsdt(bet.filledStakeMicro || 0)} ${betCurrency} ya están en juego. Solo se reembolsará el restante.` 
                              : `Partially matched bet. ${formatMicroUsdt(bet.filledStakeMicro || 0)} ${betCurrency} are already in play. Only the remaining amount will be refunded.`)
                          : (language === 'es'
                              ? `Se reembolsará el 100% del monto (${formatMicroUsdt(bet.remainingMicro || 0)} ${betCurrency}).`
                              : `100% of the amount (${formatMicroUsdt(bet.remainingMicro || 0)} ${betCurrency}) will be refunded.`)
                        }
                      </p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
            </div>
          )}


        </div>
      </Card>
    );
  };

  return (
    <div className={compact ? "" : "min-h-screen bg-[#0a0e14] py-6"}>
      <div className={compact ? "" : "container max-w-3xl mx-auto px-4"}>
        {showHeader && (
          <div className="flex items-center justify-between mb-4">
            <h1 className="text-2xl font-bold text-white">{t('betting.myBets')}</h1>
          </div>
        )}

        {/* Dashboard de Estadísticas - Compacto */}
        {stats.totalBets > 0 && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4 animate-in fade-in slide-in-from-top-4">
            <Card className="bg-gradient-to-br from-[#1a1f2e] to-[#0a0e14] border-[#2a3142] p-3">
              <div className="flex items-center gap-1.5 mb-1">
                <Target className="h-3 w-3 text-blue-400" />
                <span className="text-[10px] text-gray-400 uppercase">
                  {language === 'es' ? 'Apuestas' : 'Bets'}
                </span>
              </div>
              <div className="text-xl font-bold text-white">{stats.totalBets}</div>
              <div className="text-[10px] text-gray-500 mt-0.5">
                {stats.wonBets}W / {stats.lostBets}L
              </div>
            </Card>

            <Card className="bg-gradient-to-br from-[#1a1f2e] to-[#0a0e14] border-[#2a3142] p-3">
              <div className="flex items-center gap-1.5 mb-1">
                <TrendingUp className="h-3 w-3 text-orange-400" />
                <span className="text-[10px] text-gray-400 uppercase">
                  {language === 'es' ? 'Apostado' : 'Staked'}
                </span>
              </div>
              <div className="text-xl font-bold text-white">
                {stats.totalStaked.toFixed(2)}
              </div>
              <div className="text-[10px] text-gray-500 mt-0.5">
                {modeFilter === 'real' ? 'USDT' : modeFilter === 'virtual' ? 'vUSDT' : 'Total'}
              </div>
            </Card>

            <Card className={`bg-gradient-to-br from-[#1a1f2e] to-[#0a0e14] border-[#2a3142] p-3 ${stats.totalProfit >= 0 ? 'border-green-500/30' : 'border-red-500/30'}`}>
              <div className="flex items-center gap-1.5 mb-1">
                {stats.totalProfit >= 0 ? (
                  <TrendingUp className="h-3 w-3 text-green-400" />
                ) : (
                  <TrendingDown className="h-3 w-3 text-red-400" />
                )}
                <span className="text-[10px] text-gray-400 uppercase">
                  {language === 'es' ? 'Ganancia' : 'Profit'}
                </span>
              </div>
              <div className={`text-xl font-bold ${stats.totalProfit >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                {stats.totalProfit >= 0 ? '+' : ''}{stats.totalProfit.toFixed(2)}
              </div>
              <div className="text-[10px] text-gray-500 mt-0.5">
                {modeFilter === 'real' ? 'USDT' : modeFilter === 'virtual' ? 'vUSDT' : 'Total'}
              </div>
            </Card>

            <Card className="bg-gradient-to-br from-[#1a1f2e] to-[#0a0e14] border-[#2a3142] p-3">
              <div className="flex items-center gap-1.5 mb-1">
                <Percent className="h-3 w-3 text-purple-400" />
                <span className="text-[10px] text-gray-400 uppercase">
                  {language === 'es' ? 'Tasa' : 'Win Rate'}
                </span>
              </div>
              <div className="text-xl font-bold text-white">
                {stats.winRate.toFixed(1)}%
              </div>
              <div className="text-[10px] text-gray-500 mt-0.5">
                {stats.wonBets}/{stats.totalBets}
              </div>
            </Card>

            <Card className={`bg-gradient-to-br from-[#1a1f2e] to-[#0a0e14] border-[#2a3142] p-3 ${roi >= 0 ? 'border-green-500/30' : 'border-red-500/30'}`}>
              <div className="flex items-center gap-1.5 mb-1">
                <Trophy className="h-3 w-3 text-yellow-400" />
                <span className="text-[10px] text-gray-400 uppercase">ROI</span>
              </div>
              <div className={`text-xl font-bold ${roi >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                {roi >= 0 ? '+' : ''}{roi.toFixed(1)}%
              </div>
              <div className="text-[10px] text-gray-500 mt-0.5">
                {language === 'es' ? 'Retorno' : 'Return'}
              </div>
            </Card>
          </div>
        )}

        {/* Filtros - Compactos */}
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-400">{t('common.filter')}:</span>
            <Select value={modeFilter} onValueChange={(value) => setModeFilter(value as ModeFilter)}>
              <SelectTrigger className="w-[120px] h-8 bg-[#1a1f2e] border-[#2a3142] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-[#1a1f2e] border-[#2a3142]">
                <SelectItem value="all" className="text-xs">📊 {language === 'es' ? 'Todas' : 'All'}</SelectItem>
                <SelectItem value="real" className="text-xs">💵 USDT</SelectItem>
                <SelectItem value="virtual" className="text-xs">🎮 vUSDT</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {bets.length > 0 && (
            <div className="flex items-center gap-2">
              <ArrowUpDown className="h-3 w-3 text-gray-400" />
              <Select value={sortBy} onValueChange={(value) => setSortBy(value as SortOption)}>
                <SelectTrigger className="w-[160px] h-8 bg-[#1a1f2e] border-[#2a3142] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="bg-[#1a1f2e] border-[#2a3142]">
                  <SelectItem value="date_desc" className="text-xs">📅 {language === 'es' ? 'Más Recientes' : 'Newest First'}</SelectItem>
                  <SelectItem value="date_asc" className="text-xs">📅 {language === 'es' ? 'Más Antiguas' : 'Oldest First'}</SelectItem>
                  <SelectItem value="status" className="text-xs">🔴 {language === 'es' ? 'Estado Evento' : 'Event Status'}</SelectItem>
                  <SelectItem value="stake" className="text-xs">💰 {language === 'es' ? 'Mayor Stake' : 'Highest Stake'}</SelectItem>
                  <SelectItem value="odds" className="text-xs">🎯 {language === 'es' ? 'Mayor Cuota' : 'Highest Odds'}</SelectItem>
                  <SelectItem value="profit" className="text-xs">💵 {language === 'es' ? 'Mayor Ganancia' : 'Highest Profit'}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <Tabs defaultValue="active" className="w-full">
          <TabsList className="grid w-full grid-cols-5 bg-[#1a1f2e] border border-[#2a3142] h-9">
            <TabsTrigger value="all" className="text-xs">
              {language === 'es' ? 'Todas' : 'All'} ({allBets.length})
            </TabsTrigger>
            <TabsTrigger value="active" className="text-xs">
              <PlayCircle className="h-3 w-3 mr-1" />
              {language === 'es' ? 'Activas' : 'Active'} ({activeBets.length})
            </TabsTrigger>
            <TabsTrigger value="finished" className="text-xs">
              <CheckCircle2 className="h-3 w-3 mr-1" />
              {language === 'es' ? 'Finalizadas' : 'Finished'} ({finishedBets.length})
            </TabsTrigger>
            <TabsTrigger value="won" className="text-xs">
              <Trophy className="h-3 w-3 mr-1" />
              {language === 'es' ? 'Ganadas' : 'Won'} ({wonBets.length})
            </TabsTrigger>
            <TabsTrigger value="lost" className="text-xs">
              <XCircle className="h-3 w-3 mr-1" />
              {language === 'es' ? 'Perdidas' : 'Lost'} ({lostBets.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="all" className="space-y-3 mt-4">
            {allBets.length === 0 ? (
              <Card className="bg-[#1a1f2e] border-[#2a3142] p-6 text-center">
                <p className="text-gray-400 text-sm">
                  {language === 'es' ? 'No tienes apuestas todavía' : 'You don\'t have any bets yet'}
                </p>
              </Card>
            ) : (
              allBets.map((bet, index) => renderBetCard(bet, index))
            )}
          </TabsContent>

          <TabsContent value="active" className="mt-4">
            <Tabs defaultValue="inplay" className="w-full">
              <TabsList className="grid w-full grid-cols-2 bg-[#1a1f2e]/50 border border-[#2a3142] h-8 mb-4">
                <TabsTrigger value="waiting" className="text-xs">
                  {language === 'es' ? 'Esperando rival' : 'Waiting for opponent'} ({openBets.length})
                </TabsTrigger>
                <TabsTrigger value="inplay" className="text-xs">
                  {language === 'es' ? 'En juego' : 'In play'} ({matchedBets.length})
                </TabsTrigger>
              </TabsList>

              <TabsContent value="waiting" className="space-y-3">
                {openBets.length === 0 ? (
                  <Card className="bg-[#1a1f2e] border-[#2a3142] p-6 text-center">
                    <p className="text-gray-400 text-sm">{language === 'es' ? 'No tienes apuestas esperando rival' : 'No bets waiting for opponent'}</p>
                  </Card>
                ) : (
                  openBets.map((bet, index) => renderBetCard(bet, index))
                )}
              </TabsContent>

              <TabsContent value="inplay" className="space-y-3">
                {matchedBets.length === 0 ? (
                  <Card className="bg-[#1a1f2e] border-[#2a3142] p-6 text-center">
                    <p className="text-gray-400 text-sm">{language === 'es' ? 'No tienes apuestas en juego' : 'No bets in play'}</p>
                  </Card>
                ) : (
                  matchedBets.map((bet, index) => renderBetCard(bet, index))
                )}
              </TabsContent>
            </Tabs>
          </TabsContent>

          <TabsContent value="finished" className="mt-4">
            <Tabs defaultValue="cancelled" className="w-full">
              <TabsList className="grid w-full grid-cols-2 bg-[#1a1f2e]/50 border border-[#2a3142] h-8 mb-4">
                <TabsTrigger value="cancelled" className="text-xs">
                  {language === 'es' ? 'Sin match-canceladas' : 'Unmatched/Cancelled'} ({cancelledAndUnmatchedBets.length})
                </TabsTrigger>
                <TabsTrigger value="played" className="text-xs">
                  {language === 'es' ? 'Jugadas' : 'Played'} ({settledBets.length})
                </TabsTrigger>
              </TabsList>

              <TabsContent value="cancelled" className="space-y-3">
                {cancelledAndUnmatchedBets.length === 0 ? (
                  <Card className="bg-[#1a1f2e] border-[#2a3142] p-6 text-center">
                    <p className="text-gray-400 text-sm">{language === 'es' ? 'No tienes apuestas canceladas o sin match' : 'No cancelled or unmatched bets'}</p>
                  </Card>
                ) : (
                  cancelledAndUnmatchedBets.map((bet, index) => renderBetCard(bet, index))
                )}
              </TabsContent>

              <TabsContent value="played" className="space-y-3">
                {settledBets.length === 0 ? (
                  <Card className="bg-[#1a1f2e] border-[#2a3142] p-6 text-center">
                    <p className="text-gray-400 text-sm">{language === 'es' ? 'No tienes apuestas jugadas' : 'No played bets'}</p>
                  </Card>
                ) : (
                  settledBets.map((bet, index) => renderBetCard(bet, index))
                )}
              </TabsContent>
            </Tabs>
          </TabsContent>

          <TabsContent value="won" className="space-y-3 mt-4">
            {wonBets.length === 0 ? (
              <Card className="bg-[#1a1f2e] border-[#2a3142] p-6 text-center">
                <p className="text-gray-400 text-sm">{language === 'es' ? 'No tienes apuestas ganadas' : 'No won bets'}</p>
              </Card>
            ) : (
              wonBets.map((bet, index) => renderBetCard(bet, index))
            )}
          </TabsContent>

          <TabsContent value="lost" className="space-y-3 mt-4">
            {lostBets.length === 0 ? (
              <Card className="bg-[#1a1f2e] border-[#2a3142] p-6 text-center">
                <p className="text-gray-400 text-sm">{language === 'es' ? 'No tienes apuestas perdidas' : 'No lost bets'}</p>
              </Card>
            ) : (
              lostBets.map((bet, index) => renderBetCard(bet, index))
            )}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
