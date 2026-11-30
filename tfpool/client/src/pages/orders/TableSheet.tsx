import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { HandCoins, Plus } from 'lucide-react';
import { api } from '@/api/client';
import type { InvoiceDto, OrderDto, Paged } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Modal, Notice, Skeleton } from '@/components/ui';
import { PaymentDialog } from '@/components/PaymentDialog';
import { fmtAr, relTime } from '@/lib/format';
import { OrderComposer, ctxLabel, type OrderContext } from './Composer';
import { OrderCard } from './OrderCard';

/** Commandes d'une table client (addition cumulée), d'un billard (session) ou du comptoir. */
export function TableSheet({ ctx, onClose }: { ctx: OrderContext | null; onClose: () => void }) {
  const { can } = useAuth();
  const [compose, setCompose] = useState(false);
  const [append, setAppend] = useState<OrderDto | null>(null);
  const [pay, setPay] = useState<number | null>(null);

  const lounge = useQuery({ queryKey: ['lounge', 'detail', ctx?.kind === 'lounge' ? ctx.id : 0], queryFn: () => api.get<{ tab: InvoiceDto | null; orders: OrderDto[] }>(`/lounge-tables/${(ctx as { id: number }).id}`), enabled: ctx?.kind === 'lounge' });
  const billiard = useQuery({
    queryKey: ['orders', 'billiard', ctx?.kind === 'billiard' ? ctx.id : 0, ctx?.kind === 'billiard' ? ctx.sessionId : 0],
    queryFn: () => api.get<Paged<OrderDto>>(`/orders?status=all&tableId=${(ctx as { id: number }).id}&sessionId=${(ctx as { sessionId: number }).sessionId}`),
    enabled: ctx?.kind === 'billiard' && !!ctx.sessionId,
  });
  if (!ctx) return null;

  const orders = ctx.kind === 'lounge' ? (lounge.data?.orders ?? []) : ctx.kind === 'billiard' ? (billiard.data?.items ?? []) : [];
  const tab = ctx.kind === 'lounge' ? lounge.data?.tab : null;
  const loading = lounge.isLoading || billiard.isLoading;
  const live = orders.filter((o) => o.status !== 'cancelled');
  const sessionTotal = ctx.kind === 'billiard' ? live.filter((o) => o.billingMode === 'session').reduce((a, o) => a + o.total, 0) : 0;

  return (
    <>
      <Modal open onClose={onClose} size="wide" title={ctxLabel(ctx)} subtitle={ctx.kind === 'billiard' ? (ctx.customerName ? `Session de ${ctx.customerName}` : 'Session en cours') : ctx.kind === 'lounge' ? (tab ? `Addition ouverte depuis ${relTime(tab.issuedAt)}` : 'Aucune addition ouverte') : 'Commande sans table'}
        footer={
          <>
            {ctx.kind === 'lounge' && tab && can('payments.create') && tab.remaining > 0 && <Button size="lg" variant="ok" className="push-left" onClick={() => setPay(tab.id)}><HandCoins size={18} /> Encaisser {fmtAr(tab.remaining)}</Button>}
            <Button variant="ghost" onClick={onClose}>Fermer</Button>
            {can('orders.manage') && <Button variant="primary" size="lg" onClick={() => { setAppend(null); setCompose(true); }}><Plus size={18} /> Nouvelle commande</Button>}
          </>
        }>
        <div className="col" style={{ gap: 14 }}>
          {ctx.kind === 'lounge' && tab && (
            <div className="end-recap">
              <div className="row between"><span className="muted">Total de l’addition</span><b className="tnum" style={{ fontSize: 22, color: 'var(--brand-text)' }}>{fmtAr(tab.total)}</b></div>
              {tab.paidAmount > 0 && <div className="row between"><span className="muted">Déjà payé</span><b className="tnum">{fmtAr(tab.paidAmount)}</b></div>}
              {tab.paidAmount > 0 && <div className="row between"><span className="muted">Reste dû</span><b className="tnum" style={{ color: 'var(--warn)' }}>{fmtAr(tab.remaining)}</b></div>}
            </div>
          )}
          {ctx.kind === 'billiard' && (
            <Notice tone="brand" icon={<HandCoins size={18} />}>Les commandes « sur la session » sont facturées avec la partie : <b>{fmtAr(sessionTotal)}</b> de consommations pour l’instant. Encaissez à la fin de la session.</Notice>
          )}
          {loading ? <Skeleton h={140} r={18} /> : live.length === 0 && orders.length === 0 ? (
            <Empty title="Aucune commande">Touchez « Nouvelle commande » pour enregistrer ce que le client consomme.</Empty>
          ) : (
            <div className="grid grid-2" style={{ alignItems: 'start' }}>
              {orders.map((o) => <OrderCard key={o.id} o={o} showPlace={false} onAdd={(x) => { setAppend(x); setCompose(true); }} />)}
            </div>
          )}
          {ctx.kind === 'lounge' && tab && tab.paidAmount >= tab.total && tab.total > 0 && <Badge tone="ok" dot>Addition soldée</Badge>}
        </div>
      </Modal>
      <OrderComposer ctx={ctx} open={compose} appendTo={append} onClose={() => setCompose(false)} onCreated={(o) => { if (o.billingMode === 'separate' && can('payments.create') && o.invoiceId) setPay(o.invoiceId); }} />
      <PaymentDialog invoiceId={pay} onClose={() => setPay(null)} />
    </>
  );
}
