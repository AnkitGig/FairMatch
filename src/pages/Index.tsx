import { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import AuthModal from '@/components/AuthModal';
import Sidebar from '@/components/Sidebar';
import BetSlip from '@/components/BetSlip';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Loader2, Calendar, Clock, RefreshCw, Trash2 } from 'lucide-react';
import { fetchPrioritySports } from '@/lib/odds-api';
import { getAllActiveEvents, getAllActiveEventsFromCDN } from '@/lib/events-service';
import { getFromCache, saveToCache, getCacheInfo, clearCache } from '@/lib/cache-manager';
import { SportEvent } from '@/lib/mock-data';
import { useBetSlip, useFilter } from '@/lib/store';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { es, enUS } from 'date-fns/locale';
import { useLanguage } from '@/contexts/LanguageContext';
import { EventBetCountButton } from '@/components/EventBetCountButton';

const EVENTS_PER_PAGE = 50;
const CUTOFF_TIME_MS = 2 * 60 * 1000; // 2 minutos en milisegundos

// Ligas principales de fútbol - SOLO LAS TOP
const MAIN_SOCCER_LEAGUES = new Set([
  // Europa TOP
  'ESP', 'ENG', 'DEU', 'ITA', 'FRA', 'CHAMPIONS_L', 'EUR', 'GBR', 'PRT', 'NLD',
  // Códigos cortos del Backend
  'LA ', 'EPL', 'BUN', 'SER', 'LIG', 'UEF', 'CHA', 'PRI', 'DUT', 'TUR', 'BEL', 'EKS', 'PRE', 'SWI', 'AUS', 'A-L', 'EFL',
  // América TOP
  'ARG', 'BRA', 'MEX', 'USA', 'CONMEBOL',
]);

export default function Index() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { setSelectedEvent, setSelectedOutcome, setCustomOdds, open } = useBetSlip();
  const { selectedLeague, searchQuery } = useFilter();
  const { t, language } = useLanguage();
  const locale = language === 'es' ? es : enUS;
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [events, setEvents] = useState<SportEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [displayCount, setDisplayCount] = useState(EVENTS_PER_PAGE);
  const [refreshing, setRefreshing] = useState(false);
  const [currentTime, setCurrentTime] = useState(Date.now());
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const eventRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Actualizar el tiempo actual cada segundo para filtrar eventos automáticamente
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(Date.now());
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  // Cargar eventos prioritarios (optimizado para ahorrar llamadas)
  const loadEvents = async (forceRefresh = false) => {
    setLoading(true);
    try {
      // Intentar cargar desde caché primero (si no es refresh forzado)
      if (!forceRefresh) {
        const cached = getFromCache();
        if (cached && cached.length > 0) {
          const cacheInfo = getCacheInfo();
          console.log(`📦 Cargados ${cached.length} eventos desde caché (expira en ${cacheInfo.minutesLeft} minutos)`);

          setEvents(cached);
          setLoading(false);

          toast.success(`${cached.length} eventos cargados desde caché`, {
            description: `Próxima actualización en ${cacheInfo.minutesLeft} minutos`,
          });
          return;
        }
      }

      // Cargar desde Firestore (Eventos Reales)
      console.log('🌐 Cargando eventos activos desde Firestore...');
      const allEvents = await getAllActiveEventsFromCDN();

      console.log(`✅ Total de eventos cargados: ${allEvents.length}`);

      if (allEvents.length > 0) {
        // Guardar en caché (2 horas)
        saveToCache(allEvents);
        setEvents(allEvents);

        toast.success(`${allEvents.length} eventos cargados`, {
          description: `Mostrando eventos reales sincronizados.`,
        });
      } else {
        console.warn('⚠️ No active events found in Firestore.');
        setEvents([]);
        toast.info('No hay eventos disponibles', {
          description: 'En este momento no hay eventos activos en la plataforma.',
        });
      }
    } catch (error) {
      console.error('❌ Error loading events:', error);
      console.warn('⚠️ Falling back to MOCK DATA due to error.');
      setEvents(MOCK_EVENTS);
      toast.error('Error al cargar eventos reales', {
        description: 'Mostrando datos de prueba.',
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // Cargar eventos al montar el componente
  useEffect(() => {
    loadEvents();
  }, []);

  // Reset display count cuando cambian los filtros
  useEffect(() => {
    setDisplayCount(EVENTS_PER_PAGE);
  }, [selectedLeague, searchQuery]);

  // Scroll al evento seleccionado cuando cambia
  useEffect(() => {
    if (selectedEventId && eventRefs.current[selectedEventId]) {
      const element = eventRefs.current[selectedEventId];
      if (element) {
        // Scroll suave al evento
        element.scrollIntoView({
          behavior: 'smooth',
          block: 'center'
        });

        // Añadir efecto de highlight temporal
        element.classList.add('ring-2', 'ring-[#00e701]', 'ring-offset-2', 'ring-offset-[#0a0e14]');
        setTimeout(() => {
          element.classList.remove('ring-2', 'ring-[#00e701]', 'ring-offset-2', 'ring-offset-[#0a0e14]');
        }, 2000);
      }
    }
  }, [selectedEventId]);

  const handleOddsClick = (event: SportEvent, outcome: 'home' | 'draw' | 'away') => {
    // Obtener la cuota base según el outcome
    const baseOdds =
      outcome === 'home'
        ? event.baseOdds.home
        : outcome === 'draw'
          ? event.baseOdds.draw || 0
          : event.baseOdds.away;

    // Configurar el BetSlip con el evento y outcome seleccionados
    setSelectedEvent(event);
    setSelectedOutcome(outcome);
    setCustomOdds(Math.max(1.01, baseOdds)); // Inicializar con la cuota base (mínimo 1.01)

    // Abrir el BetSlip
    open(event, outcome);
  };

  const handleEventSelect = (event: SportEvent) => {
    // Marcar el evento como seleccionado
    setSelectedEventId(event.id);

    // Abrir automáticamente el primer outcome (home)
    handleOddsClick(event, 'home');

    // Mostrar toast informativo
    toast.success(t('home.eventSelected'), {
      description: `${event.homeTeam} vs ${event.awayTeam}`,
    });
  };

  const handleRefresh = () => {
    setRefreshing(true);
    loadEvents(true);
  };

  const handleClearCache = () => {
    clearCache();
    toast.success(t('home.cacheCleared'), {
      description: t('home.reloading'),
    });
    setRefreshing(true);
    loadEvents(true);
  };

  // Filtrar eventos automáticamente según el tiempo actual
  // Eliminar eventos que están a menos de 2 minutos de comenzar
  const activeEvents = events.filter(event => {
    // Filtro de cuotas 0.00: Si ambos equipos tienen cuota 0, no mostrar el evento
    if (event.baseOdds.home <= 0 && event.baseOdds.away <= 0) {
      return false;
    }

    const timeUntilKickoff = event.kickoffAt - currentTime;
    return timeUntilKickoff > CUTOFF_TIME_MS;
  });

  // Filtrar eventos según liga seleccionada y búsqueda
  const filteredEvents = activeEvents
    .filter(event => {
      // 1. Filtro de búsqueda (prioridad)
      if (searchQuery.trim() !== '') {
        const query = searchQuery.toLowerCase();
        return (
          event.homeTeam.toLowerCase().includes(query) ||
          event.awayTeam.toLowerCase().includes(query) ||
          event.league.toLowerCase().includes(query) ||
          t(`sidebar.sportsList.${event.sport}`).toLowerCase().includes(query)
        );
      }

      // 2. Filtro de liga (si no hay búsqueda)
      // Si no hay liga seleccionada o es "all", mostrar todos
      if (!selectedLeague || selectedLeague === 'all') {
        return true;
      }

      // Filtro especial para "Próximos"
      if (selectedLeague === 'upcoming') {
        return true;
      }

      // Manejar liga "OTROS" para fútbol
      if (selectedLeague === 'soccer-OTROS' || selectedLeague === 'OTROS') {
        if (event.sport === 'soccer') {
          return !MAIN_SOCCER_LEAGUES.has(event.league);
        }
        return false;
      }

      // Filtrar por deporte-liga
      if (selectedLeague.includes('-')) {
        const [sport, league] = selectedLeague.split('-');
        return event.sport === sport && event.league === league;
      }

      // Filtrar por deporte solo
      return event.sport === selectedLeague;
    })
    .sort((a, b) => a.kickoffAt - b.kickoffAt);

  // Si estamos en modo "Próximos" y NO hay búsqueda, mostrar todos los eventos (paginados)
  const eventsToShow = filteredEvents;

  // Eventos a mostrar (con paginación)
  const displayedEvents = eventsToShow.slice(0, displayCount);
  const hasMore = displayCount < eventsToShow.length;

  const handleLoadMore = () => {
    setDisplayCount(prev => prev + EVENTS_PER_PAGE);
  };

  // Obtener icono del deporte
  const getSportIcon = (sport: string) => {
    const icons: Record<string, string> = {
      soccer: '⚽',
      basketball: '🏀',
      americanfootball: '🏈',
      icehockey: '🏒',
      baseball: '⚾',
      tennis: '🎾',
      mma: '🥊',
      boxing: '🥊',
      cricket: '🏏',
    };
    return icons[sport] || '🎯';
  };

  // Obtener nombre del deporte en español
  const getSportName = (sport: string) => {
    return t(`sidebar.sportsList.${sport}`) || sport;
  };

  // Determinar el título según el contexto
  const getTitle = () => {
    if (searchQuery.trim() !== '') {
      return `${t('sidebar.searchResults')} "${searchQuery}"`;
    }
    if (selectedLeague === 'upcoming') {
      return t('home.upcomingEvents');
    }
    if (!selectedLeague || selectedLeague === 'all') {
      return t('home.allEvents');
    }

    // Si es deporte-liga
    if (selectedLeague.includes('-')) {
      const [sport, league] = selectedLeague.split('-');
      return `${getSportName(sport)} - ${league}`;
    }

    // Si es solo deporte
    return getSportName(selectedLeague);
  };

  // Obtener info del caché
  const cacheInfo = getCacheInfo();

  return (
    <>
      <div className="flex h-screen bg-[#0a0e14]">
        {/* Sidebar */}
        {loading ? (
          <div className="w-80 bg-[#0f1419] border-r border-[#2a3142] flex items-center justify-center">
            <div className="text-center">
              <Loader2 className="h-8 w-8 animate-spin text-[#00e701] mx-auto mb-2" />
              <p className="text-sm text-gray-400">{t('home.loading')}</p>
            </div>
          </div>
        ) : (
          <Sidebar
            events={activeEvents}
            onEventSelect={handleEventSelect}
            selectedEventId={selectedEventId}
          />
        )}

        {/* Main Content - Lista de eventos con paginación */}
        <div className="flex-1 overflow-y-auto">
          <div className="container py-8">
            {loading ? (
              <div className="flex items-center justify-center py-20">
                <div className="text-center">
                  <Loader2 className="h-12 w-12 animate-spin text-[#00e701] mx-auto mb-4" />
                  <p className="text-lg text-white">{t('home.loadingApi')}</p>
                  <p className="text-sm text-gray-400 mt-2">
                    {t('home.loadingDesc')}
                  </p>
                </div>
              </div>
            ) : eventsToShow.length === 0 ? (
              <div className="flex items-center justify-center py-20">
                <div className="text-center">
                  <p className="text-gray-400 text-lg">
                    {t('home.noEvents')}
                  </p>
                  <p className="text-gray-500 text-sm mt-2">
                    {t('home.noEventsDesc')}
                  </p>
                </div>
              </div>
            ) : (
              <div className="max-w-6xl mx-auto space-y-4">
                {/* Header con contador y botones */}
                <div className="mb-6 flex items-center justify-between">
                  <div>
                    <h2 className="text-2xl font-bold text-white mb-2">
                      {getTitle()}
                    </h2>
                    <p className="text-gray-400">
                      {t('home.showingEvents', { count: displayedEvents.length, total: eventsToShow.length })}
                      {cacheInfo.exists && (
                        <span className="ml-2 text-xs text-[#00e701]">
                          • {t('home.cacheValid', { min: cacheInfo.minutesLeft })}
                        </span>
                      )}
                    </p>
                    {selectedLeague === 'upcoming' && (
                      <p className="text-xs text-gray-500 mt-1">
                        {t('home.autoDelete')}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    {/* Botones de caché movidos al panel de admin */}
                  </div>
                </div>

                {/* Grid de eventos */}
                <div className="grid gap-4">
                  {displayedEvents.map((event) => {
                    const timeUntilKickoff = event.kickoffAt - currentTime;
                    const minutesUntilKickoff = Math.floor(timeUntilKickoff / 60000);
                    const isClosingSoon = minutesUntilKickoff <= 5;
                    const isSelected = selectedEventId === event.id;

                    return (
                      <Card
                        key={event.id}
                        ref={(el) => { eventRefs.current[event.id] = el; }}
                        className={`bg-[#1a1f2e] border-[#2a3142] p-3 transition-all ${isSelected ? 'border-[#00e701] shadow-lg shadow-[#00e701]/20' : ''
                          }`}
                      >
                        {/* Header del evento */}
                        <div className="flex items-center gap-3 mb-4">
                          <span className="text-2xl">{getSportIcon(event.sport)}</span>
                          <div className="flex-1">
                            <div className="flex items-center gap-4 text-sm text-gray-400">
                              <div className="flex items-center gap-1">
                                <Calendar className="w-3 h-3" />
                                <span>
                                  {format(new Date(event.kickoffAt), "d 'de' MMM", { locale })}
                                </span>
                              </div>
                              <div className="flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                <span>{format(new Date(event.kickoffAt), 'HH:mm', { locale })}</span>
                              </div>

                              <EventBetCountButton
                                event={event}
                                className="text-[#00e701] hover:text-[#00c001] hover:bg-[#00e701]/10 h-6 px-2 text-xs font-bold"
                                onAuthRequired={() => setAuthModalOpen(true)}
                              />

                              <span className="text-[#00e701] font-semibold">{event.league}</span>
                              {isClosingSoon && (
                                <span className="text-orange-500 font-semibold animate-pulse">
                                  {t('closingSoon', { min: minutesUntilKickoff })}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Cuotas con nombres de equipos */}
                        <div className="flex gap-3">
                          {/* Cuota Local */}
                          <button
                            onClick={() => handleOddsClick(event, 'home')}
                            className="flex-1 min-w-0 bg-[#1a1f2e] border-2 border-[#2a3142] hover:border-[#00e701] rounded-lg p-3 transition-all transform hover:scale-105"
                          >
                            <div className="text-xs text-gray-400 mb-1">{t('home.home')}</div>
                            <div className={`text-white font-bold mb-2 text-base min-h-[2.5rem] ${(event.sport.toLowerCase().includes('basketball') || event.sport.toLowerCase().includes('american')) ? 'truncate' : 'line-clamp-2'}`}>
                              {event.homeTeam}
                            </div>
                            <div className="bg-[#00e701] text-black font-black text-xl py-1 rounded">
                              {event.baseOdds.home.toFixed(2)}
                            </div>
                          </button>

                          {/* Cuota Empate (solo si existe) */}
                          {event.baseOdds.draw && (
                            <button
                              onClick={() => handleOddsClick(event, 'draw')}
                              className="flex-1 min-w-0 bg-[#1a1f2e] border-2 border-[#2a3142] hover:border-[#00e701] rounded-lg p-3 transition-all transform hover:scale-105"
                            >
                              <div className="text-xs text-gray-400 mb-1">{t('home.draw')}</div>
                              <div className="text-white font-bold mb-2 text-base flex items-center justify-center min-h-[2.5rem]">
                                X
                              </div>
                              <div className="bg-[#00e701] text-black font-black text-xl py-1 rounded">
                                {event.baseOdds.draw.toFixed(2)}
                              </div>
                            </button>
                          )}

                          {/* Cuota Visitante */}
                          <button
                            onClick={() => handleOddsClick(event, 'away')}
                            className="flex-1 min-w-0 bg-[#1a1f2e] border-2 border-[#2a3142] hover:border-[#00e701] rounded-lg p-3 transition-all transform hover:scale-105"
                          >
                            <div className="text-xs text-gray-400 mb-1">{t('home.away')}</div>
                            <div className={`text-white font-bold mb-2 text-base min-h-[2.5rem] ${(event.sport.toLowerCase().includes('basketball') || event.sport.toLowerCase().includes('american')) ? 'truncate' : 'line-clamp-2'}`}>
                              {event.awayTeam}
                            </div>
                            <div className="bg-[#00e701] text-black font-black text-xl py-1 rounded">
                              {event.baseOdds.away.toFixed(2)}
                            </div>
                          </button>
                        </div>
                      </Card>
                    );
                  })}
                </div>

                {/* Botón Ver Más */}
                {hasMore && (
                  <div className="flex justify-center mt-8">
                    <Button
                      onClick={handleLoadMore}
                      className="bg-[#00e701] hover:bg-[#00c001] text-black font-bold px-8 py-3"
                    >
                      {t('home.loadMore', { remaining: eventsToShow.length - displayCount })}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* BetSlip */}
      <BetSlip />

      {/* Auth Modal */}
      <AuthModal open={authModalOpen} onOpenChange={setAuthModalOpen} />
    </>
  );
}