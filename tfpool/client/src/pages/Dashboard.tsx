import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Activity, ArrowDownLeft, ArrowUpRight, Banknote, CalendarClock, ConciergeBell, HandCoins, Play, Users } from 'lucide-react';
import clsx from 'clsx';
import { api } from '@/api/client';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Empty, Segmented, Skeleton } from '@/components/ui';
import { PoolTableIcon } from '@/components/icons';
import { useRealtime } from '@/lib/realtime';
import { cap, fmtAr, fmtDateLong, fmtTime, fmtYmd, relTime } from '@/lib/format';
import '@/styles/dashboard.css';

interface Streams { billiard: number; drink: number; food: number; other: number; discount: number; net: number }
interface Tx { id: number; kind: 'payment' | 'refund'; amount: number; status: 'valid' | 'voided'; at: number; invoiceNumber: string; customerName: string | null; method: string; user: string }
interface DashboardData {
  now: number;
  businessDate: string;
  tables: { total: number; occupied: number; available: number; reserved: number; maintenance: number };
  tablesList: { id: number; name: string; status: 'available' | 'occupied' | 'reserved' | 'maintenance'; paused: boolean }[];
  sessionsActive: number;
  upcomingReservations: number;
  pendingOrders: number;
  live: { staffOnline: number; connections: number; lastEventAt: number };
  finance?: {
    revenue: { today: number; week: number; month: number };
    byStream: { today: Streams; week: Streams; month: Streams };
    collected: { today: number; week: number; month: number };
    outstanding: number;
  };
  recentTransactions?: Tx[];
}
type Gran = 'day' | 'week' | 'month';
interface SeriesPoint extends Streams { key: string }

const STREAMS = [
  { key: 'billiard', label: 'Billard', color: 'var(--c-billiard)' },
  { key: 'drink', label: 'Boissons', color: 'var(--c-drink)' },
  { key: 'food', label: 'Restauration', color: 'var(--c-food)' },
  { key: 'other', label: 'Autres', color: 'var(--c-other)' },
] as const;
type StreamKey = (typeof STREAMS)[number]['key'];

const compact = (n: number) => (Math.abs(n) >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.0', '')} M` : Math.abs(n) >= 1000 ? `${Math.round(n / 1000)} k` : String(n));

export default function Dashboard() {
  const { me, can } = useAuth();
  const { lastEventAt } = useRealtime();
  const canFinance = can('dashboard.finance');
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<DashboardData>('/dashboard'), refetchInterval: 60_000 });
  const feed = useQuery({ queryKey: ['activity', 'recent'], queryFn: () => api.get<{ items: { id: number; at: number; username: string | null; action: string; summary: string }[] }>('/activity/recent'), refetchInterval: 60_000 });
  const d = q.data;
  const first = me?.user.displayName.split(' ')[0] ?? '';

  return (
    <div className="dash">
      <div className="page-head">
        <div>
          <h1>Bonjour, {first}</h1>
          <p className="keep">
            {cap(fmtDateLong(Date.now()))} · Voici l’activité de TF POOL en temps réel.
          </p>
        </div>
        {d && (
          <div className="row wrap gap-8">
            <Badge tone="ok" dot>
              {d.live.staffOnline} {d.live.staffOnline > 1 ? 'personnes connectées' : 'personne connectée'}
            </Badge>
            {lastEventAt && <Badge>Dernière activité {relTime(lastEventAt)}</Badge>}
          </div>
        )}
      </div>

      {q.isLoading || !d ? <DashSkeleton /> : (
        <>
          <section className="kpi-grid" aria-label="Indicateurs clés">
            {d.finance && <FinanceKpis d={d} />}
            <Kpi cls={clsx('span-3', 'half')} icon={<Play size={16} />} label="Sessions en cours" value={String(d.sessionsActive)} sub={d.sessionsActive ? `${d.sessionsActive} table${d.sessionsActive > 1 ? 's' : ''} en jeu` : 'Aucune partie en cours'} />
            <Kpi cls={clsx('span-3', 'half')} icon={<PoolTableIcon size={16} />} label="Tables" value={`${d.tables.occupied}`} unit={`/ ${d.tables.total} occupées`} sub={<><b style={{ color: 'var(--ok)' }}>{d.tables.available}</b> disponible{d.tables.available > 1 ? 's' : ''}{d.tables.reserved ? <> · {d.tables.reserved} réservée{d.tables.reserved > 1 ? 's' : ''}</> : null}{d.tables.maintenance ? <> · {d.tables.maintenance} en maintenance</> : null}</>} />
            <Kpi cls={clsx('span-3', 'half')} icon={<CalendarClock size={16} />} label="Réservations à venir" value={String(d.upcomingReservations)} sub="dans les prochaines 24 h" />
            <Kpi cls={clsx('span-3', 'half')} icon={<ConciergeBell size={16} />} label="Commandes en attente" value={String(d.pendingOrders)} sub={d.pendingOrders ? 'à préparer ou à servir' : 'Rien en attente'} />
          </section>

          <div className="dash-cols">
            <div className="dash-stack">
              {canFinance && <RevenueCard />}
              <TablesGlance d={d} />
            </div>
            <div className="dash-stack">
              {d.finance && <BreakdownCard f={d.finance} />}
              {d.recentTransactions && <TransactionsCard txs={d.recentTransactions} />}
              <FeedCard items={feed.data?.items} loading={feed.isLoading} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function DashSkeleton() {
  return (
    <div className="kpi-grid">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="card kpi span-3"><Skeleton h={14} w="55%" /><Skeleton h={34} w="70%" /><Skeleton h={12} w="40%" /></div>
      ))}
    </div>
  );
}

function Kpi({ icon, label, short, value, unit, sub, cls, hero, spark }: { icon: React.ReactNode; label: string; short?: string; value: string; unit?: string; sub?: React.ReactNode; cls?: string; hero?: boolean; spark?: { key: string; v: number }[] }) {
  return (
    <div className={clsx('card kpi anim-up', cls, hero && 'hero')}>
      <div className="k-label">
        <span className="ico">{icon}</span>
        {short ? (
          <>
            <span className="lbl-full">{label}</span>
            <span className="lbl-short">{short}</span>
          </>
        ) : (
          label
        )}
      </div>
      <div className="k-value">
        {value}
        {unit && <small>{unit}</small>}
      </div>
      {sub && <div className="k-sub">{sub}</div>}
      {spark && spark.length > 1 && (
        <div className="spark" aria-hidden>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={spark} margin={{ top: 4, bottom: 0, left: 0, right: 0 }}>
              <defs>
                <linearGradient id="spk" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--brand)" stopOpacity={0.45} />
                  <stop offset="100%" stopColor="var(--brand)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <Area type="monotone" dataKey="v" stroke="var(--brand)" strokeWidth={2} fill="url(#spk)" isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

function FinanceKpis({ d }: { d: DashboardData }) {
  const f = d.finance!;
  const s = useQuery({ queryKey: ['dashboard', 'revenue', 'day'], queryFn: () => api.get<{ series: SeriesPoint[] }>('/dashboard/revenue?granularity=day') });
  const spark = s.data?.series.slice(-10).map((p) => ({ key: p.key, v: p.net }));
  const sub = (collected: number) => (
    <>
      Encaissé : <b style={{ color: 'var(--text)' }}>{fmtAr(collected)}</b>
    </>
  );
  return (
    <>
      <Kpi cls="span-4" hero icon={<Banknote size={16} />} label="Chiffre d’affaires du jour" value={fmtAr(f.revenue.today, false)} unit="Ar" sub={sub(f.collected.today)} spark={spark} />
      <Kpi cls="span-4 half" short="CA · semaine" icon={<Banknote size={16} />} label="Chiffre d’affaires de la semaine" value={fmtAr(f.revenue.week, false)} unit="Ar" sub={sub(f.collected.week)} />
      <Kpi cls="span-4 half" short="CA · mois" icon={<Banknote size={16} />} label="Chiffre d’affaires du mois" value={fmtAr(f.revenue.month, false)} unit="Ar" sub={sub(f.collected.month)} />
    </>
  );
}

/* ───────── Graphique des revenus ───────── */
function RevenueCard() {
  const [gran, setGran] = useState<Gran>('day');
  const [active, setActive] = useState<Record<StreamKey, boolean>>({ billiard: true, drink: true, food: true, other: true });
  const q = useQuery({ queryKey: ['dashboard', 'revenue', gran], queryFn: () => api.get<{ series: SeriesPoint[] }>(`/dashboard/revenue?granularity=${gran}`) });
  const series = q.data?.series ?? [];
  const shown = STREAMS.filter((s) => active[s.key]);
  const total = series.reduce((a, p) => a + shown.reduce((x, s) => x + p[s.key], 0), 0);
  const hasData = series.some((p) => p.billiard || p.drink || p.food || p.other);
  const allOn = Object.values(active).every(Boolean);

  const label = (key: string) => (gran === 'month' ? fmtYmd(key, { month: 'short', year: '2-digit' }) : gran === 'week' ? `sem. ${fmtYmd(key, { day: '2-digit', month: '2-digit' })}` : fmtYmd(key, { day: '2-digit', month: '2-digit' }));

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title">Évolution du chiffre d’affaires</div>
          <div className="card-sub">
            {gran === 'day' ? '14 derniers jours' : gran === 'week' ? '12 dernières semaines' : '12 derniers mois'} · <b style={{ color: 'var(--text)' }}>{fmtAr(total)}</b>
          </div>
        </div>
        <Segmented value={gran} onChange={setGran} options={[{ value: 'day', label: 'Jours' }, { value: 'week', label: 'Semaines' }, { value: 'month', label: 'Mois' }]} />
      </div>
      <div className="card-body">
        <div className="chips" role="group" aria-label="Filtrer par activité">
          <button className={clsx('chip', allOn && 'active')} onClick={() => setActive({ billiard: true, drink: true, food: true, other: true })}>Tout</button>
          {STREAMS.map((s) => (
            <button key={s.key} className={clsx('chip', !allOn && active[s.key] && 'active')} onClick={() => setActive(allOn ? { billiard: false, drink: false, food: false, other: false, [s.key]: true } : { ...active, [s.key]: !active[s.key] })} aria-pressed={active[s.key]}>
              <i className="swatch" style={{ background: s.color }} />
              {s.label}
            </button>
          ))}
        </div>
        <div className="chart-box" style={{ position: 'relative' }}>
          {q.isLoading ? <Skeleton h={280} /> : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={series} margin={{ top: 16, right: 8, left: 0, bottom: 0 }} barCategoryGap="22%">
                <CartesianGrid stroke="var(--line)" vertical={false} />
                <XAxis dataKey="key" tickFormatter={label} tick={{ fill: 'var(--text-3)', fontSize: 12 }} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={14} />
                <YAxis tickFormatter={compact} tick={{ fill: 'var(--text-3)', fontSize: 12 }} axisLine={false} tickLine={false} width={44} domain={[0, (max: number) => Math.max(max, 10000)]} allowDecimals={false} />
                <Tooltip cursor={{ fill: 'var(--glass-highlight)' }} content={<RevenueTip gran={gran} label={label} shown={shown.map((s) => s.key)} />} />
                {shown.map((s, i) => (
                  <Bar key={s.key} dataKey={s.key} stackId="a" fill={s.color} radius={i === shown.length - 1 ? [6, 6, 0, 0] : 0} isAnimationActive animationDuration={500} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          )}
          {!q.isLoading && !hasData && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>
              <div className="muted" style={{ background: 'var(--glass-bg-strong)', padding: '8px 14px', borderRadius: 12, fontSize: 13.5 }}>Aucune vente enregistrée sur cette période</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RevenueTip({ active, payload, label, gran, label: _l, shown }: any) {
  void _l;
  if (!active || !payload?.length) return null;
  const p = payload[0].payload as SeriesPoint;
  const fmt = gran === 'month' ? fmtYmd(p.key, { month: 'long', year: 'numeric' }) : gran === 'week' ? `Semaine du ${fmtYmd(p.key, { day: 'numeric', month: 'long' })}` : fmtYmd(p.key, { weekday: 'long', day: 'numeric', month: 'long' });
  void label;
  const rows = STREAMS.filter((s) => shown.includes(s.key));
  const total = rows.reduce((a, s) => a + p[s.key], 0);
  return (
    <div className="chart-tip">
      <div className="tip-title">{cap(fmt)}</div>
      {rows.map((s) => (
        <div key={s.key} className="tip-row">
          <i className="sw" style={{ background: s.color }} />
          {s.label}
          <b>{fmtAr(p[s.key])}</b>
        </div>
      ))}
      {p.discount !== 0 && <div className="tip-row"><i className="sw" style={{ background: 'var(--c-discount)' }} />Remises<b>{fmtAr(p.discount)}</b></div>}
      <div className="tip-total">Total<b>{fmtAr(total)}</b></div>
    </div>
  );
}

/* ───────── Répartition CA / encaissements ───────── */
function BreakdownCard({ f }: { f: NonNullable<DashboardData['finance']> }) {
  const [p, setP] = useState<'today' | 'week' | 'month'>('today');
  const s = f.byStream[p];
  const gross = s.billiard + s.drink + s.food + s.other;
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title">Répartition du CA</div>
          <div className="card-sub">Billard · boissons · restauration</div>
        </div>
        <Segmented value={p} onChange={setP} options={[{ value: 'today', label: 'Jour' }, { value: 'week', label: 'Sem.' }, { value: 'month', label: 'Mois' }]} />
      </div>
      <div className="card-body">
        <div className="stream-legend">
          {STREAMS.map((x) => (
            <div key={x.key} className="stream-row">
              <i className="sw" style={{ background: x.color }} />
              <span style={{ width: 96 }}>{x.label}</span>
              <div className="bar"><i style={{ width: `${gross ? (s[x.key] / gross) * 100 : 0}%`, background: x.color }} /></div>
              <b>{fmtAr(s[x.key])}</b>
            </div>
          ))}
        </div>
        <hr className="divider" />
        <div className="col" style={{ gap: 8, fontSize: 13.5 }}>
          {s.discount !== 0 && <Line label="Remises accordées" value={fmtAr(s.discount)} />}
          <Line label="Chiffre d’affaires (net)" value={fmtAr(s.net)} strong />
          <Line label="Encaissements (paiements − remboursements)" value={fmtAr(f.collected[p])} />
          <Line label="Reste dû sur les factures ouvertes" value={fmtAr(f.outstanding)} tone={f.outstanding > 0 ? 'warn' : undefined} hint="toutes périodes" />
        </div>
      </div>
    </div>
  );
}

function Line({ label, value, strong, tone, hint }: { label: string; value: string; strong?: boolean; tone?: 'warn'; hint?: string }) {
  return (
    <div className="row between" style={{ gap: 16 }}>
      <span className="muted">{label}{hint && <span className="faint"> · {hint}</span>}</span>
      <b className="tnum" style={{ color: tone === 'warn' ? 'var(--warn)' : strong ? 'var(--text)' : 'var(--text-2)', fontSize: strong ? 15 : undefined }}>{value}</b>
    </div>
  );
}

/* ───────── Tables en direct ───────── */
function TablesGlance({ d }: { d: DashboardData }) {
  const { can } = useAuth();
  const label = { available: 'Disponible', occupied: 'Occupée', reserved: 'Réservée', maintenance: 'Maintenance' } as const;
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title">Tables de billard</div>
          <div className="card-sub">{d.tables.occupied} occupée{d.tables.occupied > 1 ? 's' : ''} · {d.tables.available} disponible{d.tables.available > 1 ? 's' : ''}</div>
        </div>
        {can('tables.view') && <Link to="/tables" className="btn btn-sm btn-ghost">Gérer</Link>}
      </div>
      <div className="card-body">
        {d.tablesList.length === 0 ? (
          <Empty icon={<PoolTableIcon size={24} />} title="Aucune table configurée">Ajoutez vos tables dans les paramètres.</Empty>
        ) : (
          <div className="table-dots">
            {d.tablesList.map((t) => {
              const st = t.paused ? 'paused' : t.status;
              return (
                <div key={t.id} className={clsx('tdot', st)}>
                  <span className="t-name">{t.name}</span>
                  <span className="t-state"><i />{t.paused ? 'En pause' : label[t.status]}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ───────── Transactions & activité ───────── */
function TransactionsCard({ txs }: { txs: Tx[] }) {
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title">Dernières transactions</div>
          <div className="card-sub">Paiements, remboursements et annulations</div>
        </div>
      </div>
      <div className="card-body">
        {txs.length === 0 ? (
          <Empty icon={<HandCoins size={24} />} title="Aucune transaction">Les paiements enregistrés en caisse apparaîtront ici.</Empty>
        ) : (
          txs.map((t) => (
            <div key={t.id} className="tx-row" style={t.status === 'voided' ? { opacity: 0.55 } : undefined}>
              <div className={clsx('tx-ico', t.kind === 'refund' ? 'out' : 'in')}>{t.kind === 'refund' ? <ArrowUpRight size={18} /> : <ArrowDownLeft size={18} />}</div>
              <div className="grow">
                <div className="ellipsis" style={{ fontWeight: 600, fontSize: 14 }}>{t.customerName || t.invoiceNumber}</div>
                <div className="faint" style={{ fontSize: 12 }}>{t.method} · {fmtTime(t.at)} · {t.user}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="tx-amount" style={{ color: t.kind === 'refund' ? 'var(--bad)' : undefined, textDecoration: t.status === 'voided' ? 'line-through' : undefined }}>{t.kind === 'refund' ? '−' : '+'}{fmtAr(t.amount)}</div>
                {t.status === 'voided' && <Badge tone="bad">Annulé</Badge>}
                {t.kind === 'refund' && t.status !== 'voided' && <Badge tone="warn">Remboursement</Badge>}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function FeedCard({ items, loading }: { items?: { id: number; at: number; username: string | null; action: string; summary: string }[]; loading: boolean }) {
  const tone = (a: string) => (/^(payment|refund|cash)/.test(a) ? 'pay' : /^session/.test(a) ? 'session' : /(void|cancel)/.test(a) ? 'bad' : /^(stock|order)/.test(a) ? 'warn' : '');
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title">Activité récente du personnel</div>
          <div className="card-sub">Mise à jour en direct</div>
        </div>
        <Activity size={18} color="var(--text-3)" />
      </div>
      <div className="card-body">
        {loading ? (
          <div className="col"><Skeleton h={34} /><Skeleton h={34} /><Skeleton h={34} /></div>
        ) : !items?.length ? (
          <Empty icon={<Users size={24} />} title="Pas encore d’activité">Les connexions, sessions et opérations du personnel apparaîtront ici.</Empty>
        ) : (
          items.slice(0, 8).map((i) => (
            <div key={i.id} className="feed-item">
              <i className={clsx('feed-dot', tone(i.action))} />
              <div>
                <div className="feed-text">{i.summary}</div>
                <div className="feed-meta">{i.username ?? 'Système'} · {relTime(i.at)}</div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
