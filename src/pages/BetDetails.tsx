import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { ArrowLeft, Loader2, TrendingUp, TrendingDown, Users, DollarSign, Target, Calendar } from 'lucide-react';
import {
  getBetDetails,
  getEventDetails,
  getMatchHistory,
  generateTimeline,
  calculateBetROI,
  microToUsdt,
  BetDetails as BetDetailsType,
  EventDetails,
  MatchHistory as MatchHistoryType,
} from '@/lib/bet-details-service';
import BetTimeline from '@/components/BetTimeline';
import { format } from 'date-fns';
import { es, enUS } from 'date-fns/locale';
import { normalizeTimestamp } from '@/lib/utils';
import { useLanguage } from '@/contexts/LanguageContext';

export default function BetDetails() {
  const { betId } = useParams<{ betId: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { t, language } = useLanguage();
  const locale = language === 'es' ? es : enUS;
  const [bet, setBet] = useState<BetDetailsType | null>(null);
  const [eventDetails, setEventDetails] = useState<EventDetails | null>(null);
  const [matchHistory, setMatchHistory] = useState<MatchHistoryType[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!betId) {
      navigate('/history');
      return;
    }

    loadBetDetails();
  }, [betId]);

  const loadBetDetails = async () => {
    if (!betId) return;

    setLoading(true);
    try {
      // Cargar detalles de la apuesta
      const betData = await getBetDetails(betId);
      if (!betData) {
        navigate('/history');
        return;
      }
      setBet(betData);

      // Cargar detalles del evento
      const eventData = await getEventDetails(betData.eventId);
      setEventDetails(eventData);

      // Cargar historial de matches
      const matches = await getMatchHistory(betId, betData.stakeMicro);
      setMatchHistory(matches);
    } catch (error) {
      console.error('Error cargando detalles:', error);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0a0e14] flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="h-12 w-12 animate-spin text-[#00e701] mx-auto mb-4" />
          <p className="text-lg text-white">{t('betDetails.loading')}</p>
        </div>
      </div>
    );
  }

  if (!bet) {
    return (
      <div className="min-h-screen bg-[#0a0e14] flex items-center justify-center">
        <Card className="bg-[#1a1f2e] border-[#2a3142] p-8 text-center">
          <p className="text-white text-lg mb-4">{t('betDetails.notFound')}</p>
          <Button onClick={() => navigate('/history')} className="bg-[#00e701] hover:bg-[#00c001] text-black font-bold">
            {t('betDetails.backToHistory')}
          </Button>
        </Card>
      </div>
    );
  }

  const timeline = generateTimeline(bet, eventDetails, t);
  const roi = calculateBetROI(bet);
  const filledPercentage = (bet.filledMicro / bet.stakeMicro) * 100;

  // Badge de estado
  const getStatusBadge = () => {
    if (bet.status === 'open') {
      return <Badge className="bg-blue-500 text-lg px-4 py-1">{t('betDetails.status.open')}</Badge>;
    }
    if (bet.status === 'matched') {
      return <Badge className="bg-purple-500 text-lg px-4 py-1">{t('betDetails.status.matched')}</Badge>;
    }
    if (bet.status === 'settled') {
      if (bet.result === 'won') {
        return <Badge className="bg-[#00e701] text-black text-lg px-4 py-1">{t('betDetails.status.won')}</Badge>;
      }
      if (bet.result === 'lost') {
        return <Badge className="bg-red-500 text-lg px-4 py-1">{t('betDetails.status.lost')}</Badge>;
      }
    }
    if (bet.status === 'cancelled') {
      return <Badge variant="outline" className="text-lg px-4 py-1">{t('betDetails.status.cancelled')}</Badge>;
    }
    return null;
  };

  return (
    <div className="min-h-screen bg-[#0a0e14] p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header con botón volver */}
        <div className="flex items-center gap-4">
          <Button
            variant="ghost"
            onClick={() => navigate('/history')}
            className="text-gray-400 hover:text-white hover:bg-[#1a1f2e]"
          >
            <ArrowLeft className="h-4 w-4 mr-2" />
            {t('betDetails.back')}
          </Button>
          <h1 className="text-2xl font-bold text-white">{t('betDetails.title')}</h1>
        </div>

        {/* Header del Evento */}
        <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
          <div className="flex items-start justify-between mb-4">
            <div className="flex-1">
              <h2 className="text-2xl font-bold text-white mb-2">
                {eventDetails ? `${eventDetails.homeTeam} vs ${eventDetails.awayTeam}` : bet.eventName}
              </h2>
              {eventDetails && (
                <div className="flex items-center gap-3 text-sm text-gray-400 mb-3">
                  <span>{eventDetails.league}</span>
                  <span>•</span>
                  <span>{eventDetails.category}</span>
                  <span>•</span>
                                    <span className="flex items-center gap-1">
                    <Calendar className="h-3 w-3" />
                    {format(normalizeTimestamp(eventDetails.startTime), "d 'de' MMMM, yyyy • HH:mm", { locale })}
                  </span>
                </div>
              )}
              {eventDetails?.result && (
                <div className="text-lg font-semibold text-white">
                  {t('betDetails.result')} {eventDetails.homeTeam} {eventDetails.result.homeScore} - {eventDetails.result.awayScore}{' '}
                  {eventDetails.awayTeam}
                </div>
              )}
              {eventDetails?.liveScore && eventDetails.status === 'live' && (
                <div className="text-lg font-semibold text-white mt-2">
                  {t('betDetails.live')} {eventDetails.homeTeam} {eventDetails.liveScore.home} - {eventDetails.liveScore.away}{' '}
                  {eventDetails.awayTeam}
                </div>
              )}
            </div>
            {getStatusBadge()}
          </div>

          <Separator className="my-4 bg-[#2a3142]" />

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <p className="text-xs text-gray-500 mb-1">{t('betDetails.yourSelection')}</p>
              <p className="text-sm font-semibold text-[#00e701]">{bet.selectionName}</p>
            </div>
            <div>
              <p className="text-xs text-gray-500 mb-1">{t('betDetails.type')}</p>
              <p className="text-sm font-semibold text-white">{bet.side === 'back' ? 'Back' : 'Lay'}</p>
            </div>
            <div>
              <p className="text-xs text-gray-500 mb-1">{t('betDetails.odds')}</p>
              <p className="text-sm font-semibold text-white">{bet.odds.toFixed(2)}</p>
            </div>
            <div>
              <p className="text-xs text-gray-500 mb-1">{t('betDetails.matched')}</p>
              <p className="text-sm font-semibold text-white">{filledPercentage.toFixed(0)}%</p>
            </div>
          </div>
        </Card>

        {/* Timeline y Detalles Financieros */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Timeline */}
          <BetTimeline events={timeline} />

          {/* Detalles Financieros */}
          <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
            <h3 className="text-lg font-semibold text-white mb-6 flex items-center gap-2">
              <DollarSign className="h-5 w-5 text-[#00e701]" />
              {t('betDetails.financialDetails')}
            </h3>

            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-400">{t('betDetails.stake')}</span>
                <span className="text-lg font-semibold text-white">{microToUsdt(bet.stakeMicro)} USDT</span>
              </div>

              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-400">{t('betDetails.odds')}</span>
                <span className="text-lg font-semibold text-white">{bet.odds.toFixed(2)}</span>
              </div>

              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-400">{t('betDetails.liability')}</span>
                <span className="text-lg font-semibold text-white">{microToUsdt(bet.liabilityMicro)} USDT</span>
              </div>

              <Separator className="bg-[#2a3142]" />

              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-400">{t('betDetails.potentialWin')}</span>
                <span className="text-lg font-semibold text-[#00e701]">
                  {microToUsdt(Math.round(bet.stakeMicro * (bet.odds - 1)))} USDT
                </span>
              </div>

              {bet.status === 'settled' && bet.profitMicro !== undefined && (
                <>
                  <Separator className="bg-[#2a3142]" />
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-gray-400">{t('betDetails.finalResult')}</span>
                    <span
                      className={`text-2xl font-bold flex items-center gap-1 ${
                        bet.profitMicro >= 0 ? 'text-[#00e701]' : 'text-red-500'
                      }`}
                    >
                      {bet.profitMicro >= 0 ? <TrendingUp className="h-5 w-5" /> : <TrendingDown className="h-5 w-5" />}
                      {bet.profitMicro >= 0 ? '+' : ''}
                      {microToUsdt(bet.profitMicro)} USDT
                    </span>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-sm text-gray-400">{t('betDetails.roi')}</span>
                    <span className={`text-xl font-bold ${roi >= 0 ? 'text-[#00e701]' : 'text-red-500'}`}>
                      {roi >= 0 ? '+' : ''}
                      {roi}%
                    </span>
                  </div>
                </>
              )}
            </div>
          </Card>
        </div>

        {/* Contrapartes */}
        {matchHistory.length > 0 && (
          <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
            <h3 className="text-lg font-semibold text-white mb-6 flex items-center gap-2">
              <Users className="h-5 w-5 text-[#00e701]" />
              {t('betDetails.counterparties')} ({matchHistory.length})
            </h3>

            <div className="space-y-3">
              {matchHistory.map((match) => (
                <Card key={match.id} className="bg-[#0f1419] border-[#2a3142] p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-[#00e701]/20 flex items-center justify-center">
                        <Users className="h-5 w-5 text-[#00e701]" />
                      </div>
                      <div>
                        <p className="font-semibold text-white">{match.userAlias}</p>
                        <p className="text-xs text-gray-500">
                          {format(normalizeTimestamp(match.timestamp), "d 'de' MMM, HH:mm", { locale })}
                        </p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-lg font-bold text-white">{match.amount.toFixed(2)} USDT</p>
                      <p className="text-xs text-gray-400">{match.percentage.toFixed(1)}% {t('betDetails.ofTotal')}</p>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          </Card>
        )}

        {/* Estado de la orden */}
        <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
          <h3 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
            <Target className="h-5 w-5 text-[#00e701]" />
            {t('betDetails.orderStatus')}
          </h3>

          <div className="space-y-3">
            <div className="flex justify-between text-sm">
              <span className="text-gray-400">{t('betDetails.totalAmount')}</span>
              <span className="text-white font-semibold">{microToUsdt(bet.stakeMicro)} USDT</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-gray-400">{t('betDetails.matchedAmount')}</span>
              <span className="text-white font-semibold">{microToUsdt(bet.filledMicro)} USDT</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-gray-400">{t('betDetails.remainingLiquidity')}</span>
              <span className="text-white font-semibold">{microToUsdt(bet.stakeMicro - bet.filledMicro)} USDT</span>
            </div>

            {/* Barra de progreso */}
            <div className="mt-4">
              <div className="flex justify-between text-xs text-gray-400 mb-2">
                <span>{t('betDetails.progress')}</span>
                <span>{filledPercentage.toFixed(0)}%</span>
              </div>
              <div className="w-full bg-[#0f1419] rounded-full h-2">
                <div
                  className="bg-[#00e701] h-2 rounded-full transition-all"
                  style={{ width: `${Math.min(filledPercentage, 100)}%` }}
                />
              </div>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}