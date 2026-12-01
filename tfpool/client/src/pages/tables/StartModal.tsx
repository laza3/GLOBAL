import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Play, Plus, UserPlus, X } from 'lucide-react';
import { api, ApiError } from '@/api/client';
import type { Plan, TableDto } from '@/api/types';
import { Button, Field, Input, Modal, Segmented, Select } from '@/components/ui';
import { CustomerPicker, emptyPicker, type PickerValue } from '@/components/CustomerPicker';
import { useToast } from '@/components/toast';
import { fmtAr } from '@/lib/format';

export function Stepper({ value, onChange, min = 1, max = 12 }: { value: number; onChange: (n: number) => void; min?: number; max?: number }) {
  return (
    <div className="stepper">
      <Button variant="ghost" size="sm" icon onClick={() => onChange(Math.max(min, value - 1))} disabled={value <= min} aria-label="Moins"><Minus size={16} /></Button>
      <b>{value}</b>
      <Button variant="ghost" size="sm" icon onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max} aria-label="Plus"><Plus size={16} /></Button>
    </div>
  );
}

/** Liste de joueurs nommés (facultatif) : clients existants ou simples prénoms. */
export function PlayersEditor({ players, onChange }: { players: { customerId: number | null; name: string }[]; onChange: (p: { customerId: number | null; name: string }[]) => void }) {
  const [pick, setPick] = useState<PickerValue>(emptyPicker);
  const [free, setFree] = useState('');
  return (
    <div className="col" style={{ gap: 10 }}>
      {players.length > 0 && (
        <div className="chips">
          {players.map((p, i) => (
            <span key={i} className="chip active" style={{ paddingRight: 6 }}>
              {p.name}
              <button className="btn btn-ghost btn-sm btn-icon" style={{ height: 24, width: 24 }} onClick={() => onChange(players.filter((_, j) => j !== i))} aria-label={`Retirer ${p.name}`}><X size={13} /></button>
            </span>
          ))}
        </div>
      )}
      <CustomerPicker value={pick} allowFreeName={false} placeholder="Ajouter un joueur (client existant)…" onChange={(v) => { if (v.customer) { onChange([...players, { customerId: v.customer.id, name: v.customer.name }]); setPick(emptyPicker); } }} />
      <div className="row">
        <Input value={free} onChange={(e) => setFree(e.target.value)} placeholder="ou saisir un prénom" onKeyDown={(e) => { if (e.key === 'Enter' && free.trim()) { onChange([...players, { customerId: null, name: free.trim() }]); setFree(''); } }} />
        <Button variant="outline" disabled={!free.trim()} onClick={() => { onChange([...players, { customerId: null, name: free.trim() }]); setFree(''); }}><UserPlus size={16} /> Ajouter</Button>
      </div>
    </div>
  );
}

export function StartModal({ table, open, onClose }: { table: TableDto; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [picker, setPicker] = useState<PickerValue>(emptyPicker);
  const [players, setPlayers] = useState<{ customerId: number | null; name: string }[]>([]);
  const [count, setCount] = useState(2);
  const [planId, setPlanId] = useState<number | ''>('');
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'hourly' | 'block'>('hourly');
  const plans = useQuery({ queryKey: ['tariffs', 'plans'], queryFn: () => api.get<{ plans: Plan[] }>('/tariffs/plans'), enabled: open, staleTime: 60_000 });

  useEffect(() => {
    if (open) { setPicker(emptyPicker); setPlayers([]); setCount(2); setPlanId(''); setNote(''); setMode('hourly'); }
  }, [open]);

  const start = useMutation({
    mutationFn: (extra: object) => api.post('/sessions/start', {
      tableId: table.id, customerId: picker.customer?.id ?? null, customerName: picker.freeName || null, playersCount: Math.max(count, players.length, 1),
      players: players.length ? players : undefined, planId: planId || null, note: note.trim() || null, billingMode: mode, ...extra,
    }),
    onSuccess: () => { toast.success(`${table.name} : partie démarrée`, picker.customer?.name ?? picker.freeName ?? undefined); void qc.invalidateQueries(); onClose(); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'table_reserved') {
        if (window.confirm(`${e.message}\nDémarrer quand même ?`)) start.mutate({ ignoreReservation: true });
      } else toast.fail(e, 'Démarrage impossible');
    },
  });

  const activePlans = (plans.data?.plans ?? []).filter((p) => p.isActive);
  const chosen = planId ? activePlans.find((p) => p.id === planId) : activePlans.find((p) => p.isDefault);
  const half = chosen?.tiers[0]?.price ?? 0;
  const hour = chosen?.tiers[chosen.tiers.length - 1]?.price ?? 0;
  return (
    <Modal open={open} onClose={onClose} title={`Démarrer — ${table.name}`} subtitle="Tout est facultatif : vous pouvez aussi ajouter le client plus tard."
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" size="lg" loading={start.isPending} onClick={() => start.mutate({})}><Play size={18} fill="currentColor" /> Démarrer la partie</Button></>}>
      <div className="col" style={{ gap: 16 }}>
        <Field label="Client"><CustomerPicker value={picker} onChange={setPicker} /></Field>
        {chosen?.openTime && (
          <Field label="Durée" hint={mode === 'hourly' ? `Le client paie le temps joué : ${fmtAr(half)} jusqu’à 30 min, puis ${fmtAr(hour)} l’heure (${fmtAr(Math.round(hour / 2))} par demi-heure entamée).` : `Le client a annoncé 30 minutes : ${fmtAr(half)} chaque demi-heure entamée (30 + 30 min = ${fmtAr(half * 2)}).`}>
            <Segmented value={mode} onChange={setMode} block options={[{ value: 'hourly', label: 'Heure non définie' }, { value: 'block', label: '30 minutes' }]} />
          </Field>
        )}
        <div className="row between">
          <div><div className="label">Nombre de joueurs</div><div className="faint" style={{ fontSize: 12 }}>Informatif (le tarif est par table)</div></div>
          <Stepper value={Math.max(count, players.length || 1)} onChange={setCount} />
        </div>
        <Field label="Joueurs nommés (facultatif)"><PlayersEditor players={players} onChange={setPlayers} /></Field>
        {activePlans.length > 1 && (
          <Field label="Tarif" hint="« Automatique » applique le tarif particulier en vigueur (horaires, jours) sinon le tarif de la table / par défaut.">
            <Select value={planId} onChange={(e) => setPlanId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">Automatique</option>
              {activePlans.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.tiers.map((x) => fmtAr(x.price, false)).join(' / ')} Ar</option>)}
            </Select>
          </Field>
        )}
        <Field label="Remarque"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex. anniversaire, tournoi amical…" /></Field>
      </div>
    </Modal>
  );
}
