import { useEffect, useState } from 'react';
import { ChefHat, Printer, Receipt } from 'lucide-react';
import type { OrderDto } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Button, Modal, Notice } from '@/components/ui';
import { useToast } from '@/components/toast';
import { printInvoiceTicket, printKitchenTicket } from '@/lib/print';
import { placeOf } from '@/pages/orders/OrderCard';

export const ORDER_SAVED_EVENT = 'tf:order-saved';
interface Saved { order: OrderDto; itemIds: number[] | null }

/** À appeler quand une commande vient d'être enregistrée (ou complétée) : propose les tickets si elle contient des plats. */
export function announceOrderSaved(order: OrderDto, itemIds: number[] | null = null) {
  window.dispatchEvent(new CustomEvent<Saved>(ORDER_SAVED_EVENT, { detail: { order, itemIds } }));
}

const foodOf = (s: Saved) => s.order.items.filter((i) => !i.voided && i.stream === 'food' && (!s.itemIds || s.itemIds.includes(i.id)));

/** Fenêtre « Commande enregistrée » : seulement si la commande contient des plats (restauration). Deux boutons : ticket cuisine, ticket client. */
export function OrderSavedHost() {
  const { can } = useAuth();
  const toast = useToast();
  const [s, setS] = useState<Saved | null>(null);
  const [busy, setBusy] = useState<'kitchen' | 'client' | null>(null);
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent<Saved>).detail; if (foodOf(d).length) setS(d); };
    window.addEventListener(ORDER_SAVED_EVENT, on);
    return () => window.removeEventListener(ORDER_SAVED_EVENT, on);
  }, []);
  if (!s) return null;
  const food = foodOf(s);
  const run = async (which: 'kitchen' | 'client') => {
    setBusy(which);
    try {
      if (which === 'kitchen') await printKitchenTicket(s.order.id, s.itemIds);
      else await printInvoiceTicket(s.order.invoiceId!);
    } catch (e) {
      toast.fail(e, 'Impression impossible');
    } finally {
      setBusy(null);
    }
  };
  const canClient = !!s.order.invoiceId && can('cash.view', 'payments.create', 'orders.manage');
  return (
    <Modal open onClose={() => setS(null)} size="narrow" title="Commande enregistrée" subtitle={`${s.order.number} · ${placeOf(s.order)}`}
      footer={<Button variant="primary" onClick={() => setS(null)}>Terminé</Button>}>
      <div className="col" style={{ gap: 14 }}>
        <div>
          <div className="label" style={{ marginBottom: 6 }}>À la cuisine</div>
          {food.map((i) => <div key={i.id} className="row" style={{ gap: 8 }}><b className="tnum">{i.qty} ×</b><span>{i.name}</span></div>)}
        </div>
        <Button size="lg" variant="primary" loading={busy === 'kitchen'} onClick={() => void run('kitchen')}><ChefHat size={18} /> Imprimer pour la cuisine</Button>
        {canClient && <Button size="lg" variant="outline" loading={busy === 'client'} onClick={() => void run('client')}><Receipt size={18} /> Ticket client</Button>}
        <Notice tone="info" icon={<Printer size={18} />}>Remettez le ticket cuisine à la cuisine. Vous pourrez le réimprimer depuis la commande.</Notice>
      </div>
    </Modal>
  );
}
