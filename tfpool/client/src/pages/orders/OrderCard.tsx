import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, Check, ChefHat, CirclePlus, ConciergeBell, Printer, Receipt, Trash2, UtensilsCrossed, X } from 'lucide-react';
import clsx from 'clsx';
import { api } from '@/api/client';
import type { OrderDto, OrderStatus } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Field, Input, Modal } from '@/components/ui';
import { useToast } from '@/components/toast';
import { useNow } from '@/lib/useTick';
import { fmtAr, fmtTime } from '@/lib/format';
import { printInvoiceTicket, printKitchenTicket } from '@/lib/print';

export const STATUS: Record<OrderStatus, { label: string; tone: 'warn' | 'info' | 'ok' | 'outline' | 'bad' }> = {
  pending: { label: 'En attente', tone: 'warn' },
  preparing: { label: 'En préparation', tone: 'info' },
  ready: { label: 'Prête', tone: 'ok' },
  served: { label: 'Servie', tone: 'outline' },
  cancelled: { label: 'Annulée', tone: 'bad' },
};

export const placeOf = (o: Pick<OrderDto, 'loungeTableName' | 'tableName'>) => o.loungeTableName ?? (o.tableName ? `Billard · ${o.tableName}` : 'Comptoir');

export function AgeBadge({ since }: { since: number }) {
  const now = useNow();
  const min = Math.max(0, Math.floor((now - since) / 60_000));
  return <span className={clsx('age', min >= 20 ? 'very-late' : min >= 10 && 'late')} title={`Commandée à ${fmtTime(since)}`}>{min < 1 ? '< 1 min' : `${min} min`}</span>;
}

export function OrderCard({ o, onAdd, showPlace = true }: { o: OrderDto; onAdd?: (o: OrderDto) => void; showPlace?: boolean }) {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [cancel, setCancel] = useState(false);
  const [reason, setReason] = useState('');
  const [rm, setRm] = useState<{ id: number; name: string } | null>(null);
  const [rmReason, setRmReason] = useState('');
  const advance = useMutation({
    mutationFn: (status: 'preparing' | 'ready' | 'served') => api.post(`/orders/${o.id}/status`, { status }),
    onSuccess: () => void qc.invalidateQueries(),
    onError: (e) => toast.fail(e),
  });
  const doCancel = useMutation({
    mutationFn: () => api.post(`/orders/${o.id}/cancel`, { reason: reason.trim() }),
    onSuccess: () => { toast.success(`Commande ${o.number} annulée`, 'Le stock a été restitué.'); setCancel(false); setReason(''); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e, 'Annulation impossible'),
  });
  const doRemove = useMutation({
    mutationFn: () => api.post(`/orders/${o.id}/items/${rm!.id}/remove`, { reason: rmReason.trim() }),
    onSuccess: () => { toast.success('Article retiré'); setRm(null); setRmReason(''); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e),
  });
  const printKitchen = useMutation({ mutationFn: () => printKitchenTicket(o.id), onError: (e) => toast.fail(e, 'Impression impossible') });
  const printClient = useMutation({ mutationFn: () => printInvoiceTicket(o.invoiceId!), onError: (e) => toast.fail(e, 'Impression impossible') });
  const hasFood = o.items.some((i) => !i.voided && i.stream === 'food');
  const canClientTicket = !!o.invoiceId && can('cash.view', 'payments.create', 'orders.manage');
  const active = o.status === 'pending' || o.status === 'preparing' || o.status === 'ready';
  const live = o.items.filter((i) => !i.voided);
  const manage = can('orders.manage');
  const st = STATUS[o.status];
  return (
    <div className={clsx('o-card', o.status)}>
      <div className="o-head">
        <span className="o-num">{o.number}</span>
        <Badge tone={st.tone} dot>{st.label}</Badge>
        {showPlace && <Badge tone="brand">{placeOf(o)}</Badge>}
        <span className="grow" />
        {active ? <AgeBadge since={o.createdAt} /> : <span className="faint" style={{ fontSize: 12 }}>{fmtTime(o.createdAt)}</span>}
      </div>
      {o.customerName && <div className="muted" style={{ fontSize: 13 }}>{o.customerName}</div>}
      <div className="o-items">
        {o.items.map((i) => (
          <div key={i.id} className={clsx('o-item', i.voided && 'voided')}>
            <span className="q">{i.qty}×</span><span className="grow">{i.name}</span><span className="tnum muted">{fmtAr(i.lineTotal, false)}</span>
            {manage && (o.status === 'pending' || o.status === 'preparing') && !i.voided && live.length > 1 && <button className="btn btn-ghost btn-sm btn-icon" style={{ height: 22, width: 22 }} aria-label={`Retirer ${i.name}`} onClick={() => setRm({ id: i.id, name: i.name })}><X size={13} /></button>}
          </div>
        ))}
      </div>
      {o.note && <div className="o-note">{o.note}</div>}
      {o.cancelReason && <div className="faint" style={{ fontSize: 12.5 }}>Motif d’annulation : {o.cancelReason}</div>}
      <div className="row between">
        <b className="tnum">{o.status === 'cancelled' ? <s className="faint">{fmtAr(o.items.reduce((a, i) => a + i.lineTotal, 0))}</s> : fmtAr(o.total)}</b>
        <span className="faint" style={{ fontSize: 12 }}>{o.createdBy}{o.billingMode === 'session' ? ' · sur la session' : o.billingMode === 'tab' ? ' · addition table' : ' · séparée'}</span>
      </div>
      {o.status !== 'cancelled' && (hasFood || canClientTicket) && (
        <div className="o-actions">
          {hasFood && <Button size="sm" variant="outline" loading={printKitchen.isPending} onClick={() => printKitchen.mutate()} title="Imprimer le ticket pour la cuisine (plats seulement, sans prix)"><Printer size={15} /> Ticket cuisine</Button>}
          {canClientTicket && <Button size="sm" variant="ghost" loading={printClient.isPending} onClick={() => printClient.mutate()} title="Imprimer le ticket du client"><Receipt size={15} /> Ticket client</Button>}
        </div>
      )}
      {active && (
        <div className="o-actions">
          {manage && o.status === 'pending' && <Button size="sm" variant="outline" loading={advance.isPending} onClick={() => advance.mutate('preparing')}><ChefHat size={15} /> Préparer</Button>}
          {manage && (o.status === 'pending' || o.status === 'preparing') && <Button size="sm" variant="ok" loading={advance.isPending} onClick={() => advance.mutate('ready')}><ConciergeBell size={15} /> Prête</Button>}
          {manage && <Button size="sm" variant={o.status === 'ready' ? 'primary' : 'ghost'} loading={advance.isPending} onClick={() => advance.mutate('served')}><UtensilsCrossed size={15} /> Servie</Button>}
          {manage && onAdd && <Button size="sm" variant="ghost" onClick={() => onAdd(o)}><CirclePlus size={15} /> Ajouter</Button>}
          {can('orders.cancel') && <Button size="sm" variant="ghost" style={{ marginLeft: 'auto', color: 'var(--bad)' }} onClick={() => setCancel(true)}><Ban size={15} /> Annuler</Button>}
        </div>
      )}
      {o.status === 'served' && can('orders.cancel') && <div><Button size="sm" variant="ghost" style={{ color: 'var(--bad)' }} onClick={() => setCancel(true)}><Ban size={15} /> Annuler la commande</Button></div>}

      <Modal open={cancel} onClose={() => setCancel(false)} size="narrow" title={`Annuler ${o.number}`} subtitle="Le stock est restitué ; la commande reste visible dans l’historique."
        footer={<><Button variant="ghost" onClick={() => setCancel(false)}>Retour</Button><Button variant="danger" loading={doCancel.isPending} disabled={reason.trim().length < 3} onClick={() => doCancel.mutate()}><Check size={16} /> Annuler la commande</Button></>}>
        <Field label="Motif (obligatoire, tracé)"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex. client parti, erreur de saisie…" autoFocus /></Field>
      </Modal>
      <Modal open={!!rm} onClose={() => setRm(null)} size="narrow" title={`Retirer « ${rm?.name} »`}
        footer={<><Button variant="ghost" onClick={() => setRm(null)}>Retour</Button><Button variant="danger" loading={doRemove.isPending} disabled={rmReason.trim().length < 3} onClick={() => doRemove.mutate()}><Trash2 size={15} /> Retirer l’article</Button></>}>
        <Field label="Motif"><Input value={rmReason} onChange={(e) => setRmReason(e.target.value)} placeholder="ex. erreur de saisie" autoFocus /></Field>
      </Modal>
    </div>
  );
}
