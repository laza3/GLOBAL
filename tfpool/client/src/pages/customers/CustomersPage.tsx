import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Crown, Gift, Phone, Plus, Search, Star, UserRound, Users } from 'lucide-react';
import { formatDuration } from '@shared/time';
import { api, qs } from '@/api/client';
import type { CustomerLite, Paged } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Field, Input, Modal, NumberInput, Segmented, Skeleton, Switch, Tabs, Textarea } from '@/components/ui';
import { Pager } from '@/components/Pager';
import { useDebounced } from '@/components/CustomerPicker';
import { useToast } from '@/components/toast';
import { fmtAr, fmtDate, fmtDateTime, initials, relTime } from '@/lib/format';
import '@/styles/tables.css';

interface CustomerRow extends CustomerLite { visits: number; lastVisit: number | null; spent: number | null }

export default function CustomersPage() {
  const { can, me } = useAuth();
  const [tab, setTab] = useState<'clients' | 'top'>('clients');
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [edit, setEdit] = useState<CustomerLite | 'new' | null>(null);
  const q = useDebounced(text.trim());
  const list = useQuery({ queryKey: ['customers', 'list', q, offset], queryFn: () => api.get<Paged<CustomerRow>>(`/customers${qs({ q, stats: true, limit: 25, offset })}`), placeholderData: (p) => p });
  const showSpent = list.data?.items.some((c) => c.spent != null);
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Clients</h1><p>Fiches clients, historique des visites, dépenses et points de fidélité.</p></div>
        <div className="row gap-8">
          {me?.loyalty.enabled ? <Badge tone="brand"><Star size={13} /> Fidélité : 1 point / {fmtAr(me.loyalty.spendPerPoint)}</Badge> : <Badge>Fidélité désactivée</Badge>}
          {can('customers.manage') && <Button variant="primary" onClick={() => setEdit('new')}><Plus size={16} /> Nouveau client</Button>}
        </div>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'clients', label: 'Tous les clients' }, { value: 'top', label: 'Meilleurs clients' }]} />
      {tab === 'clients' ? (
        <div className="card">
          <div className="card-body" style={{ paddingBottom: 8 }}>
            <div className="input-with-icon"><Search size={16} /><Input value={text} onChange={(e) => { setText(e.target.value); setOffset(0); }} placeholder="Rechercher par nom ou téléphone…" /></div>
          </div>
          {list.isLoading ? <div className="card-body"><Skeleton h={220} /></div> : !list.data?.items.length ? (
            <Empty icon={<Users size={24} />} title={q ? 'Aucun client trouvé' : 'Aucun client enregistré'}>{q ? 'Essayez un autre nom ou numéro.' : 'Les clients se créent depuis une session, une commande ou ce bouton.'}</Empty>
          ) : (
            <div className="table-wrap">
              <table className="data responsive">
                <thead><tr><th>Client</th><th>Téléphone</th><th className="r">Visites</th>{showSpent && <th className="r">Dépenses</th>}<th>Dernière visite</th><th className="r">Points</th></tr></thead>
                <tbody>
                  {list.data.items.map((c) => (
                    <tr key={c.id} className="clickable" onClick={() => setOpen(c.id)}>
                      <td><div className="row"><div className="avatar">{initials(c.name)}</div><b>{c.name}</b></div></td>
                      <td className="muted">{c.phone ?? '—'}</td>
                      <td className="r tnum">{c.visits}</td>
                      {showSpent && <td className="r tnum"><b>{c.spent != null ? fmtAr(c.spent) : '—'}</b></td>}
                      <td className="muted">{c.lastVisit ? relTime(c.lastVisit) : '—'}</td>
                      <td className="r">{c.loyaltyPoints > 0 ? <Badge tone="brand"><Star size={12} /> {c.loyaltyPoints}</Badge> : <span className="faint">0</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="card-body" style={{ paddingTop: 0 }}><Pager total={list.data?.total ?? 0} limit={25} offset={offset} onChange={setOffset} /></div>
        </div>
      ) : <TopCustomers onOpen={setOpen} />}
      {open != null && <CustomerDetail id={open} onClose={() => setOpen(null)} onEdit={(c) => { setOpen(null); setEdit(c); }} />}
      {edit && <CustomerModal customer={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function TopCustomers({ onOpen }: { onOpen: (id: number) => void }) {
  const { can } = useAuth();
  const canSpent = can('cash.view', 'finance.view');
  const [by, setBy] = useState<'spent' | 'visits'>(canSpent ? 'spent' : 'visits');
  const q = useQuery({ queryKey: ['customers', 'top', by], queryFn: () => api.get<{ items: CustomerRow[] }>(`/customers/top?by=${by}&limit=10`) });
  return (
    <div className="card">
      <div className="card-head"><div><div className="card-title">Meilleurs clients</div><div className="card-sub">Sur l’ensemble de l’historique</div></div>{canSpent && <Segmented value={by} onChange={setBy} options={[{ value: 'spent', label: 'Par dépenses' }, { value: 'visits', label: 'Par fréquence' }]} />}</div>
      <div className="card-body">
        {q.isLoading ? <Skeleton h={160} /> : !q.data?.items.length ? <Empty icon={<Crown size={24} />} title="Pas encore de classement">Les clients rattachés à des sessions et des paiements apparaîtront ici.</Empty> : q.data.items.map((c, i) => (
          <button key={c.id} className="tx-row btn-block" style={{ background: 'none', border: 0, textAlign: 'left', width: '100%', color: 'inherit' }} onClick={() => onOpen(c.id)}>
            <div className="avatar" style={i < 3 ? { background: 'var(--brand-soft)', color: 'var(--brand-text)' } : undefined}>{i < 3 ? <Crown size={16} /> : i + 1}</div>
            <div className="grow"><b>{c.name}</b><div className="faint" style={{ fontSize: 12 }}>{c.visits} visite{c.visits > 1 ? 's' : ''}{c.lastVisit ? ` · vu ${relTime(c.lastVisit)}` : ''}</div></div>
            <div className="tx-amount">{by === 'spent' ? fmtAr(c.spent ?? 0) : `${c.visits} visites`}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

interface Detail {
  customer: CustomerLite & { isActive: boolean; createdAt: number };
  stats: { visits: number; lastVisit: number | null; sessions: number; orders: number; spent: number | null };
  sessions: { id: number; tableName: string; startedAt: number; endedAt: number | null; status: string; amount: number | null; durationMs: number | null }[];
  orders: { id: number; number: string; status: string; total: number | null; at: number; place: string }[];
  ledger: { id: number; points: number; kind: string; balanceAfter: number; note: string | null; at: number; user: string | null }[];
  invoices?: { id: number; number: string; status: string; total: number; paid: number; at: number }[];
}

function CustomerDetail({ id, onClose, onEdit }: { id: number; onClose: () => void; onEdit: (c: CustomerLite) => void }) {
  const { can } = useAuth();
  const [tab, setTab] = useState<'sessions' | 'orders' | 'invoices' | 'points'>('sessions');
  const [adjust, setAdjust] = useState(false);
  const q = useQuery({ queryKey: ['customers', 'detail', id], queryFn: () => api.get<Detail>(`/customers/${id}`) });
  const d = q.data;
  return (
    <Modal open onClose={onClose} size="wide" title={d?.customer.name ?? 'Client'} subtitle={d ? [d.customer.phone, d.customer.email].filter(Boolean).join(' · ') || 'Aucune coordonnée' : undefined}
      footer={d && can('customers.manage') ? <Button variant="outline" onClick={() => onEdit(d.customer)}>Modifier la fiche</Button> : undefined}>
      {!d ? <Skeleton h={260} /> : (
        <div className="col" style={{ gap: 16 }}>
          <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
            {[
              ['Visites', String(d.stats.visits)], ['Sessions', String(d.stats.sessions)], ['Commandes', String(d.stats.orders)],
              ...(d.stats.spent != null ? [['Dépenses', fmtAr(d.stats.spent)]] : []), ['Dernière visite', d.stats.lastVisit ? fmtDate(d.stats.lastVisit) : '—'],
            ].map(([k, v]) => <div key={k} className="card" style={{ background: 'var(--surface-2)', padding: '12px 14px' }}><div className="eyebrow">{k}</div><div className="tnum" style={{ fontSize: 20, fontWeight: 760, marginTop: 4 }}>{v}</div></div>)}
            <div className="card" style={{ background: 'var(--brand-soft)', padding: '12px 14px', borderColor: 'var(--brand-line)' }}><div className="eyebrow" style={{ color: 'var(--brand-text)' }}>Points fidélité</div><div className="tnum" style={{ fontSize: 22, fontWeight: 790, color: 'var(--brand-text)', marginTop: 4 }}><Star size={17} style={{ verticalAlign: -2 }} /> {d.customer.loyaltyPoints}</div></div>
          </div>
          {d.customer.notes && <div className="muted" style={{ background: 'var(--surface-2)', padding: '10px 14px', borderRadius: 12, fontSize: 14 }}>{d.customer.notes}</div>}
          <Tabs value={tab} onChange={setTab} tabs={[{ value: 'sessions', label: 'Sessions' }, { value: 'orders', label: 'Commandes' }, ...(d.invoices ? [{ value: 'invoices' as const, label: 'Factures' }] : []), { value: 'points', label: 'Points' }]} />
          {tab === 'sessions' && (d.sessions.length ? d.sessions.map((s) => (
            <div key={s.id} className="tx-row"><div className="grow"><b>{s.tableName}</b><div className="faint" style={{ fontSize: 12 }}>{fmtDateTime(s.startedAt)}{s.durationMs != null ? ` · ${formatDuration(s.durationMs)}` : ''}</div></div>{s.status === 'cancelled' ? <Badge tone="bad">Annulée</Badge> : s.amount != null ? <b className="tnum">{fmtAr(s.amount)}</b> : null}</div>
          )) : <div className="faint">Aucune session.</div>)}
          {tab === 'orders' && (d.orders.length ? d.orders.map((o) => (
            <div key={o.id} className="tx-row"><div className="grow"><b>{o.number}</b><div className="faint" style={{ fontSize: 12 }}>{o.place} · {fmtDateTime(o.at)}</div></div>{o.status === 'cancelled' ? <Badge tone="bad">Annulée</Badge> : o.total != null ? <b className="tnum">{fmtAr(o.total)}</b> : null}</div>
          )) : <div className="faint">Aucune commande.</div>)}
          {tab === 'invoices' && d.invoices && (d.invoices.length ? d.invoices.map((i) => (
            <div key={i.id} className="tx-row"><div className="grow"><b>{i.number}</b><div className="faint" style={{ fontSize: 12 }}>{fmtDateTime(i.at)}</div></div><Badge tone={i.status === 'paid' ? 'ok' : 'warn'}>{i.status === 'paid' ? 'Payée' : `Reste ${fmtAr(i.total - i.paid)}`}</Badge><b className="tnum">{fmtAr(i.total)}</b></div>
          )) : <div className="faint">Aucune facture.</div>)}
          {tab === 'points' && (
            <div className="col" style={{ gap: 8 }}>
              {can('loyalty.manage') && <div><Button size="sm" variant="outline" onClick={() => setAdjust(true)}><Gift size={15} /> Ajuster les points</Button></div>}
              {d.ledger.length ? d.ledger.map((l) => (
                <div key={l.id} className="tx-row"><div className="grow"><b>{{ earn: 'Points gagnés', redeem: 'Récompense utilisée', adjust: 'Ajustement', reversal: 'Points retirés' }[l.kind] ?? l.kind}</b><div className="faint" style={{ fontSize: 12 }}>{fmtDateTime(l.at)}{l.note ? ` · ${l.note}` : ''}{l.user ? ` · ${l.user}` : ''}</div></div><b className="tnum" style={{ color: l.points < 0 ? 'var(--bad)' : 'var(--ok)' }}>{l.points > 0 ? '+' : ''}{l.points}</b><span className="faint tnum" style={{ minWidth: 40, textAlign: 'right' }}>{l.balanceAfter}</span></div>
              )) : <div className="faint">Aucun mouvement de points.</div>}
            </div>
          )}
        </div>
      )}
      {adjust && <AdjustModal id={id} onClose={() => setAdjust(false)} />}
    </Modal>
  );
}

function AdjustModal({ id, onClose }: { id: number; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [pts, setPts] = useState<number | null>(null);
  const [neg, setNeg] = useState(false);
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: () => api.post(`/loyalty/customers/${id}/adjust`, { points: (neg ? -1 : 1) * (pts ?? 0), note: note.trim() }),
    onSuccess: () => { toast.success('Points ajustés'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title="Ajuster les points" footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={m.isPending} disabled={!pts || note.trim().length < 3} onClick={() => m.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Segmented value={neg ? 'out' : 'in'} onChange={(v) => setNeg(v === 'out')} options={[{ value: 'in', label: 'Ajouter' }, { value: 'out', label: 'Retirer' }]} />
        <Field label="Points"><NumberInput value={pts} onChange={setPts} min={1} autoFocus /></Field>
        <Field label="Motif (obligatoire)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex. geste commercial" /></Field>
      </div>
    </Modal>
  );
}

function CustomerModal({ customer, onClose }: { customer: (CustomerLite & { isActive?: boolean }) | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: customer?.name ?? '', phone: customer?.phone ?? '', email: customer?.email ?? '', notes: customer?.notes ?? '', isActive: customer?.isActive ?? true });
  const save = useMutation({
    mutationFn: () => (customer ? api.patch(`/customers/${customer.id}`, f) : api.post('/customers', { name: f.name, phone: f.phone, email: f.email, notes: f.notes })),
    onSuccess: () => { toast.success(customer ? 'Fiche mise à jour' : 'Client créé'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Enregistrement impossible'),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title={customer ? 'Modifier le client' : 'Nouveau client'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!f.name.trim()} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Nom"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="Téléphone"><div className="input-with-icon"><Phone size={16} /><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" /></div></Field>
        <Field label="E-mail"><Input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Notes"><Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} rows={3} placeholder="préférences, remarques…" /></Field>
        {customer && <Switch checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label="Client actif" />}
      </div>
    </Modal>
  );
}

void UserRound;
