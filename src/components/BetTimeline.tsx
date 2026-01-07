import { Card } from '@/components/ui/card';
import { TimelineEvent } from '@/lib/bet-details-service';
import { format } from 'date-fns';
import { es, enUS } from 'date-fns/locale';
import { normalizeTimestamp } from '@/lib/utils';
import { useLanguage } from '@/contexts/LanguageContext';

interface BetTimelineProps {
  events: TimelineEvent[];
}

export default function BetTimeline({ events }: BetTimelineProps) {
  const { t, language } = useLanguage();
  const locale = language === 'es' ? es : enUS;

  return (
    <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
      <h3 className="text-lg font-semibold text-white mb-6 flex items-center gap-2">
        <span>📊</span>
        {t('timeline.title')}
      </h3>

      <div className="space-y-6">
        {events.map((event, index) => (
          <div key={index} className="relative">
            {/* Línea conectora */}
            {index < events.length - 1 && (
              <div className="absolute left-4 top-10 bottom-0 w-0.5 bg-[#2a3142]" />
            )}

            <div className="flex gap-4">
              {/* Icono */}
              <div
                className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-lg ${
                  event.completed
                    ? 'bg-[#00e701]/20 border-2 border-[#00e701]'
                    : 'bg-[#2a3142] border-2 border-[#2a3142]'
                }`}
              >
                {event.icon}
              </div>

              {/* Contenido */}
              <div className="flex-1 pb-6">
                <div className="flex items-start justify-between mb-1">
                  <h4
                    className={`font-semibold ${
                      event.completed ? 'text-white' : 'text-gray-400'
                    }`}
                  >
                    {event.title}
                  </h4>
                  <span className="text-xs text-gray-500">
                    {format(normalizeTimestamp(event.timestamp), "d 'de' MMM, HH:mm", {
                      locale,
                    })}
                  </span>
                </div>
                <p className="text-sm text-gray-400">{event.description}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}