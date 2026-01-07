import { SportEvent } from '@/lib/mock-data';
import { useBetSlip } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Calendar, Clock } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { format } from 'date-fns';
import { es, enUS } from 'date-fns/locale';

interface EventCardProps {
  event: SportEvent;
}

// Iconos por deporte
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

export default function EventCard({ event }: EventCardProps) {
  const { open } = useBetSlip();
  const { t, language } = useLanguage();
  const dateLocale = language === 'es' ? es : enUS;

  const kickoffDate = new Date(event.kickoffAt);
  const dateStr = format(kickoffDate, 'd MMM', { locale: dateLocale });
  const timeStr = format(kickoffDate, 'HH:mm', { locale: dateLocale });

  // Verificar si el deporte tiene empate
  const hasDraw = event.baseOdds.draw !== undefined;

  const sportName = t(`sidebar.sportsList.${event.sport}`, { defaultValue: event.sport });

  return (
    <Card className="bg-[#1a1f2e] border-[#2a3142] hover:border-[#00e701]/50 transition-all">
      <div className="p-4">
        {/* Header: Deporte y Categoría */}
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <span className="text-2xl">{SPORT_ICONS[event.sport] || '🎯'}</span>
            <div>
              <p className="text-xs text-gray-400">{sportName}</p>
              <p className="text-xs font-semibold text-[#00e701]">{event.category}</p>
            </div>
          </div>
          <div className="flex items-center gap-3 text-xs text-gray-400">
            <div className="flex items-center gap-1">
              <Calendar className="w-3 h-3" />
              {dateStr}
            </div>
            <div className="flex items-center gap-1">
              <Clock className="w-3 h-3" />
              {timeStr}
            </div>
          </div>
        </div>

        {/* Teams */}
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className={`text-sm font-semibold flex-1 text-right leading-tight ${(event.sport.toLowerCase().includes('basketball') || event.sport.toLowerCase().includes('american')) ? 'whitespace-nowrap truncate' : ''}`}>{event.homeTeam}</div>
          <div className="text-xs text-gray-500 shrink-0 px-1">vs</div>
          <div className={`text-sm font-semibold text-gray-300 flex-1 text-left leading-tight ${(event.sport.toLowerCase().includes('basketball') || event.sport.toLowerCase().includes('american')) ? 'whitespace-nowrap truncate' : ''}`}>{event.awayTeam}</div>
        </div>

        {/* Odds Buttons */}
        <div className={`grid ${hasDraw ? 'grid-cols-3' : 'grid-cols-2'} gap-2`}>
          <Button
            onClick={() => open(event, 'home')}
            className="bg-[#00e701] hover:bg-[#00c001] text-black font-bold flex flex-col items-center py-3 h-auto"
          >
            <span className="text-xs mb-1 truncate w-full px-1">{event.homeTeam}</span>
            <span className="text-lg">{event.baseOdds.home.toFixed(2)}</span>
          </Button>

          {hasDraw && (
            <Button
              onClick={() => open(event, 'draw')}
              className="bg-[#00e701] hover:bg-[#00c001] text-black font-bold flex flex-col items-center py-3 h-auto"
            >
              <span className="text-xs mb-1">{t('events.draw').toUpperCase()}</span>
              <span className="text-lg">{event.baseOdds.draw!.toFixed(2)}</span>
            </Button>
          )}

          <Button
            onClick={() => open(event, 'away')}
            className="bg-[#00e701] hover:bg-[#00c001] text-black font-bold flex flex-col items-center py-3 h-auto"
          >
            <span className="text-xs mb-1 truncate w-full px-1">{event.awayTeam}</span>
            <span className="text-lg">{event.baseOdds.away.toFixed(2)}</span>
          </Button>
        </div>
      </div>
    </Card>
  );
}
