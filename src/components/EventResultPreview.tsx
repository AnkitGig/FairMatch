import React from 'react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { User as UserIcon } from 'lucide-react';
import { normalizeTimestamp } from '@/lib/utils';
import { Timestamp } from 'firebase/firestore';

interface EventResultPreviewProps {
  event: {
    id: string;
    homeTeam: string;
    awayTeam: string;
    kickoffAt: Timestamp | Date | string | number;
    league?: string;
    sport?: string;
    status?: string; // 'upcoming' | 'live' | 'finished'
    liveScore?: { home: string; away: string };
  };
  language?: 'es' | 'en';
}

export function EventResultPreview({ event, language = 'es' }: EventResultPreviewProps) {
  const t = (key: string) => key; // Mock translation if needed, or pass simple strings

  const getEventStatusBadge = (status?: string, startTime?: Date | Timestamp | string | number, liveScore?: { home: string; away: string }) => {
    // 1. Prioridad: Si está finalizado
    if (status === 'finished' || status === 'completed') {
      return <Badge className="bg-gray-600 text-white text-[10px] px-1.5 py-0 border-0">{language === 'es' ? 'FINALIZADO' : 'FINISHED'}</Badge>;
    }

    // 2. Prioridad: Si está marcado como live O tiene score
    if (status === 'live' || liveScore) {
      return <Badge className="bg-red-600/90 text-white text-[10px] px-1.5 py-0 animate-pulse border-0">{language === 'es' ? 'EN VIVO' : 'LIVE'}</Badge>;
    }

    // 3. Fallback: Inferencia por tiempo
    if (startTime) {
       const now = new Date();
       const start = normalizeTimestamp(startTime);
       if (now < start) {
         return <Badge className="bg-yellow-600/90 text-white text-[10px] px-1.5 py-0 border-0">{language === 'es' ? 'POR JUGAR' : 'UPCOMING'}</Badge>;
       }
    }

    return <Badge className="bg-gray-500 text-[10px] px-1.5 py-0">{status || 'Unknown'}</Badge>;
  };

  const eventDate = event.kickoffAt ? normalizeTimestamp(event.kickoffAt) : null;
  const formattedDate = eventDate?.toLocaleDateString(language, { day: '2-digit', month: 'short' });
  const formattedTime = eventDate?.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });

  return (
    <Card className="bg-[#1a1f2e] border-[#2a3142] p-0 overflow-hidden w-full max-w-lg mx-auto">
      <div className="p-3 border-b border-[#2a3142] bg-[#1a1f2e]">
        {/* Encabezado Compacto - Estilo MyBets */}
        <div className="flex justify-between items-start mb-2">
          <div className="flex-1 pr-2">
            <div className="text-lg font-bold text-white leading-tight">
              {event.liveScore ? (
                <span className="flex flex-wrap items-center gap-x-2">
                  <span>{event.homeTeam}</span>
                  <span className="text-[#00e701] text-base bg-black/30 px-1.5 rounded border border-[#00e701]/30 whitespace-nowrap">
                    {event.liveScore.home} - {event.liveScore.away}
                  </span>
                  <span>{event.awayTeam}</span>
                </span>
              ) : (
                `${event.homeTeam} vs ${event.awayTeam}`
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400 mt-1">
              {getEventStatusBadge(event.status, event.kickoffAt, event.liveScore)}
              <span>{formattedDate}, {formattedTime}</span>
              {event.league && (
                <span className="text-gray-500">| {event.league}</span>
              )}
            </div>
          </div>
        </div>

        {/* Simulación de datos de apuesta para dar contexto visual (Opcional) */}
        <div className="px-3 mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm opacity-50">
            <div className="text-xs text-gray-500 italic">
                Vista previa de tarjeta de evento (Modo Admin)
            </div>
        </div>
      </div>
    </Card>
  );
}
