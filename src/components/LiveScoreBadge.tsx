import React, { useEffect, useMemo, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';

type Snapshot = {
  status: string;
  commence_time: string;
  last_update: string | null;
  home: { name: string; score: number | null };
  away: { name: string; score: number | null };
};

type EventMsg =
  | { status: 'connecting' }
  | { ok: true; snapshot: Snapshot }
  | { ok: false; reason?: string; error?: string }
  | { done: true };

export type LiveScoreBadgeProps = {
  home: string;
  away: string;
  sportKey: string;
  scheduledAt?: string; // ISO con zona (-03:00 en AR/BRA si lo tenés)
  pollMs?: number;
  apiBase?: string; // ej: http://localhost:4000
};

export const LiveScoreBadge: React.FC<LiveScoreBadgeProps> = ({
  home,
  away,
  sportKey,
  scheduledAt,
  pollMs = 5000,
  apiBase = ''
}) => {
  const { t } = useLanguage();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);

  const url = useMemo(() => {
    const u = new URL('/api/scores/stream', apiBase || window.location.origin);
    u.searchParams.set('home', home);
    u.searchParams.set('away', away);
    u.searchParams.set('sport_key', sportKey);
    if (scheduledAt) u.searchParams.set('scheduled_at', scheduledAt);
    u.searchParams.set('pollMs', String(pollMs));
    return u.toString();
  }, [home, away, sportKey, scheduledAt, pollMs, apiBase]);

  useEffect(() => {
    const es = new EventSource(url, { withCredentials: false });
    es.onopen = () => setConnected(true);
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as EventMsg;
        if ('snapshot' in data) setSnap(data.snapshot);
        if ('done' in data) es.close();
      } catch { /* ignora payloads no JSON */ }
    };
    es.onerror = () => {
      setConnected(false);
      // El navegador reintenta SSE automáticamente
    };
    return () => es.close();
  }, [url]);

  const getStatusLabel = (s?: string) => {
    if (!s) return t('liveScore.unknown');
    const map: Record<string, string> = {
      not_started: t('liveScore.notStarted'),
      in_progress: t('liveScore.inProgress'),
      halftime: t('liveScore.halftime'),
      completed: t('liveScore.completed'),
      postponed: t('liveScore.postponed'),
      cancelled: t('liveScore.cancelled'),
      unknown: t('liveScore.unknown')
    };
    return map[s] ?? s;
  };

  const s = snap?.status;
  const live = s === 'in_progress' || s === 'halftime';
  const label = getStatusLabel(s);

  return (
    <div className="inline-flex items-center gap-2 rounded-2xl px-3 py-1 border shadow-sm">
      <span className={`text-xs font-semibold ${live ? 'animate-pulse' : ''}`}>
        {label}{connected ? '' : ` · ${t('liveScore.reconnecting')}`}
      </span>
      <span className="text-sm font-medium">
        {snap?.home?.name ?? home}
        {' '}
        <strong>{snap?.home?.score ?? '—'}</strong>
        {' - '}
        <strong>{snap?.away?.score ?? '—'}</strong>
        {' '}
        {snap?.away?.name ?? away}
      </span>
      {snap?.last_update && (
        <span className="text-[11px] opacity-70">
          {t('liveScore.updated')} {new Date(snap.last_update).toLocaleTimeString()}
        </span>
      )}
    </div>
  );
};