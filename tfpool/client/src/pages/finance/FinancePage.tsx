import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Banknote, FileSpreadsheet, FileText, HandCoins, Info, Plus, Receipt, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import clsx from 'clsx';
import { addDays, monthEnd, monthStart } from '@shared/time';
import { api, qs } from '@/api/client';
import type { Paged, PaymentMethod, Supplier } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Field, Input, Modal, Notice, NumberInput, Select, Skeleton, Switch, Tabs } from '@/components/ui';
import { Pager } from '@/components/Pager';
import { useToast } from '@/components/toast';
import { fmtAr, fmtYmd, todayYmd } from '@/lib/format';
import '@/styles/dashboard.css';
import '@/styles/tournaments.css';
import '@/styles/tables.css';

interface Summary {
  period: { from: string; to: string };
  revenue: { billiard: number; drink: number; food: number; other: number; discount: number; net: number };
  cogs: number; grossMargin: number;
  collected: { total: number; byMethod: { methodId: number; name: string; kind: string; payments: number; refunds: number; net: number; count: number }[] };
  outstanding: number;
  expenses: { total: number; operating: number; stockExpenses: number; byCategory: { categoryId: number; name: string; kind: string; total: number; count: number }[] };
  stockPurchases: number; stockLosses: number; estimatedProfit: number; treasuryResult: number;
  activity: { sessions: number; orders: number };
}
interface Point { key: string; revenue: number; collected: number; expenses: number; profit: number }
interface Expense { id: number; categoryId: number; categoryName: string; categoryKind: string; label: string; amount: number; methodName: string | null; paidFromRegister: boolean; supplierName: string | null; date: string; note: string | null; voided: boolean; voidReason: string | null; createdBy: string | null }
interface Cat { id: number; name: string; kind: 'operating' | 'stock'; isActive: boolean }

type Preset = 'today' | '7d' | 'month' | 'lastmonth' | 'year' | 'custom';
const presetRange = (p: Preset, today: string): { from: string; to: string } => {
  if (p === 'today') return { from: today, to: today };
  if (p === '7d') return { from: addDays(today, -6), to: today };
  if (p === 'month') return { from: monthStart(today), to: today };
  if (p === 'lastmonth') { const last = addDays(monthStart(today), -1); return { from: monthStart(last), to: monthEnd(last) }; }
  return { from: `${today.slice(0, 4)}-01-01`, to: today };
};
const compact = (n: number) => (Math.abs(n) >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.0', '')} M` : Math.abs(n) >= 1000 ? `${Math.round(n / 1000)} k` : String(n));
const STREAMS = [['billiard', 'Billard', 'var(--c-billiard)'], ['drink', 'Boissons', 'var(--c-drink)'], ['food', 'Restauration', 'var(--c-food)'], ['other', 'Autres (tournois, divers)', 'var(--c-other)']] as const;

export default function FinancePage() {
  const { can } = useAuth();
  const today = todayYmd();
  const [tab, setTab] = useState<'synthese' | 'depenses'>('synthese');
  const [preset, setPreset] = useState<Preset>('month');
  const [custom, setCustom] = useState({ from: monthStart(today), to: today });
  const { from, to } = preset === 'custom' ? custom : presetRange(preset, today);
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const gran = days <= 31 ? 'day' : days <= 120 ? 'week' : 'month';
  const sum = useQuery({ queryKey: ['finance', 'summary', from, to], queryFn: () => api.get<Summary>(`/finance/summary${qs({ from, to })}`), placeholderData: (p) => p });
  const ser = useQuery({ queryKey: ['finance', 'series', gran, from, to], queryFn: () => api.get<{ series: Point[] }>(`/finance/series${qs({ from, to, granularity: gran })}`), placeholderData: (p) => p });
  const s = sum.data;
  const label = (k: string) => (gran === 'month' ? fmtYmd(k, { month: 'short', year: '2-digit' }) : fmtYmd(k, { day: '2-digit', month: '2-digit' }));
  const exportUrl = (f: 'xlsx' | 'pdf') => `/api/finance/export${qs({ format: f, from, to })}`;

  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Finances</h1><p>Chiffre d’affaires, encaissements, dépenses et bénéfice estimé — quatre notions distinctes, jamais mélangées.</p></div>
        {can('reports.export') && <div className="row gap-8 wrap"><Button variant="outline" onClick={() => window.open(exportUrl('xlsx'))}><FileSpreadsheet size={16} /> Excel</Button><Button variant="outline" onClick={() => window.open(exportUrl('pdf'))}><FileText size={16} /> PDF</Button></div>}
      </div>
      <div className="row between wrap" style={{ gap: 12 }}>
        <div className="chips">
          {([['today', 'Aujourd’hui'], ['7d', '7 jours'], ['month', 'Ce mois'], ['lastmonth', 'Mois dernier'], ['year', 'Cette année'], ['custom', 'Personnalisé']] as [Preset, string][]).map(([k, l]) => <button key={k} className={clsx('chip', preset === k && 'active')} onClick={() => setPreset(k)}>{l}</button>)}
        </div>
        {preset === 'custom' && <div className="row gap-8"><Input type="date" value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })} style={{ width: 160 }} /><span className="muted">→</span><Input type="date" value={custom.to} min={custom.from} onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })} style={{ width: 160 }} /></div>}
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'synthese', label: 'Synthèse' }, ...(can('expenses.manage', 'finance.view') ? [{ value: 'depenses' as const, label: 'Dépenses' }] : [])]} />

      {tab === 'depenses' ? <Expenses from={from} to={to} /> : !s ? <Skeleton h={320} r={22} /> : (
        <>
          <div className="fin-kpis">
            <Kpi icon={<Banknote size={16} />} label="Chiffre d’affaires" value={s.revenue.net} sub={`${s.activity.sessions} sessions · ${s.activity.orders} commandes`} />
            <Kpi icon={<Wallet size={16} />} label="Encaissements" value={s.collected.total} sub="paiements − remboursements" />
            <Kpi icon={<HandCoins size={16} />} label="Reste dû" value={s.outstanding} sub="facturé, pas encore encaissé" warn={s.outstanding > 0} />
            <Kpi icon={<Receipt size={16} />} label="Dépenses" value={s.expenses.total} sub={`dont exploitation ${fmtAr(s.expenses.operating)}`} />
            <Kpi icon={s.estimatedProfit >= 0 ? <TrendingUp size={16} /> : <TrendingDown size={16} />} label="Bénéfice estimé" value={s.estimatedProfit} hero tone={s.estimatedProfit >= 0 ? 'pos' : 'neg'} sub="CA − coût marchandises − exploitation" />
          </div>

          <div className="card">
            <div className="card-head"><div><div className="card-title">Évolution</div><div className="card-sub">{days} jours · par {gran === 'day' ? 'jour' : gran === 'week' ? 'semaine' : 'mois'}</div></div></div>
            <div className="card-body">
              <div className="chart-box" style={{ height: 290 }}>
                {ser.isLoading ? <Skeleton h={280} /> : (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={ser.data?.series ?? []} margin={{ top: 10, right: 8, left: 0, bottom: 0 }} barCategoryGap="24%">
                      <CartesianGrid stroke="var(--line)" vertical={false} />
                      <XAxis dataKey="key" tickFormatter={label} tick={{ fill: 'var(--text-3)', fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={16} />
                      <YAxis tickFormatter={compact} tick={{ fill: 'var(--text-3)', fontSize: 12 }} axisLine={false} tickLine={false} width={46} domain={[0, (m: number) => Math.max(m, 10000)]} />
                      <Tooltip content={({ active, payload }: any) => active && payload?.length ? (
                        <div className="chart-tip"><div className="tip-title">{fmtYmd(payload[0].payload.key, { day: 'numeric', month: 'long', year: 'numeric' })}</div>
                          {[['Chiffre d’affaires', payload[0].payload.revenue, 'var(--c-billiard)'], ['Encaissements', payload[0].payload.collected, 'var(--c-drink)'], ['Dépenses', payload[0].payload.expenses, 'var(--bad)'], ['Bénéfice estimé', payload[0].payload.profit, 'var(--ok)']].map(([l, v, c]) => <div key={l as string} className="tip-row"><i className="sw" style={{ background: c as string }} />{l}<b>{fmtAr(v as number)}</b></div>)}
                        </div>) : null} />
                      <Legend iconType="circle" wrapperStyle={{ fontSize: 12.5, color: 'var(--text-2)' }} />
                      <Bar dataKey="revenue" name="Chiffre d’affaires" fill="var(--c-billiard)" radius={[6, 6, 0, 0]} />
                      <Bar dataKey="expenses" name="Dépenses" fill="var(--bad)" radius={[6, 6, 0, 0]} />
                      <Line dataKey="collected" name="Encaissements" type="monotone" stroke="var(--c-drink)" strokeWidth={2.5} dot={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-2" style={{ alignItems: 'start' }}>
            <div className="card">
              <div className="card-head"><div className="card-title">Chiffre d’affaires par activité</div></div>
              <div className="card-body">
                <div className="stream-legend">
                  {STREAMS.map(([k, l, c]) => <div key={k} className="stream-row"><i className="sw" style={{ background: c }} /><span style={{ width: 150 }}>{l}</span><div className="bar"><i style={{ width: `${s.revenue.net > 0 ? Math.max(0, (s.revenue[k] / (s.revenue.billiard + s.revenue.drink + s.revenue.food + s.revenue.other || 1)) * 100) : 0}%`, background: c }} /></div><b>{fmtAr(s.revenue[k])}</b></div>)}
                </div>
                <hr className="divider" />
                <Row l="Remises accordées" v={fmtAr(s.revenue.discount)} />
                <Row l="Chiffre d’affaires net" v={fmtAr(s.revenue.net)} strong />
                <Row l="Coût des marchandises vendues" v={fmtAr(s.cogs)} />
                <Row l="Marge brute" v={fmtAr(s.grossMargin)} />
              </div>
            </div>
            <div className="card">
              <div className="card-head"><div className="card-title">Moyens de paiement utilisés</div></div>
              <div className="card-body">
                {!s.collected.byMethod.length ? <div className="faint">Aucun encaissement sur la période.</div> : s.collected.byMethod.map((m) => (
                  <div key={m.methodId} className="tx-row"><div className="grow"><b>{m.name}</b><div className="faint" style={{ fontSize: 12 }}>{m.count} opération(s){m.refunds ? ` · remboursé ${fmtAr(m.refunds)}` : ''} · {s.collected.total ? Math.round((m.net / s.collected.total) * 100) : 0} %</div></div><div className="tx-amount">{fmtAr(m.net)}</div></div>
                ))}
              </div>
            </div>
            <div className="card">
              <div className="card-head"><div className="card-title">Dépenses par catégorie</div></div>
              <div className="card-body">
                {!s.expenses.byCategory.length ? <div className="faint">Aucune dépense saisie sur la période.</div> : s.expenses.byCategory.map((c) => <div key={c.categoryId} className="tx-row"><div className="grow"><b>{c.name}</b><div className="faint" style={{ fontSize: 12 }}>{c.kind === 'stock' ? 'achats de stock' : 'exploitation'} · {c.count} écriture(s)</div></div><div className="tx-amount">{fmtAr(c.total)}</div></div>)}
                <hr className="divider" />
                <Row l="Achats de stock (entrées valorisées)" v={fmtAr(s.stockPurchases)} />
                <Row l="Pertes de stock (perdu, cassé, périmé)" v={fmtAr(s.stockLosses)} />
              </div>
            </div>
            <div className="card">
              <div className="card-head"><div className="card-title"><Info size={15} style={{ verticalAlign: -2 }} /> Comment lire ces chiffres</div></div>
              <div className="card-body">
                <div className="defs">
                  <div><b>Chiffre d’affaires</b> : ce qui a été facturé (parties, commandes, tournois), remises déduites, à la date de la prestation.</div>
                  <div><b>Encaissements</b> : l’argent réellement reçu (paiements − remboursements), à la date d’encaissement.</div>
                  <div><b>Reste dû</b> : facturé mais pas encore payé.</div>
                  <div><b>Dépenses d’exploitation</b> : loyer, électricité, eau, salaires, entretien, autres.</div>
                  <div><b>Bénéfice estimé</b> = CA − coût des marchandises vendues − dépenses d’exploitation.</div>
                  <div><b>Trésorerie</b> = encaissements − dépenses − achats de stock : <b className="tnum">{fmtAr(s.treasuryResult)}</b> sur la période.</div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const Row = ({ l, v, strong }: { l: string; v: string; strong?: boolean }) => <div className="row between" style={{ padding: '5px 0', fontSize: 13.5 }}><span className="muted">{l}</span><b className="tnum" style={{ color: strong ? 'var(--text)' : 'var(--text-2)', fontSize: strong ? 15 : undefined }}>{v}</b></div>;

function Kpi({ icon, label, value, sub, hero, tone, warn }: { icon: React.ReactNode; label: string; value: number; sub: string; hero?: boolean; tone?: 'pos' | 'neg'; warn?: boolean }) {
  return (
    <div className={clsx('card kpi anim-up', hero && 'hero profit', tone)}>
      <div className="k-label"><span className="ico">{icon}</span>{label}</div>
      <div className="k-value" style={warn ? { color: 'var(--warn)' } : undefined}>{fmtAr(value, false)}<small>Ar</small></div>
      <div className="k-sub">{sub}</div>
    </div>
  );
}

/* ───────────── Dépenses ───────────── */
function Expenses({ from, to }: { from: string; to: string }) {
  const { can } = useAuth();
  const [catId, setCatId] = useState('');
  const [offset, setOffset] = useState(0);
  const [edit, setEdit] = useState<Expense | 'new' | null>(null);
  const [voidFor, setVoidFor] = useState<Expense | null>(null);
  const [newCat, setNewCat] = useState(false);
  const cats = useQuery({ queryKey: ['finance', 'categories'], queryFn: () => api.get<{ categories: Cat[] }>('/finance/categories') });
  const list = useQuery({ queryKey: ['finance', 'expenses', from, to, catId, offset], queryFn: () => api.get<Paged<Expense> & { sum: number }>(`/finance/expenses${qs({ from, to, categoryId: catId, limit: 40, offset })}`), placeholderData: (p) => p });
  const manage = can('expenses.manage');
  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 8 }}>
        <div className="filters">
          <Select value={catId} onChange={(e) => { setCatId(e.target.value); setOffset(0); }}><option value="">Toutes les catégories</option>{(cats.data?.categories ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          <div className="grow muted" style={{ fontSize: 13.5 }}>Total (hors annulées) : <b className="tnum" style={{ color: 'var(--text)' }}>{fmtAr(list.data?.sum ?? 0)}</b></div>
          {manage && <><Button variant="ghost" size="sm" onClick={() => setNewCat(true)}>Catégorie</Button><Button variant="primary" onClick={() => setEdit('new')}><Plus size={16} /> Dépense</Button></>}
        </div>
      </div>
      {list.isLoading ? <div className="card-body"><Skeleton h={200} /></div> : !list.data?.items.length ? <Empty icon={<Receipt size={24} />} title="Aucune dépense">Saisissez le loyer, l’électricité, l’eau, les salaires, l’entretien…</Empty> : (
        <div className="table-wrap">
          <table className="data responsive">
            <thead><tr><th>Date</th><th>Libellé</th><th>Catégorie</th><th className="r">Montant</th><th /></tr></thead>
            <tbody>
              {list.data.items.map((e) => (
                <tr key={e.id} className={clsx(e.voided && 'is-void')}>
                  <td className="muted">{fmtYmd(e.date, { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                  <td><b>{e.label}</b>{e.paidFromRegister && <> <Badge>Caisse</Badge></>}{e.voided && <div style={{ fontSize: 12, textDecoration: 'none' }} className="faint">Annulée : {e.voidReason}</div>}<div className="faint" style={{ fontSize: 12 }}>{[e.methodName, e.supplierName, e.createdBy].filter(Boolean).join(' · ')}</div></td>
                  <td>{e.categoryName}{e.categoryKind === 'stock' && <div className="faint" style={{ fontSize: 12 }}>achats de stock</div>}</td>
                  <td className="r tnum"><b>{fmtAr(e.amount)}</b></td>
                  <td className="r">{manage && !e.voided && <div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}><Button size="sm" variant="ghost" onClick={() => setEdit(e)}>Modifier</Button><Button size="sm" variant="ghost" style={{ color: 'var(--bad)' }} onClick={() => setVoidFor(e)}>Annuler</Button></div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={list.data?.total ?? 0} limit={40} offset={offset} onChange={setOffset} /></div>
      {edit && <ExpenseModal e={edit === 'new' ? null : edit} cats={(cats.data?.categories ?? []).filter((c) => c.isActive)} onClose={() => setEdit(null)} />}
      {voidFor && <VoidModal e={voidFor} onClose={() => setVoidFor(null)} />}
      {newCat && <CategoryModal onClose={() => setNewCat(false)} />}
    </div>
  );
}

function ExpenseModal({ e, cats, onClose }: { e: Expense | null; cats: Cat[]; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const methods = useQuery({ queryKey: ['payment-methods'], queryFn: () => api.get<{ methods: PaymentMethod[] }>('/payment-methods') });
  const sups = useQuery({ queryKey: ['stock', 'suppliers'], queryFn: () => api.get<{ suppliers: Supplier[] }>('/stock/suppliers'), retry: false });
  const [f, setF] = useState({ categoryId: e?.categoryId ?? cats[0]?.id ?? 0, label: e?.label ?? '', date: e?.date ?? todayYmd(), note: e?.note ?? '' });
  const [amount, setAmount] = useState<number | null>(e?.amount ?? null);
  const [methodId, setMethodId] = useState<number | ''>('');
  const [fromReg, setFromReg] = useState(e?.paidFromRegister ?? false);
  const [supplierId, setSupplierId] = useState<number | ''>('');
  const save = useMutation({
    mutationFn: () => {
      const body = { categoryId: f.categoryId, label: f.label.trim(), amount, date: f.date, note: f.note.trim() || null, paidFromRegister: fromReg, methodId: methodId || null, supplierId: supplierId || null };
      return e ? api.put(`/finance/expenses/${e.id}`, body) : api.post('/finance/expenses', body);
    },
    onSuccess: () => { toast.success(e ? 'Dépense modifiée' : 'Dépense enregistrée'); void qc.invalidateQueries(); onClose(); },
    onError: (er) => toast.fail(er, 'Enregistrement impossible'),
  });
  const locked = !!e?.paidFromRegister;
  return (
    <Modal open onClose={onClose} title={e ? 'Modifier la dépense' : 'Nouvelle dépense'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!f.label.trim() || !amount} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Catégorie"><Select value={f.categoryId} onChange={(ev) => setF({ ...f, categoryId: Number(ev.target.value) })}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}{c.kind === 'stock' ? ' (achats de stock)' : ''}</option>)}</Select></Field>
        <Field label="Libellé"><Input value={f.label} onChange={(ev) => setF({ ...f, label: ev.target.value })} placeholder="ex. Facture JIRAMA — novembre" autoFocus /></Field>
        <div className="form-grid">
          <Field label="Montant" hint={locked ? 'Prélevée dans la caisse : montant figé.' : undefined}><NumberInput value={amount} onChange={setAmount} suffix="Ar" disabled={locked} /></Field>
          <Field label="Date de la dépense"><Input type="date" value={f.date} max={todayYmd()} onChange={(ev) => setF({ ...f, date: ev.target.value })} /></Field>
          <Field label="Payée par"><Select value={methodId} onChange={(ev) => setMethodId(ev.target.value ? Number(ev.target.value) : '')} disabled={fromReg}><option value="">—</option>{(methods.data?.methods ?? []).filter((m) => m.isActive).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
          <Field label="Fournisseur"><Select value={supplierId} onChange={(ev) => setSupplierId(ev.target.value ? Number(ev.target.value) : '')}><option value="">—</option>{(sups.data?.suppliers ?? []).filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        </div>
        {!e && <Switch checked={fromReg} onChange={setFromReg} label={<span>Payée avec les espèces du tiroir-caisse<div className="faint" style={{ fontSize: 12.5 }}>Crée une sortie de caisse (le solde théorique diminue). Nécessite une caisse ouverte.</div></span>} />}
        <Field label="Remarque"><Input value={f.note} onChange={(ev) => setF({ ...f, note: ev.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function VoidModal({ e, onClose }: { e: Expense; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const m = useMutation({ mutationFn: () => api.post(`/finance/expenses/${e.id}/void`, { reason: reason.trim() }), onSuccess: () => { toast.success('Dépense annulée', 'Elle reste visible dans la liste.'); void qc.invalidateQueries(); onClose(); }, onError: (er) => toast.fail(er) });
  return (
    <Modal open onClose={onClose} size="narrow" title="Annuler la dépense" subtitle={`${e.label} — ${fmtAr(e.amount)}`} footer={<><Button variant="ghost" onClick={onClose}>Retour</Button><Button variant="danger" loading={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate()}>Annuler la dépense</Button></>}>
      <Field label="Motif (obligatoire)"><Input value={reason} onChange={(ev) => setReason(ev.target.value)} autoFocus /></Field>
    </Modal>
  );
}

function CategoryModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const m = useMutation({ mutationFn: () => api.post('/finance/categories', { name: name.trim(), kind: 'operating' }), onSuccess: () => { toast.success('Catégorie créée'); void qc.invalidateQueries({ queryKey: ['finance'] }); onClose(); }, onError: (er) => toast.fail(er) });
  return (
    <Modal open onClose={onClose} size="narrow" title="Nouvelle catégorie de dépense" footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={m.isPending} disabled={!name.trim()} onClick={() => m.mutate()}>Créer</Button></>}>
      <Field label="Nom"><Input value={name} onChange={(ev) => setName(ev.target.value)} placeholder="ex. Publicité, Assurance…" autoFocus /></Field>
    </Modal>
  );
}

void useMemo;
void Notice;
