import { useState, useEffect, useMemo } from 'react';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ChevronDown, ChevronRight, Search, X, Clock } from 'lucide-react';
import { SportEvent } from '@/lib/mock-data';
import { useFilter } from '@/lib/store';
import { format } from 'date-fns';
import { es, enUS } from 'date-fns/locale';
import { useLanguage } from '@/contexts/LanguageContext';

interface SidebarProps {
  events: SportEvent[];
  onEventSelect: (event: SportEvent) => void;
  selectedEventId?: string;
}

// Iconos de deportes
const SPORT_ICONS: Record<string, string> = {
  soccer: '⚽',
  basketball: '🏀',
  tennis: '🎾',
  baseball: '⚾',
  americanfootball: '🏈',
  icehockey: '🏒',
  mma: '🥊',
  boxing: '🥊',
  cricket: '🏏',
  rugby_league: '🏉',
  rugby_union: '🏉',
  aussierules: '🏈',
  golf: '⛳',
};

// Banderas de ligas
const LEAGUE_FLAGS: Record<string, string> = {
  // Soccer - Europa (TOP)
  ESP: '🇪🇸',
  ENG: '🏴󠁧󠁢󠁥󠁮󠁧󠁿',
  DEU: '🇩🇪',
  ITA: '🇮🇹',
  FRA: '🇫🇷',
  CHAMPIONS_L: '🏆',
  EUR: '🇪🇺',
  GBR: '🇬🇧',
  PRT: '🇵🇹',
  NLD: '🇳🇱',
  
  // Mapeos de códigos cortos (Backend Sync)
  'LA ': '🇪🇸', // La Liga
  'EPL': '🏴󠁧󠁢󠁥󠁮󠁧󠁿', // Premier League
  'BUN': '🇩🇪', // Bundesliga
  'SER': '🇮🇹', // Serie A
  'LIG': '🇫🇷', // Ligue 1
  'UEF': '🇪🇺', // UEFA
  'CHA': '🏴󠁧󠁢󠁥󠁮󠁧󠁿', // Championship
  'PRI': '🇵🇹', // Primeira Liga
  'DUT': '🇳🇱', // Eredivisie
  'TUR': '🇹🇷', // Turkey
  'BEL': '🇧🇪', // Belgium
  'EKS': '🇵🇱', // Poland
  'PRE': '🏴󠁧󠁢󠁳󠁣󠁴󠁿', // Scotland
  'SWI': '🇨🇭', // Switzerland
  'AUS': '🇦🇹', // Austria
  'A-L': '🇦🇺', // Australia
  'EFL': '🏴󠁧󠁢󠁥󠁮󠁧󠁿', // EFL Cup
  
  // Soccer - América (TOP)
  ARG: '🇦🇷',
  BRA: '🇧🇷',
  MEX: '🇲🇽',
  USA: '🇺🇸',
  CONMEBOL: '🏆',
  
  // Basketball
  NBA: '🏀',
  NCAA: '🎓',
  EUROLEAGUE: '🇪🇺',
  
  // American Football
  NFL: '🏈',
  CFL: '🇨🇦',
  NCAA_FOOTBALL: '🎓',
  
  // Ice Hockey
  NHL: '🏒',
  AHL: '🏒',
  KHL: '🇷🇺',
  
  // Baseball
  MLB: '⚾',
  NPB: '🇯🇵',
  KBO: '🇰🇷',
  
  // MMA/Boxing
  UFC: '🥊',
  BOXING: '🥊',
  BELLATOR: '🥊',
  
  // Tennis
  ATP: '🎾',
  WTA: '🎾',
  GRAND_SLAM: '🏆',
  
  // Cricket
  CRICKET: '🏏',
  IPL: '🇮🇳',
  
  // Rugby
  RUGBY: '🏉',
  NRL: '🇦🇺',
  SUPER_RUGBY: '🏉',
  
  // liga especial para "Otros"
  OTROS: '🌍',
};

// Ligas principales de fútbol - SOLO LAS TOP
// Todo lo demás irá a "Otros" (incluyendo China, Japón, Emiratos, etc.)
const MAIN_SOCCER_LEAGUES = new Set([
  // Europa TOP
  'ESP', 'ENG', 'DEU', 'ITA', 'FRA', 'CHAMPIONS_L', 'EUR', 'GBR', 'PRT', 'NLD',
  // Códigos cortos del Backend
  'LA ', 'EPL', 'BUN', 'SER', 'LIG', 'UEF', 'CHA', 'PRI', 'DUT', 'TUR', 'BEL', 'EKS', 'PRE', 'SWI', 'AUS', 'A-L', 'EFL',
  // América TOP
  'ARG', 'BRA', 'MEX', 'USA', 'CONMEBOL',
]);

// Nombres amigables para las ligas
const LEAGUE_NAMES: Record<string, string> = {
  'LA ': 'La Liga',
  'EPL': 'Premier League',
  'BUN': 'Bundesliga',
  'SER': 'Serie A',
  'LIG': 'Ligue 1',
  'UEF': 'UEFA Competitions',
  'CHA': 'Championship',
  'PRI': 'Primeira Liga',
  'DUT': 'Eredivisie',
  'TUR': 'Süper Lig',
  'BEL': 'Pro League',
  'EKS': 'Ekstraklasa',
  'PRE': 'Premiership',
  'SWI': 'Super League',
  'AUS': 'Bundesliga (AUT)',
  'A-L': 'A-League',
  'EFL': 'EFL Cup',
};

interface GroupedEvents {
  [sport: string]: {
    [league: string]: SportEvent[];
  };
}

export default function Sidebar({ events, onEventSelect }: SidebarProps) {
  const [expandedSports, setExpandedSports] = useState<Set<string>>(new Set(['soccer']));
  const { setSelectedLeague, searchQuery, setSearchQuery } = useFilter();
  const { t, language } = useLanguage();

  const dateLocale = language === 'es' ? es : enUS;
  const dateFormatStr = language === 'es' ? "d 'de' MMMM, HH:mm" : "MMMM d, HH:mm";

  // Calcular eventos filtrados usando useMemo para evitar re-renders innecesarios
  const filteredEvents = useMemo(() => {
    if (searchQuery.trim() === '') {
      return events;
    }
    
    const query = searchQuery.toLowerCase();
    return events.filter(
      (event) =>
        event.homeTeam.toLowerCase().includes(query) ||
        event.awayTeam.toLowerCase().includes(query) ||
        event.league.toLowerCase().includes(query) ||
        t(`sidebar.sportsList.${event.sport}`).toLowerCase().includes(query)
    );
  }, [searchQuery, events, t]);

  const showSearchResults = searchQuery.trim() !== '';

  // Obtener todos los eventos ordenados por fecha
  const upcomingEvents = useMemo(() => {
    return [...events]
      .sort((a, b) => a.kickoffAt - b.kickoffAt);
  }, [events]);

  // Agrupar eventos por deporte y liga usando useMemo
  const groupedEvents: GroupedEvents = useMemo(() => {
    return filteredEvents.reduce((acc, event) => {
      if (!acc[event.sport]) {
        acc[event.sport] = {};
      }
      
      // Si es fútbol y la liga no está en las principales, ponerlo en "OTROS"
      let league = event.league;
      if (event.sport === 'soccer' && !MAIN_SOCCER_LEAGUES.has(event.league)) {
        league = 'OTROS';
      }
      
      if (!acc[event.sport][league]) {
        acc[event.sport][league] = [];
      }
      acc[event.sport][league].push(event);
      return acc;
    }, {} as GroupedEvents);
  }, [filteredEvents]);

  // Auto-expandir deportes cuando hay resultados de búsqueda
  useEffect(() => {
    if (showSearchResults && filteredEvents.length > 0) {
      const sportsWithResults = new Set(filteredEvents.map((e) => e.sport));
      setExpandedSports(sportsWithResults);
    }
  }, [showSearchResults, filteredEvents]);

  const handleUpcomingClick = () => {
    setSelectedLeague('upcoming');
  };

  const handleSportClick = (sport: string) => {
    const newExpanded = new Set(expandedSports);
    if (newExpanded.has(sport)) {
      newExpanded.delete(sport);
    } else {
      newExpanded.add(sport);
    }
    setExpandedSports(newExpanded);
    setSelectedLeague(sport);
  };

  const handleLeagueClick = (sport: string, league: string) => {
    setSelectedLeague(`${sport}-${league}`);
  };

  const handleEventClick = (event: SportEvent) => {
    onEventSelect(event);
  };

  const clearSearch = () => {
    setSearchQuery('');
  };

  return (
    <div className="w-80 bg-[#0f1419] border-r border-[#2a3142] flex flex-col h-screen">
      {/* Buscador */}
      <div className="p-4 border-b border-[#2a3142]">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
          <Input
            type="text"
            placeholder={t('sidebar.searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-10 pr-10 bg-[#1a1f2e] border-[#2a3142] focus:border-[#00e701]"
          />
          {searchQuery && (
            <button
              onClick={clearSearch}
              className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        
        {/* Contador de eventos */}
        <div className="mt-2 text-xs text-gray-400 text-center">
          {filteredEvents.length} {t('sidebar.events')} • {Object.keys(groupedEvents).length} {t('sidebar.sports')}
        </div>
      </div>

      {/* Resultados de búsqueda - Mostrar eventos individuales */}
      <ScrollArea className="flex-1">
        <div className="p-2">
          {showSearchResults && filteredEvents.length > 0 ? (
            // Modo búsqueda: mostrar eventos individuales
            <div className="space-y-2">
              <div className="text-xs text-gray-400 px-2 mb-2">
                {t('sidebar.searchResults')} ({filteredEvents.length})
              </div>
              {filteredEvents.map((event) => {
                const sportIcon = SPORT_ICONS[event.sport] || '🎯';
                const leagueFlag = LEAGUE_FLAGS[event.league] || '';
                const rawLeagueName = t(`sidebar.leagues.${event.league}`, { defaultValue: event.league });
                const leagueName = LEAGUE_NAMES[event.league] || rawLeagueName;
                
                return (
                  <div
                    key={event.id}
                    onClick={() => handleEventClick(event)}
                    className="p-3 bg-[#1a1f2e] hover:bg-[#252d3d] rounded-lg cursor-pointer transition-colors border border-[#2a3142] hover:border-[#00e701]"
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-lg">{sportIcon}</span>
                      <span className="text-xs text-gray-400">{leagueFlag} {leagueName}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className={`text-sm font-medium text-white flex-1 text-right leading-tight ${(event.sport.toLowerCase().includes('basketball') || event.sport.toLowerCase().includes('american')) ? 'whitespace-nowrap truncate' : ''}`}>{event.homeTeam}</div>
                      <div className="text-xs text-gray-400 shrink-0 px-1">vs</div>
                      <div className={`text-sm font-medium text-white flex-1 text-left leading-tight ${(event.sport.toLowerCase().includes('basketball') || event.sport.toLowerCase().includes('american')) ? 'whitespace-nowrap truncate' : ''}`}>{event.awayTeam}</div>
                    </div>
                    <div className="mt-2 text-xs text-[#00e701]">
                      {format(new Date(event.kickoffAt), dateFormatStr, { locale: dateLocale })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : showSearchResults && filteredEvents.length === 0 ? (
            // Sin resultados
            <div className="text-center py-8 text-gray-400 text-sm">
              {t('sidebar.noEventsFound')} "{searchQuery}"
            </div>
          ) : (
            // Modo normal: mostrar sección "Próximos" y deportes/ligas
            <div className="space-y-2">
              {/* Sección "Próximos" - Siempre visible arriba */}
              <div
                onClick={handleUpcomingClick}
                className="p-3 bg-[#1a1f2e] hover:bg-[#252d3d] rounded-lg cursor-pointer transition-colors border border-[#2a3142] hover:border-[#00e701]"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Clock className="h-5 w-5 text-[#00e701]" />
                    <span className="font-semibold text-white">{t('sidebar.upcoming')}</span>
                  </div>
                  <span className="text-xs text-gray-400 bg-[#2a3142] px-2 py-1 rounded">
                    {upcomingEvents.length}
                  </span>
                </div>
                <div className="mt-2 text-xs text-gray-400">
                  {t('sidebar.upcomingDesc')}
                </div>
              </div>

              {/* Deportes y ligas */}
              {Object.keys(groupedEvents).length === 0 ? (
                <div className="text-center py-8 text-gray-400 text-sm">
                  {t('sidebar.noEventsFound')}
                </div>
              ) : (
                Object.entries(groupedEvents)
                  .sort(([sportA], [sportB]) => {
                    if (sportA === 'soccer') return -1;
                    if (sportB === 'soccer') return 1;
                    return sportA.localeCompare(sportB);
                  })
                  .map(([sport, leagues]) => {
                    const sportIcon = SPORT_ICONS[sport] || '🎯';
                    const sportName = t(`sidebar.sportsList.${sport}`, { defaultValue: sport });
                    const isExpanded = expandedSports.has(sport);
                    const eventCount = Object.values(leagues).reduce(
                      (sum, events) => sum + events.length,
                      0
                    );

                    return (
                      <Collapsible key={sport} open={isExpanded} onOpenChange={() => handleSportClick(sport)}>
                        <CollapsibleTrigger className="w-full">
                          <div className="flex items-center justify-between p-3 hover:bg-[#1a1f2e] rounded-lg transition-colors cursor-pointer">
                            <div className="flex items-center gap-2">
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 text-gray-400" />
                              ) : (
                                <ChevronRight className="h-4 w-4 text-gray-400" />
                              )}
                              <span className="text-xl">{sportIcon}</span>
                              <span className="font-semibold text-white">{sportName}</span>
                            </div>
                            <span className="text-xs text-gray-400 bg-[#2a3142] px-2 py-1 rounded">
                              {eventCount}
                            </span>
                          </div>
                        </CollapsibleTrigger>

                        <CollapsibleContent>
                          <div className="ml-4 mt-1 space-y-1">
                            {Object.entries(leagues)
                              .sort(([catA], [catB]) => {
                                // Poner "OTROS" al final
                                if (catA === 'OTROS') return 1;
                                if (catB === 'OTROS') return -1;
                                return catA.localeCompare(catB);
                              })
                              .map(([league, leagueEvents]) => {
                                const leagueFlag = LEAGUE_FLAGS[league] || '🌍';
                                const rawLeagueName = t(`sidebar.leagues.${league}`, { defaultValue: league });
                                const leagueName = LEAGUE_NAMES[league] || rawLeagueName;

                                return (
                                  <div
                                    key={`${sport}-${league}`}
                                    onClick={() => handleLeagueClick(sport, league)}
                                    className="flex items-center justify-between p-2 hover:bg-[#1a1f2e] rounded-lg transition-colors cursor-pointer"
                                  >
                                    <span className="text-sm text-[#00e701] font-medium">
                                      {leagueFlag} {leagueName}
                                    </span>
                                    <span className="text-xs text-gray-500">
                                      {leagueEvents.length}
                                    </span>
                                  </div>
                                );
                              })}
                          </div>
                        </CollapsibleContent>
                      </Collapsible>
                    );
                  })
              )}
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
