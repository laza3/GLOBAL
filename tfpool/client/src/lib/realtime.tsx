import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';

export type LiveStatus = 'connecting' | 'live' | 'offline';

interface RealtimeCtx {
  status: LiveStatus;
  lastEventAt: number | null;
  online: boolean;
}

const Ctx = createContext<RealtimeCtx>({ status: 'connecting', lastEventAt: null, online: true });
export const useRealtime = () => useContext(Ctx);

/**
 * Synchronisation temps réel : le serveur n'envoie que les « topics » modifiés ; on invalide alors les requêtes
 * correspondantes (clé de requête = [topic, …]) et chaque poste recharge avec SES droits.
 * Au retour de la connexion (après une coupure), tout est rechargé pour se resynchroniser.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const wasDown = useRef(false);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      if (closed) return;
      es = new EventSource('/api/stream');
      es.addEventListener('hello', () => {
        setStatus('live');
        if (wasDown.current) {
          wasDown.current = false;
          void qc.invalidateQueries(); // resynchronisation complète après coupure
        }
      });
      es.addEventListener('change', (ev) => {
        try {
          const { topics, at } = JSON.parse((ev as MessageEvent).data) as { topics: string[]; at: number };
          setLastEventAt(at);
          const set = new Set(topics);
          void qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && set.has(q.queryKey[0]) });
        } catch {
          /* ignore */
        }
      });
      es.onerror = () => {
        wasDown.current = true;
        setStatus('offline');
        es?.close();
        retry = setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      es?.close();
    };
  }, [qc]);

  const value = useMemo(() => ({ status, lastEventAt, online }), [status, lastEventAt, online]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
