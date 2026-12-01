import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, ConciergeBell, Clock, Pause, Pencil, Play, Settings2, Square, TriangleAlert, User, Users, Wrench, Wallet } from 'lucide-react';
import clsx from 'clsx';
import { computeSessionPrice, nextPriceStep } from '@shared/pricing';
import { formatClock, formatDuration } from '@shared/time';
import { api, ApiError } from '@/api/client';
import type { Plan, SessionDto, TableDto } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { setServerTime } from '@/lib/serverTime';
import { useNow } from '@/lib/useTick';
import { fmtAr, fmtTime } from '@/lib/format';
import { Button, ConfirmDialog, Empty, Modal, Notice, Skeleton, Tabs } from '@/components/ui';
import { PoolTableIcon } from '@/components/icons';
import { useToast } from '@/components/toast';
import { PaymentDialog } from '@/components/PaymentDialog';
import { StartModal } from './StartModal';
import { OrderComposer } from '../orders/Composer';
import { EndModal } from './EndModal';
import { EditSessionModal } from './EditSessionModal';
import { SessionHistory } from './SessionHistory';
import '@/styles/tables.css';

interface TablesResponse { now: number; tables: TableDto[] }

export function liveElapsed(s: SessionDto, now: number) {
  const end = s.status === 'paused' && s.pausedAt ? s.pausedAt : now;
  return Math.max(0, end - s.startedAt - s.pausedTotalMs);
}

export default function TablesPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<'salle' | 'historique'>('salle');
  const q = useQuery({
    queryKey: ['tables'],
    queryFn: async () => {
      const r = await api.get<TablesResponse>('/tables');
      setServerTime(r.now);
      return r;
    },
    refetchInterval: 30_000,
  });
  const plans = useQuery({ queryKey: ['tariffs', 'plans'], queryFn: () => api.get<{ plans: Plan[] }>('/tariffs/plans'), staleTime: 60_000 });
  const tables = q.data?.tables ?? [];
  const [payInvoice, setPayInvoice] = useState<number | null>(null);
  const defaultPlan = plans.data?.plans.find((p) => p.isDefault) ?? null;

  const counts = useMemo(() => {
    const c = { occupied: 0, available: 0, reserved: 0, maintenance: 0 };
    for (const t of tables) c[t.status]++;
    return c;
  }, [tables]);

  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Salle</h1>
          <p>Démarrez et terminez les parties en un geste. Les montants suivent la grille tarifaire figée au démarrage de chaque session.</p>
        </div>
        <div className="summary-pills">
          <span className="s-pill" style={{ ['--c' as string]: 'var(--brand)' }}><i /> <b>{counts.occupied}</b> occupée{counts.occupied > 1 ? 's' : ''}</span>
          <span className="s-pill" style={{ ['--c' as string]: 'var(--ok)' }}><i /> <b>{counts.available}</b> disponible{counts.available > 1 ? 's' : ''}</span>
          {counts.reserved > 0 && <span className="s-pill" style={{ ['--c' as string]: 'var(--info)' }}><i /> <b>{counts.reserved}</b> réservée{counts.reserved > 1 ? 's' : ''}</span>}
          {counts.maintenance > 0 && <span className="s-pill" style={{ ['--c' as string]: 'var(--text-3)' }}><i /> <b>{counts.maintenance}</b> en maintenance</span>}
        </div>
      </div>

      {can('sessions.history') && (
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'salle', label: 'Salle en direct' }, { value: 'historique', label: 'Historique des sessions' }]} />
      )}

      {tab === 'salle' ? (
        q.isLoading ? (
          <div className="tables-grid">{[0, 1, 2].map((i) => <div key={i} className="tcard"><Skeleton h={28} w="50%" /><Skeleton h={124} r={20} /><Skeleton h={48} r={14} /></div>)}</div>
        ) : q.isError ? (
          <Notice tone="bad" icon={<TriangleAlert size={18} />}>Impossible de charger les tables. {(q.error as ApiError).message}</Notice>
        ) : tables.length === 0 ? (
          <div className="card"><Empty icon={<PoolTableIcon size={26} />} title="Aucune table configurée">Ajoutez vos tables de billard dans Paramètres → Tables.</Empty></div>
        ) : (
          <div className="tables-grid">
            {tables.map((t, i) => <TableCard key={t.id} t={t} idx={i} defaultPlan={defaultPlan} onPay={setPayInvoice} />)}
          </div>
        )
      ) : (
        <SessionHistory onPay={setPayInvoice} />
      )}
      <PaymentDialog invoiceId={payInvoice} onClose={() => setPayInvoice(null)} />
    </div>
  );
}

function TableCard({ t, idx, defaultPlan, onPay }: { t: TableDto; idx: number; defaultPlan: Plan | null; onPay: (id: number) => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const now = useNow();
  const [startOpen, setStartOpen] = useState(false);
  const [endOpen, setEndOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [orderOpen, setOrderOpen] = useState(false);
  const [reservedAsk, setReservedAsk] = useState<{ name: string; at: number } | null>(null);
  const s = t.session;
  const canOperate = can('sessions.operate');

  const refresh = () => qc.invalidateQueries();
  const quickStart = useMutation({
    mutationFn: (body: object) => api.post('/sessions/start', { tableId: t.id, playersCount: 2, ...body }),
    onSuccess: () => { toast.success(`${t.name} : partie démarrée`); void refresh(); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'table_reserved') {
        const d = e.fields as unknown as { customerName?: string; startAt?: number } | undefined;
        setReservedAsk({ name: String(d?.customerName ?? 'un client'), at: Number(d?.startAt ?? Date.now()) });
      } else toast.fail(e, 'Démarrage impossible');
    },
  });
  const act = useMutation({
    mutationFn: (a: 'pause' | 'resume') => api.post(`/sessions/${s!.id}/${a}`),
    onSuccess: (_r, a) => { toast.info(a === 'pause' ? 'Session en pause' : 'Session reprise'); void refresh(); },
    onError: (e) => toast.fail(e),
  });
  const maintenanceOff = useMutation({
    mutationFn: () => api.post(`/tables/${t.id}/maintenance`, { maintenance: false }),
    onSuccess: () => { toast.success(`${t.name} remise en service`); void refresh(); },
    onError: (e) => toast.fail(e),
  });

  const paused = s?.status === 'paused';
  const state = t.status === 'occupied' ? (paused ? 'paused' : 'occupied') : t.status;
  const label = { available: 'Disponible', occupied: 'Occupée', paused: 'En pause', reserved: 'Réservée', maintenance: 'Maintenance' }[state];

  const live = useMemo(() => {
    if (!s) return null;
    const elapsed = liveElapsed(s, now);
    const price = computeSessionPrice(s.pricing, elapsed);
    // Prochaine tranche (affichée seulement si l'arrondi n'altère pas le calcul) : aide à annoncer le prix au client.
    let next: { in: number; amount: number } | null = null;
    if (s.pricing.openTime) {
      const n = nextPriceStep(s.pricing, elapsed);
      next = n ? { in: n.inMinutes, amount: n.amount } : null;
    } else if (s.pricing.roundingMode === 'none' && price.tierIndex >= 0 && !price.needsReview) {
      const tiers = [...s.pricing.tiers].sort((a, b) => a.upTo - b.upTo);
      const cur = tiers[price.tierIndex];
      const nxt = tiers[price.tierIndex + 1];
      if (cur && nxt && price.extraSteps === 0) next = { in: Math.max(0, Math.ceil(cur.upTo + s.pricing.graceMinutes - elapsed / 60000)), amount: nxt.price };
    }
    return { elapsed, price, next };
  }, [s, now]);

  return (
    <div className={clsx('tcard', state)} style={{ animationDelay: `${idx * 50}ms` }}>
      <div className="tc-head">
        <div className="tc-name"><span className="ico"><PoolTableIcon size={19} /></span>{t.name}</div>
        <span className="tc-state"><i />{label}</span>
      </div>

      {s && live ? (
        <>
          <div className="tc-felt">
            <div className="tc-timer">{formatClock(live.elapsed)}</div>
            <div className="tc-amount">{fmtAr(live.price.amount)}{live.price.needsReview && <span style={{ fontSize: 13, color: 'var(--warn)', marginLeft: 8 }}>≥ grille</span>}</div>
            <div className="tc-hint">
              {paused ? 'Chronomètre arrêté' : live.price.needsReview ? 'Au-delà de la grille : montant à valider' : live.next ? `${fmtAr(live.next.amount)} dans ${live.next.in} min` : live.price.label}
            </div>
          </div>
          <div className="tc-meta">
            <div className="m"><User size={15} /><b style={{ color: 'var(--text)' }}>{s.customerName ?? 'Client de passage'}</b>{s.playersCount > 0 && <span>· <Users size={13} style={{ verticalAlign: -2 }} /> {s.playersCount} joueur{s.playersCount > 1 ? 's' : ''}</span>}</div>
            <div className="m"><Clock size={15} />Début {fmtTime(s.startedAt)} · {s.planName}{s.billingMode && ` · ${s.billingMode === 'block' ? '30 min annoncées' : 'heure non définie'}`}{s.pausedTotalMs > 0 && ` · pause ${formatDuration(s.pausedTotalMs)}`}</div>
            {s.players.length > 0 && <div className="m"><Users size={15} />{s.players.map((p) => p.name).join(', ')}</div>}
            {s.consumptions > 0 && <div className="m"><Wallet size={15} />Consommations : <b style={{ color: 'var(--text)' }}>{fmtAr(s.consumptions)}</b></div>}
          </div>
          {canOperate && (
            <div className="tc-actions">
              <Button size="lg" variant={paused ? 'ok' : 'warn'} loading={act.isPending} onClick={() => act.mutate(paused ? 'resume' : 'pause')}>
                {paused ? <><Play size={18} /> Reprendre</> : <><Pause size={18} /> Pause</>}
              </Button>
              <Button size="lg" variant="primary" onClick={() => setEndOpen(true)}><Square size={16} fill="currentColor" /> Terminer</Button>
              {can('orders.manage') && <Button size="lg" variant="ghost" icon onClick={() => setOrderOpen(true)} aria-label="Ajouter une commande" title="Commande (ajoutée à la session)"><ConciergeBell size={18} /></Button>}
              <Button size="lg" variant="ghost" icon onClick={() => setEditOpen(true)} aria-label="Client et joueurs" title="Client et joueurs"><Pencil size={17} /></Button>
            </div>
          )}
        </>
      ) : t.status === 'maintenance' ? (
        <>
          <div className="tc-felt"><div className="tc-free" style={{ color: 'var(--text-2)' }}><Wrench size={24} style={{ verticalAlign: -3 }} /> Hors service</div><div className="tc-hint">{t.maintenanceNote || 'Maintenance en cours'}</div></div>
          {can('tables.manage') && <div className="tc-actions"><Button size="lg" loading={maintenanceOff.isPending} onClick={() => maintenanceOff.mutate()}>Remettre en service</Button></div>}
        </>
      ) : (
        <>
          <div className="tc-felt">
            <div className="tc-free" style={t.status === 'reserved' ? { color: 'var(--info)' } : undefined}>{t.status === 'reserved' ? 'Réservée' : 'Libre'}</div>
            {t.nextReservation ? (
              <div className="tc-hint"><CalendarClock size={13} style={{ verticalAlign: -2 }} /> {t.nextReservation.customerName} · {fmtTime(t.nextReservation.startAt)}{t.nextReservation.openEnded ? ' · heure non définie' : `–${fmtTime(t.nextReservation.endAt)}`}</div>
            ) : defaultPlan ? (
              <div className="tc-hint">{defaultPlan.tiers.map((x) => `${fmtAr(x.price)} / ${x.upTo >= 60 && x.upTo % 60 === 0 ? `${x.upTo / 60} h` : `${x.upTo} min`}`).join(' · ')}</div>
            ) : null}
          </div>
          {canOperate && (
            <div className="tc-actions">
              {t.status === 'reserved' && t.nextReservation ? (
                <>
                  <Button size="lg" variant="primary" loading={quickStart.isPending} onClick={() => quickStart.mutate({ reservationId: t.nextReservation!.id })}><Play size={18} fill="currentColor" /> Démarrer ({t.nextReservation.customerName})</Button>
                  <Button size="lg" variant="ghost" icon onClick={() => setStartOpen(true)} aria-label="Démarrer sans la réservation" title="Démarrer sans la réservation"><Settings2 size={18} /></Button>
                </>
              ) : (
                <>
                  <Button size="lg" variant="primary" loading={quickStart.isPending} onClick={() => quickStart.mutate({ billingMode: 'hourly' })} title="Heure non définie : le client paie le temps joué"><Play size={18} fill="currentColor" /> Démarrer</Button>
                  {defaultPlan?.openTime && <Button size="lg" variant="outline" loading={quickStart.isPending} onClick={() => quickStart.mutate({ billingMode: 'block' })} title={`Le client annonce 30 min : ${fmtAr(defaultPlan.tiers[0]?.price ?? 0)} la demi-heure`}>30 min</Button>}
                  <Button size="lg" icon variant="outline" onClick={() => setStartOpen(true)} aria-label="Démarrer avec client, joueurs ou tarif" title="Client, joueurs, tarif…"><Settings2 size={18} /></Button>
                </>
              )}
            </div>
          )}
        </>
      )}

      <StartModal table={t} open={startOpen} onClose={() => setStartOpen(false)} />
      {s && <EndModal session={s} tableName={t.name} open={endOpen} onClose={() => setEndOpen(false)} onPay={onPay} />}
      {s && <EditSessionModal session={s} open={editOpen} onClose={() => setEditOpen(false)} />}
      {s && <OrderComposer ctx={{ kind: 'billiard', id: t.id, name: t.name, sessionId: s.id, customerName: s.customerName }} open={orderOpen} onClose={() => setOrderOpen(false)} />}
      <ConfirmDialog
        open={!!reservedAsk}
        onClose={() => setReservedAsk(null)}
        title={`${t.name} est réservée`}
        message={reservedAsk ? `Réservation de ${reservedAsk.name} à ${fmtTime(reservedAsk.at)}. Démarrer quand même une partie ?` : ''}
        confirmLabel="Démarrer quand même"
        onConfirm={() => { setReservedAsk(null); quickStart.mutate({ ignoreReservation: true }); }}
      />
    </div>
  );
}

void Modal;
