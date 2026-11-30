import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, UNAUTHORIZED_EVENT } from '@/api/client';
import { setServerTime } from '@/lib/serverTime';
import type { PermissionKey } from '@shared/permissions';

export interface Me {
  user: { id: number; username: string; displayName: string; roleKey: string; roleName: string; permissions: string[]; mustChangePassword: boolean };
  business: { name: string; tagline: string; address: string; phone: string; email: string; currency: string; businessDayStartHour: number };
  ticket: { header: string; footer: string; paperWidth: 58 | 80; showLogo: boolean; showStaff: boolean; showPhone: boolean };
  cash: { allowPartialPayment: boolean; requireOpenRegister: boolean };
  loyalty: { enabled: boolean; spendPerPoint: number };
  orders: { defaultBillingMode: 'session' | 'separate'; blockOutOfStock: boolean };
  reservations: { holdMinutes: number; defaultDurationMin: number };
  logoFile: string | null;
  serverTime: number;
}

interface AuthCtx {
  me: Me | null;
  loading: boolean;
  can: (...p: PermissionKey[]) => boolean;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const m = await api.get<Me>('/auth/me');
      setServerTime(m.serverTime);
      return m;
    },
    retry: (n, e) => !(e instanceof ApiError && e.status === 401) && n < 2,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    const h = () => {
      qc.setQueryData(['me'], null);
      void qc.cancelQueries();
    };
    window.addEventListener(UNAUTHORIZED_EVENT, h);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, h);
  }, [qc]);

  const me = q.data ?? null;
  const can = useCallback((...p: PermissionKey[]) => !!me && p.some((x) => me.user.permissions.includes(x)), [me]);
  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } finally {
      // 1) l'utilisateur devient « null » sur la MÊME requête (l'interface bascule vers la connexion) ;
      // 2) on purge ensuite toutes les autres données (aucune donnée de l'ancien utilisateur ne reste en mémoire).
      qc.setQueryData(['me'], null);
      void qc.cancelQueries();
      setTimeout(() => {
        qc.removeQueries({ predicate: (query) => query.queryKey[0] !== 'me' && query.queryKey[0] !== 'public-info' });
      }, 50);
    }
  }, [qc]);

  const value = useMemo(() => ({ me, loading: q.isLoading, can, logout }), [me, q.isLoading, can, logout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useAuth = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth hors AuthProvider');
  return v;
};
