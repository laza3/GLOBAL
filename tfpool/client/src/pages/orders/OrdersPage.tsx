import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CirclePlus, ClipboardList, Coffee, Search, Users } from 'lucide-react';
import clsx from 'clsx';
import { api, qs } from '@/api/client';
import type { LoungeTable, OrderDto, Paged, TableDto } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Empty, Input, Modal, Select, Skeleton, Tabs } from '@/components/ui';
import { Pager } from '@/components/Pager';
import { useDebounced } from '@/components/CustomerPicker';
import { PoolTableIcon } from '@/components/icons';
import { PaymentDialog } from '@/components/PaymentDialog';
import { fmtAr, fmtDateTime, relTime, todayYmd } from '@/lib/format';
import { OrderCard, STATUS, placeOf } from './OrderCard';
import { OrderComposer, type OrderContext } from './Composer';
import { TableSheet } from './TableSheet';
import '@/styles/orders.css';

type Tab = 'salon' | 'suivi' | 'historique';

export default function OrdersPage() {
  const [tab, setTab] = useState<Tab>('salon');
  const active = useQuery({ queryKey: ['orders', 'active'], queryFn: () => api.get<Paged<OrderDto>>('/orders?status=active&limit=100'), refetchInterval: 30_000 });
  const items = active.data?.items ?? [];
  const ready = items.filter((o) => o.status === 'ready').length;
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Commandes</h1><p>Enregistrez ce que les clients consomment, table par table, et suivez la préparation en direct.</p></div>
        <div className="summary-pills">
          <span className="s-pill" style={{ ['--c' as string]: 'var(--warn)' }}><i /> <b>{items.length}</b> en cours</span>
          <span className="s-pill" style={{ ['--c' as string]: 'var(--ok)' }}><i /> <b>{ready}</b> prête{ready > 1 ? 's' : ''} à servir</span>
        </div>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'salon', label: 'Salon' }, { value: 'suivi', label: 'Suivi de la préparation', count: items.length }, { value: 'historique', label: 'Historique' }]} />
      {tab === 'salon' && <Salon />}
      {tab === 'suivi' && <Queue orders={items} loading={active.isLoading} />}
      {tab === 'historique' && <History />}
    </div>
  );
}

/* ───────────── Salon : 12 tables clients + billards + comptoir ───────────── */
function Salon() {
  const { can } = useAuth();
  const [ctx, setCtx] = useState<OrderContext | null>(null);
  const [quick, setQuick] = useState(false);
  const lounge = useQuery({ queryKey: ['lounge', 'list'], queryFn: () => api.get<{ tables: LoungeTable[] }>('/lounge-tables'), refetchInterval: 30_000 });
  const billiards = useQuery({ queryKey: ['tables'], queryFn: () => api.get<{ tables: TableDto[] }>('/tables'), refetchInterval: 30_000 });

  return (
    <div className="col" style={{ gap: 22 }}>
      <div>
        <div className="section-title">Tables clients</div>
        {lounge.isLoading ? <div className="lt-grid">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} h={124} r={20} />)}</div> : !lounge.data?.tables.length ? (
          <div className="card"><Empty icon={<Coffee size={24} />} title="Aucune table client">Ajoutez vos tables dans Paramètres → Tables.</Empty></div>
        ) : (
          <div className="lt-grid">
            {lounge.data.tables.map((t, i) => (
              <button key={t.id} className={clsx('lt-tile', t.status, t.ordersReady > 0 && 'has-ready')} style={{ animationDelay: `${i * 25}ms` }} onClick={() => setCtx({ kind: 'lounge', id: t.id, name: t.name })}>
                <div className="lt-name"><span>{t.name}</span><span className="lt-seats"><Users size={13} />{t.seats}</span></div>
                {t.status === 'occupied' ? (
                  <>
                    <div className="lt-badges">
                      {t.ordersReady > 0 && <Badge tone="ok" dot>{t.ordersReady} prête{t.ordersReady > 1 ? 's' : ''}</Badge>}
                      {t.ordersActive - t.ordersReady > 0 && <Badge tone="warn">{t.ordersActive - t.ordersReady} en cours</Badge>}
                    </div>
                    <div className="lt-total">{fmtAr(t.tab?.remaining ?? 0)}</div>
                    <div className="lt-sub">{t.tab ? `depuis ${relTime(t.tab.since).replace('il y a ', '')}` : 'commandes en cours'}{t.tab?.customerName ? ` · ${t.tab.customerName}` : ''}</div>
                  </>
                ) : <div className="lt-sub" style={{ marginTop: 'auto' }}>Libre · touchez pour commander</div>}
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        <div className="section-title">Billards & comptoir</div>
        <div className="lt-grid">
          {(billiards.data?.tables ?? []).map((t) => {
            const s = t.session;
            return (
              <button key={t.id} className={clsx('lt-tile', s ? 'occupied' : 'free', !s && 'disabled')} disabled={!s}
                onClick={() => s && setCtx({ kind: 'billiard', id: t.id, name: t.name, sessionId: s.id, customerName: s.customerName })} title={s ? undefined : 'Aucune session en cours sur ce billard'}>
                <div className="lt-name"><span>{t.name}</span><PoolTableIcon size={16} /></div>
                {s ? (<><div className="lt-badges"><Badge tone="brand" dot>{s.status === 'paused' ? 'En pause' : 'En jeu'}</Badge></div><div className="lt-total">{fmtAr(s.consumptions)}</div><div className="lt-sub">consommations · {s.customerName ?? 'client de passage'}</div></>) : <div className="lt-sub" style={{ marginTop: 'auto' }}>Pas de session</div>}
              </button>
            );
          })}
          {can('orders.manage') && (
            <button className="lt-tile free" style={{ borderStyle: 'dashed' }} onClick={() => setQuick(true)}>
              <div className="lt-name"><span>Comptoir</span><CirclePlus size={16} /></div>
              <div className="lt-sub" style={{ marginTop: 'auto' }}>Commande sans table / à emporter, encaissée séparément</div>
            </button>
          )}
        </div>
      </div>
      <TableSheet ctx={ctx} onClose={() => setCtx(null)} />
      <OrderComposerQuick open={quick} onClose={() => setQuick(false)} />
    </div>
  );
}

function OrderComposerQuick({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [pay, setPay] = useState<number | null>(null);
  const { can } = useAuth();
  return (
    <>
      <OrderComposer ctx={{ kind: 'counter' }} open={open} onClose={onClose} onCreated={(o) => { if (can('payments.create') && o.invoiceId) setPay(o.invoiceId); }} />
      <PaymentDialog invoiceId={pay} onClose={() => setPay(null)} />
    </>
  );
}

/* ───────────── Suivi : colonnes En attente / En préparation / Prête ───────────── */
function Queue({ orders, loading }: { orders: OrderDto[]; loading: boolean }) {
  const [composer, setComposer] = useState<OrderDto | null>(null);
  const cols: { status: 'pending' | 'preparing' | 'ready'; title: string }[] = [{ status: 'pending', title: 'En attente' }, { status: 'preparing', title: 'En préparation' }, { status: 'ready', title: 'Prêtes à servir' }];
  if (loading) return <div className="kanban">{[0, 1, 2].map((i) => <div key={i} className="k-col"><Skeleton h={120} r={18} /></div>)}</div>;
  const ctxFor = (o: OrderDto): OrderContext => (o.loungeTableId ? { kind: 'lounge', id: o.loungeTableId, name: o.loungeTableName ?? '' } : o.tableId ? { kind: 'billiard', id: o.tableId, name: o.tableName ?? '', sessionId: o.sessionId, customerName: o.customerName } : { kind: 'counter' });
  return (
    <>
      <div className="kanban">
        {cols.map((c) => {
          const list = orders.filter((o) => o.status === c.status);
          return (
            <div key={c.status} className="k-col">
              <div className="k-col-head"><span>{c.title}</span><span className="n">{list.length}</span></div>
              {list.length === 0 ? <div className="faint" style={{ padding: '14px 6px', fontSize: 13.5 }}>Rien ici.</div> : list.map((o) => <OrderCard key={o.id} o={o} onAdd={setComposer} />)}
            </div>
          );
        })}
      </div>
      {composer && <OrderComposer ctx={ctxFor(composer)} open appendTo={composer} onClose={() => setComposer(null)} />}
    </>
  );
}

/* ───────────── Historique ───────────── */
function History() {
  const [status, setStatus] = useState('all');
  const [from, setFrom] = useState(todayYmd());
  const [to, setTo] = useState(todayYmd());
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<OrderDto | null>(null);
  const q = useDebounced(text.trim());
  const list = useQuery({ queryKey: ['orders', 'history', status, from, to, q, offset], queryFn: () => api.get<Paged<OrderDto>>(`/orders${qs({ status, from, to, q, limit: 30, offset })}`), placeholderData: (p) => p });
  const r = <T,>(set: (v: T) => void) => (v: T) => { set(v); setOffset(0); };
  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 8 }}>
        <div className="filters">
          <Input type="date" value={from} onChange={(e) => r(setFrom)(e.target.value)} aria-label="Du" />
          <Input type="date" value={to} onChange={(e) => r(setTo)(e.target.value)} aria-label="Au" />
          <Select value={status} onChange={(e) => r(setStatus)(e.target.value)}><option value="all">Tous les statuts</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select>
          <div className="input-with-icon" style={{ flex: '1 1 180px' }}><Search size={16} /><Input value={text} onChange={(e) => r(setText)(e.target.value)} placeholder="N° de commande ou client…" /></div>
        </div>
      </div>
      {list.isLoading ? <div className="card-body"><Skeleton h={160} /></div> : !list.data?.items.length ? <Empty icon={<ClipboardList size={24} />} title="Aucune commande">Aucune commande sur cette période.</Empty> : (
        <div className="table-wrap">
          <table className="data responsive">
            <thead><tr><th>Commande</th><th>Lieu</th><th>Client</th><th>Heure</th><th className="r">Total</th><th>Statut</th></tr></thead>
            <tbody>
              {list.data.items.map((o) => (
                <tr key={o.id} className={clsx('clickable', o.status === 'cancelled' && 'is-void')} onClick={() => setOpen(o)}>
                  <td><b>{o.number}</b><div className="faint" style={{ fontSize: 12 }}>{o.items.filter((i) => !i.voided).reduce((a, i) => a + i.qty, 0)} article(s)</div></td>
                  <td>{placeOf(o)}</td>
                  <td className="muted">{o.customerName ?? '—'}</td>
                  <td className="muted">{fmtDateTime(o.createdAt)}</td>
                  <td className="r tnum"><b>{fmtAr(o.total)}</b></td>
                  <td><Badge tone={STATUS[o.status].tone} dot>{STATUS[o.status].label}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={list.data?.total ?? 0} limit={30} offset={offset} onChange={setOffset} /></div>
      <Modal open={!!open} onClose={() => setOpen(null)} size="narrow" title={open?.number ?? ''} subtitle={open ? `${placeOf(open)} · ${fmtDateTime(open.createdAt)}` : undefined}>{open && <OrderCard o={open} showPlace={false} />}</Modal>
    </div>
  );
}
