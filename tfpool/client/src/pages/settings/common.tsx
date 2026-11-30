import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { useToast } from '@/components/toast';

export interface DayHours { closed: boolean; open: string; close: string }
export interface Settings {
  business: { name: string; tagline: string; address: string; phone: string; email: string; currency: string; businessDayStartHour: number };
  hours: { days: DayHours[] };
  cash: { allowPartialPayment: boolean; requireOpenRegister: boolean; discountRounding: number; defaultFloat: number };
  orders: { defaultBillingMode: 'session' | 'separate'; blockOutOfStock: boolean };
  loyalty: { enabled: boolean; spendPerPoint: number };
  ticket: { header: string; footer: string; paperWidth: 58 | 80; showLogo: boolean; showStaff: boolean; showPhone: boolean };
  backup: { enabled: boolean; everyHours: number; keep: number; extraDirectory: string };
  reservations: { holdMinutes: number; defaultDurationMin: number };
  appearance: { logoFile: string | null };
}

export function useSettings() {
  return useQuery({ queryKey: ['settings', 'all'], queryFn: () => api.get<{ settings: Settings }>('/settings'), staleTime: 30_000 });
}

export function useSaveSection<K extends keyof Settings>(section: K, okMessage = 'Paramètres enregistrés') {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (value: Settings[K]) => api.put(`/settings/${section}`, value),
    onSuccess: () => {
      toast.success(okMessage);
      void qc.invalidateQueries({ queryKey: ['settings'] });
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (e) => toast.fail(e, 'Enregistrement impossible'),
  });
}

export const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
export const DAYS_SHORT = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];

export function SectionCard({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title">{title}</div>
          {subtitle && <div className="card-sub">{subtitle}</div>}
        </div>
        {actions}
      </div>
      <div className="card-body">{children}</div>
    </div>
  );
}
