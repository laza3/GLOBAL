import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { useAuth } from '@/auth/AuthContext';

/** Pastilles de la navigation (commandes en attente, etc.). Alimentées par le tableau de bord (déjà temps réel). */
export function useBadgeCounts(): Record<string, number> {
  const { can } = useAuth();
  const q = useQuery({
    queryKey: ['dashboard', 'badges'],
    queryFn: () => api.get<{ pendingOrders: number }>('/dashboard'),
    enabled: can('dashboard.view'),
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
  return { '/commandes': q.data?.pendingOrders ?? 0 };
}
