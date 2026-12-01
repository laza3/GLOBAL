import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Phone, Plus, Search, UserRound, X } from 'lucide-react';
import { api, ApiError, qs } from '@/api/client';
import type { CustomerLite, Paged } from '@/api/types';
import { Button, Field, Input, Notice } from './ui';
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

export function CustomerPicker({
  value, onChange, placeholder = 'Rechercher un client (nom ou téléphone)…', allowFreeName = true, quickCreate = false,
}: {
  value: PickerValue;
  onChange: (v: PickerValue) => void;
  placeholder?: string;
  allowFreeName?: boolean;
  /** Affiche en permanence un bouton « Nouveau client » à côté de la recherche (création sans quitter la page). */
  quickCreate?: boolean;
}) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [dup, setDup] = useState<CustomerLite | null>(null);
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

  const pick = (c: CustomerLite) => {
    onChange({ customer: c, freeName: '' });
    setText('');
    setOpen(false);
    setNewOpen(false);
    setNewName('');
    setNewPhone('');
    setDup(null);
  };
  const openNew = (prefill: string) => {
    setNewName(prefill);
    setNewPhone('');
    setDup(null);
    setOpen(false);
    setNewOpen(true);
  };

  const create = useMutation({
    mutationFn: () => api.post<{ customer: CustomerLite }>('/customers', { name: newName.trim(), phone: newPhone.trim() || null }),
    onSuccess: ({ customer }) => {
      toast.success('Client créé', customer.name);
      void qc.invalidateQueries({ queryKey: ['customers'] });
      pick(customer);
    },
    onError: async (e) => {
      // Numéro déjà enregistré : on propose la fiche existante plutôt qu'un doublon.
      if (e instanceof ApiError && e.status === 409) {
        const id = Number((e.fields as Record<string, unknown> | undefined)?.customerId);
        if (Number.isFinite(id)) {
          try {
            const r = await api.get<Paged<CustomerLite>>(`/customers${qs({ q: newPhone.trim(), limit: 5 })}`);
            const found = r.items.find((c) => c.id === id);
            if (found) return setDup(found);
          } catch {
            /* on retombe sur le message d'erreur */
          }
        }
      }
      toast.fail(e, 'Création impossible');
    },
  });
  const canSubmit = newName.trim().length >= 2 && !create.isPending;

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

  const canCreate = can('customers.manage', 'sessions.operate', 'reservations.manage');

  if (newOpen && canCreate) {
    const submit = () => { if (canSubmit) create.mutate(); };
    const onEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
    return (
      <div className="col" style={{ gap: 12, padding: 14, background: 'var(--surface-2)', border: '1px solid var(--line)', borderRadius: 14 }}>
        <div className="row between">
          <b>Nouveau client</b>
          <Button variant="ghost" size="sm" icon onClick={() => setNewOpen(false)} aria-label="Fermer sans créer"><X size={16} /></Button>
        </div>
        <div className="form-grid">
          <Field label="Nom"><Input value={newName} onChange={(e) => { setNewName(e.target.value); setDup(null); }} onKeyDown={onEnter} autoFocus autoComplete="off" placeholder="ex. Rado" /></Field>
          <Field label="Téléphone (facultatif)"><Input value={newPhone} onChange={(e) => { setNewPhone(e.target.value); setDup(null); }} onKeyDown={onEnter} inputMode="tel" autoComplete="off" placeholder="034 00 000 00" /></Field>
        </div>
        {dup && (
          <Notice tone="warn">
            Ce numéro est déjà enregistré pour <b>{dup.name}</b>.{' '}
            <Button size="sm" variant="outline" onClick={() => pick(dup)}>Utiliser {dup.name}</Button>
          </Notice>
        )}
        <div className="row">
          <Button variant="primary" loading={create.isPending} disabled={!canSubmit} onClick={submit}>Créer et sélectionner</Button>
          <Button variant="ghost" onClick={() => setNewOpen(false)}>Annuler</Button>
        </div>
      </div>
    );
  }

  const items = res.data?.items ?? [];

  return (
    // La liste déroulante est ancrée sur toute la ligne (recherche + bouton), pas seulement sur la case de recherche :
    // sinon, sur téléphone, elle serait trop étroite pour afficher les noms.
    <div ref={box} className="row" style={{ gap: 8, alignItems: 'stretch', position: 'relative' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="input-with-icon">
          <Search size={17} />
          <Input value={text} placeholder={placeholder} onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} autoComplete="off" />
        </div>
      </div>
      {open && (
        <div className="glass" style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, top: 'calc(100% + 6px)', borderRadius: 14, padding: 6, maxHeight: 320, overflowY: 'auto', background: 'var(--glass-bg-strong)' }}>
          {items.map((c) => (
            <button key={c.id} type="button" className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start', height: 48, textAlign: 'left' }} onClick={() => pick(c)}>
              <UserRound size={16} />
              <span className="grow ellipsis">{c.name}</span>
              {c.phone && <span className="faint" style={{ fontSize: 12 }}><Phone size={12} style={{ verticalAlign: -1 }} /> {c.phone}</span>}
            </button>
          ))}
          {!res.isLoading && !items.length && <div className="faint" style={{ padding: '10px 12px', fontSize: 13 }}>{debounced ? 'Aucun client trouvé.' : 'Aucun client enregistré.'}</div>}
          {text.trim().length >= 2 && (
            <>
              {allowFreeName && (
                <button type="button" className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start', height: 44 }} onClick={() => { onChange({ customer: null, freeName: text.trim() }); setOpen(false); setText(''); }}>
                  <UserRound size={16} /> Utiliser « {text.trim()} » sans fiche
                </button>
              )}
              {canCreate && (
                <button type="button" className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start', height: 44, color: 'var(--brand-text)' }} onClick={() => openNew(text.trim())}>
                  <Plus size={16} /> Créer la fiche « {text.trim()} »
                </button>
              )}
            </>
          )}
        </div>
      )}
      {quickCreate && canCreate && (
        <Button variant="outline" style={{ flex: 'none' }} onClick={() => openNew(text.trim())}>
          <Plus size={16} /> Nouveau client
        </Button>
      )}
    </div>
  );
}
