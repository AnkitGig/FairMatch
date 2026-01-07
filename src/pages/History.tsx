import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Loader2, TrendingUp, TrendingDown, Activity, DollarSign, Target, Award } from 'lucide-react';
import { getUserBets, filterBetsByStatus, calculateBetStats, formatProfitMicro, UserBet, BetStats } from '@/lib/user-bets-service';
import { format } from 'date-fns';
import { es, enUS } from 'date-fns/locale';
import { normalizeTimestamp } from '@/lib/utils';
import { useLanguage } from '@/contexts/LanguageContext';

type FilterType = 'all' | 'open' | 'matched' | 'settled' | 'won' | 'lost';

export default function History() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { t, language } = useLanguage();
  const locale = language === 'es' ? es : enUS;
  const [bets, setBets] = useState<UserBet[]>([]);
  const [filteredBets, setFilteredBets] = useState<UserBet[]>([]);
  const [stats, setStats] = useState<BetStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeFilter, setActiveFilter] = useState<FilterType>('all');

  // Cargar apuestas del usuario
  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }

    loadUserBets();
  }, [user]);

  // Filtrar apuestas cuando cambia el filtro
  useEffect(() => {
    const filtered = filterBetsByStatus(bets, activeFilter);
    setFilteredBets(filtered);
  }, [bets, activeFilter]);

  const loadUserBets = async () => {
    if (!user) return;

    setLoading(true);
    try {
      const userBets = await getUserBets(user.uid);
      setBets(userBets);
      
      const userStats = calculateBetStats(userBets);
      setStats(userStats);
    } catch (error) {
      console.error('Error cargando apuestas:', error);
    } finally {
      setLoading(false);
    }
  };

  // Obtener badge de estado
  const getStatusBadge = (bet: UserBet) => {
    if (bet.status === 'open') {
      return <Badge className="bg-blue-500">{t('history.status.open')}</Badge>;
    }
    if (bet.status === 'matched') {
      return <Badge className="bg-purple-500">{t('history.status.matched')}</Badge>;
    }
    if (bet.status === 'settled') {
      if (bet.result === 'won') {
        return <Badge className="bg-[#00e701] text-black">{t('history.status.won')}</Badge>;
      }
      if (bet.result === 'lost') {
        return <Badge className="bg-red-500">{t('history.status.lost')}</Badge>;
      }
      return <Badge className="bg-gray-500">{t('history.status.settled')}</Badge>;
    }
    if (bet.status === 'cancelled') {
      return <Badge variant="outline">{t('history.status.cancelled')}</Badge>;
    }
    return <Badge variant="outline">{bet.status}</Badge>;
  };

  // Convertir micro-USDT a USDT
  const microToUsdt = (micro: number) => (micro / 1_000000).toFixed(2);

  // Navegar a detalles de apuesta
  const handleBetClick = (betId: string) => {
    navigate(`/history/${betId}`);
  };

  if (!user) {
    return (
      <div className="min-h-screen bg-[#0a0e14] flex items-center justify-center">
        <Card className="bg-[#1a1f2e] border-[#2a3142] p-8 text-center">
          <p className="text-white text-lg mb-4">{t('history.loginRequired')}</p>
          <Button className="bg-[#00e701] hover:bg-[#00c001] text-black font-bold">
            {t('history.login')}
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0a0e14] p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold text-white mb-2">{t('history.title')}</h1>
            <p className="text-gray-400">{t('history.subtitle')}</p>
          </div>
          <Button
            onClick={loadUserBets}
            variant="outline"
            className="border-[#00e701] text-[#00e701] hover:bg-[#00e701] hover:text-black"
          >
            {t('history.refresh')}
          </Button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="text-center">
              <Loader2 className="h-12 w-12 animate-spin text-[#00e701] mx-auto mb-4" />
              <p className="text-lg text-white">{t('history.loading')}</p>
            </div>
          </div>
        ) : (
          <>
            {/* Estadísticas */}
            {stats && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* Total Apostado */}
                <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
                  <div className="flex items-center gap-3 mb-2">
                    <DollarSign className="h-5 w-5 text-blue-400" />
                    <span className="text-sm text-gray-400">{t('history.totalStaked')}</span>
                  </div>
                  <p className="text-2xl font-bold text-white">
                    {microToUsdt(stats.totalStakedMicro)} USDT
                  </p>
                  <p className="text-xs text-gray-500 mt-1">
                    {stats.totalBets} {t('history.totalBets')}
                  </p>
                </Card>

                {/* Ganancia/Pérdida */}
                <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
                  <div className="flex items-center gap-3 mb-2">
                    {stats.totalProfitMicro >= 0 ? (
                      <TrendingUp className="h-5 w-5 text-[#00e701]" />
                    ) : (
                      <TrendingDown className="h-5 w-5 text-red-500" />
                    )}
                    <span className="text-sm text-gray-400">{t('history.profitLoss')}</span>
                  </div>
                  <p className={`text-2xl font-bold ${stats.totalProfitMicro >= 0 ? 'text-[#00e701]' : 'text-red-500'}`}>
                    {formatProfitMicro(stats.totalProfitMicro)} USDT
                  </p>
                  <p className="text-xs text-gray-500 mt-1">
                    {stats.settledBets} {t('history.settledBets')}
                  </p>
                </Card>

                {/* Win Rate */}
                <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
                  <div className="flex items-center gap-3 mb-2">
                    <Target className="h-5 w-5 text-purple-400" />
                    <span className="text-sm text-gray-400">{t('history.winRate')}</span>
                  </div>
                  <p className="text-2xl font-bold text-white">
                    {stats.winRate.toFixed(1)}%
                  </p>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('history.winRateDesc')}
                  </p>
                </Card>

                {/* ROI */}
                <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
                  <div className="flex items-center gap-3 mb-2">
                    <Award className="h-5 w-5 text-yellow-400" />
                    <span className="text-sm text-gray-400">{t('history.roi')}</span>
                  </div>
                  <p className={`text-2xl font-bold ${stats.roi >= 0 ? 'text-[#00e701]' : 'text-red-500'}`}>
                    {stats.roi >= 0 ? '+' : ''}{stats.roi.toFixed(1)}%
                  </p>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('history.roiDesc')}
                  </p>
                </Card>
              </div>
            )}

            {/* Filtros y Tabla */}
            <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
              <Tabs value={activeFilter} onValueChange={(v) => setActiveFilter(v as FilterType)}>
                <TabsList className="bg-[#0f1419] border border-[#2a3142]">
                  <TabsTrigger value="all" className="data-[state=active]:bg-[#00e701] data-[state=active]:text-black">
                    {t('history.filters.all')} ({bets.length})
                  </TabsTrigger>
                  <TabsTrigger value="open" className="data-[state=active]:bg-[#00e701] data-[state=active]:text-black">
                    {t('history.filters.open')}
                  </TabsTrigger>
                  <TabsTrigger value="matched" className="data-[state=active]:bg-[#00e701] data-[state=active]:text-black">
                    {t('history.filters.matched')}
                  </TabsTrigger>
                  <TabsTrigger value="won" className="data-[state=active]:bg-[#00e701] data-[state=active]:text-black">
                    {t('history.filters.won')}
                  </TabsTrigger>
                  <TabsTrigger value="lost" className="data-[state=active]:bg-[#00e701] data-[state=active]:text-black">
                    {t('history.filters.lost')}
                  </TabsTrigger>
                </TabsList>

                <TabsContent value={activeFilter} className="mt-6">
                  {filteredBets.length === 0 ? (
                    <div className="text-center py-12">
                      <Activity className="h-12 w-12 text-gray-500 mx-auto mb-4" />
                      <p className="text-gray-400">{t('history.noBets')}</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {filteredBets.map((bet) => (
                        <Card 
                          key={bet.id} 
                          onClick={() => handleBetClick(bet.id)}
                          className="bg-[#0f1419] border-[#2a3142] p-4 hover:border-[#00e701] transition-colors cursor-pointer"
                        >
                          <div className="flex items-start justify-between mb-3">
                            <div className="flex-1">
                              <div className="flex items-center gap-2 mb-1">
                                <Badge variant="outline" className="text-xs">
                                  {bet.category}
                                </Badge>
                                {getStatusBadge(bet)}
                              </div>
                              <h3 className="text-white font-semibold mb-1">
                                {bet.eventName}
                              </h3>
                              <p className="text-sm text-gray-400">
                                {t('history.selection')} <span className="text-[#00e701]">{bet.selectionName}</span> • {t('history.odds')} <span className="font-bold text-white">{bet.odds.toFixed(2)}</span>
                              </p>
                            </div>
                            <div className="text-right">
                              <p className="text-sm text-gray-400">{t('history.staked')}</p>
                              <p className="text-lg font-bold text-white">
                                {microToUsdt(bet.stakeMicro)} USDT
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center justify-between text-xs text-gray-500 pt-3 border-t border-[#2a3142]">
                            <span>
                              {format(normalizeTimestamp(bet.createdAt), "d 'de' MMM, yyyy • HH:mm", { locale })}
                            </span>
                            {bet.status === 'settled' && bet.profitMicro !== undefined && (
                              <span className={bet.profitMicro >= 0 ? 'text-[#00e701] font-semibold' : 'text-red-500 font-semibold'}>
                                {formatProfitMicro(bet.profitMicro)} USDT
                              </span>
                            )}
                          </div>
                        </Card>
                      ))}
                    </div>
                  )}
                </TabsContent>
              </Tabs>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}