import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Phone, Plus, Search, UserRound, X } from 'lucide-react';
import { api, qs } from '@/api/client';
import type { CustomerLite, Paged } from '@/api/types';
import { Button, Field, Input } from './ui';
import { useToast } from './toast';
import { useAuth } from '@/auth/AuthContext';

export interface PickerValue {
  customer: CustomerLite | null;
  /** Nom simple saisi sans fiche client (client de passage). */
  freeName: string;
}
export const emptyPicker: PickerValue = { customer: null, freeName: '' };

export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function CustomerPicker({ value, onChange, placeholder = 'Rechercher un client (nom ou téléphone)…', allowFreeName = true }: { value: PickerValue; onChange: (v: PickerValue) => void; placeholder?: string; allowFreeName?: boolean }) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [phone, setPhone] = useState('');
  const debounced = useDebounced(text.trim());
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const box = useRef<HTMLDivElement>(null);

  const res = useQuery({
    queryKey: ['customers', 'search', debounced],
    queryFn: () => api.get<Paged<CustomerLite>>(`/customers${qs({ q: debounced, limit: 6 })}`),
    enabled: open && !value.customer,
    staleTime: 5000,
  });

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const create = useMutation({
    mutationFn: () => api.post<{ customer: CustomerLite }>('/customers', { name: text.trim(), phone: phone.trim() || null }),
    onSuccess: ({ customer }) => {
      toast.success('Client créé', customer.name);
      void qc.invalidateQueries({ queryKey: ['customers'] });
      onChange({ customer, freeName: '' });
      setText('');
      setPhone('');
      setCreating(false);
      setOpen(false);
    },
    onError: (e) => toast.fail(e, 'Création impossible'),
  });

  if (value.customer || value.freeName) {
    return (
      <div className="row" style={{ padding: '8px 12px', background: 'var(--surface-2)', border: '1px solid var(--line)', borderRadius: 12 }}>
        <div className="avatar brand" style={{ width: 32, height: 32, borderRadius: 10 }}>
          <UserRound size={16} />
        </div>
        <div className="grow">
          <div style={{ fontWeight: 650 }}>{value.customer?.name ?? value.freeName}</div>
          <div className="faint" style={{ fontSize: 12 }}>{value.customer ? (value.customer.phone ?? 'Sans téléphone') : 'Client de passage (sans fiche)'}</div>
        </div>
        <Button variant="ghost" size="sm" icon onClick={() => onChange(emptyPicker)} aria-label="Retirer le client">
          <X size={16} />
        </Button>
      </div>
    );
  }

  const items = res.data?.items ?? [];
  const canCreate = can('customers.manage', 'sessions.operate', 'reservations.manage');

  return (
    <div ref={box} style={{ position: 'relative' }}>
      <div className="input-with-icon">
        <Search size={17} />
        <Input value={text} placeholder={placeholder} onChange={(e) => { setText(e.target.value); setOpen(true); setCreating(false); }} onFocus={() => setOpen(true)} autoComplete="off" />
      </div>
      {open && (
        <div className="glass" style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, top: 'calc(100% + 6px)', borderRadius: 14, padding: 6, maxHeight: 320, overflowY: 'auto', background: 'var(--glass-bg-strong)' }}>
          {items.map((c) => (
            <button key={c.id} type="button" className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start', height: 48, textAlign: 'left' }} onClick={() => { onChange({ customer: c, freeName: '' }); setOpen(false); setText(''); }}>
              <UserRound size={16} />
              <span className="grow ellipsis">{c.name}</span>
              {c.phone && <span className="faint" style={{ fontSize: 12 }}><Phone size={12} style={{ verticalAlign: -1 }} /> {c.phone}</span>}
            </button>
          ))}
          {!res.isLoading && !items.length && <div className="faint" style={{ padding: '10px 12px', fontSize: 13 }}>{debounced ? 'Aucun client trouvé.' : 'Aucun client enregistré.'}</div>}
          {text.trim().length >= 2 && !creating && (
            <>
              {allowFreeName && (
                <button type="button" className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start', height: 44 }} onClick={() => { onChange({ customer: null, freeName: text.trim() }); setOpen(false); setText(''); }}>
                  <UserRound size={16} /> Utiliser « {text.trim()} » sans fiche
                </button>
              )}
              {canCreate && (
                <button type="button" className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start', height: 44, color: 'var(--brand-text)' }} onClick={() => setCreating(true)}>
                  <Plus size={16} /> Créer la fiche « {text.trim()} »
                </button>
              )}
            </>
          )}
          {creating && (
            <div className="col" style={{ padding: 10, gap: 10 }}>
              <Field label="Téléphone (facultatif)">
                <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="034 00 000 00" autoFocus />
              </Field>
              <div className="row">
                <Button variant="primary" size="sm" loading={create.isPending} onClick={() => create.mutate()}>Créer « {text.trim()} »</Button>
                <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>Annuler</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
