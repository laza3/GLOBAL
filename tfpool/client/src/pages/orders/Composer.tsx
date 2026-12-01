import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Plus, Search, Send, ShoppingBasket, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { api } from '@/api/client';
import type { Category, OrderDto, Product } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Button, Empty, Field, Input, Modal, Segmented, Skeleton } from '@/components/ui';
import { CustomerPicker, emptyPicker, type PickerValue } from '@/components/CustomerPicker';
import { useToast } from '@/components/toast';
import { announceOrderSaved } from '@/components/OrderSaved';
import { fmtAr } from '@/lib/format';
import '@/styles/orders.css';

export type OrderContext =
  | { kind: 'lounge'; id: number; name: string }
  | { kind: 'billiard'; id: number; name: string; sessionId: number | null; customerName: string | null }
  | { kind: 'counter' };

export const ctxLabel = (c: OrderContext) => (c.kind === 'counter' ? 'Comptoir / à emporter' : c.name);

interface CartLine { product: Product; qty: number }

export function OrderComposer({ ctx, open, onClose, appendTo, onCreated }: { ctx: OrderContext; open: boolean; onClose: () => void; appendTo?: OrderDto | null; onCreated?: (o: OrderDto) => void }) {
  const { me, can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [cart, setCart] = useState<Record<number, CartLine>>({});
  const [cat, setCat] = useState<number | 'all'>('all');
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [picker, setPicker] = useState<PickerValue>(emptyPicker);
  const defaultMode = ctx.kind === 'lounge' ? 'tab' : ctx.kind === 'billiard' && ctx.sessionId ? 'session' : 'separate';
  const [mode, setMode] = useState<'session' | 'tab' | 'separate'>(defaultMode);
  const block = me?.orders.blockOutOfStock ?? true;

  const products = useQuery({ queryKey: ['catalog', 'products'], queryFn: () => api.get<{ products: Product[] }>('/catalog/products'), enabled: open, staleTime: 15_000 });
  const cats = useQuery({ queryKey: ['catalog', 'categories'], queryFn: () => api.get<{ categories: Category[] }>('/catalog/categories'), enabled: open, staleTime: 60_000 });

  useEffect(() => {
    if (open) { setCart({}); setCat('all'); setText(''); setNote(''); setPicker(emptyPicker); setMode(defaultMode); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const sellable = useMemo(() => (products.data?.products ?? []).filter((p) => p.kind === 'item' && p.isActive), [products.data]);
  const shown = useMemo(() => sellable.filter((p) => (cat === 'all' || p.categoryId === cat) && (!text.trim() || p.name.toLowerCase().includes(text.trim().toLowerCase()))), [sellable, cat, text]);
  const lines = Object.values(cart);
  const total = lines.reduce((a, l) => a + l.product.salePrice * l.qty, 0);
  const count = lines.reduce((a, l) => a + l.qty, 0);

  const add = (p: Product) => setCart((c) => {
    const cur = c[p.id]?.qty ?? 0;
    if (block && p.available != null && cur + 1 > p.available) { toast.error('Stock insuffisant', `${p.name} : ${p.available} disponible(s).`); return c; }
    return { ...c, [p.id]: { product: p, qty: cur + 1 } };
  });
  const dec = (id: number) => setCart((c) => {
    const l = c[id];
    if (!l) return c;
    if (l.qty <= 1) { const { [id]: _x, ...rest } = c; return rest; }
    return { ...c, [id]: { ...l, qty: l.qty - 1 } };
  });
  const remove = (id: number) => setCart((c) => { const { [id]: _x, ...rest } = c; return rest; });

  const send = useMutation({
    mutationFn: () => {
      const items = lines.map((l) => ({ productId: l.product.id, qty: l.qty }));
      if (appendTo) return api.post<{ order: OrderDto }>(`/orders/${appendTo.id}/items`, { items }).then((r) => ({ id: appendTo.id, order: r.order }));
      return api.post<{ id: number; order: OrderDto }>('/orders', {
        items, note: note.trim() || null, billingMode: mode,
        loungeTableId: ctx.kind === 'lounge' ? ctx.id : null, tableId: ctx.kind === 'billiard' ? ctx.id : null,
        customerId: picker.customer?.id ?? null, customerName: picker.customer ? null : picker.freeName || null,
      });
    },
    onSuccess: (r) => {
      announceOrderSaved(r.order, appendTo ? r.order.items.filter((i) => !appendTo.items.some((o) => o.id === i.id)).map((i) => i.id) : null);
      toast.success(appendTo ? `Articles ajoutés à ${appendTo.number}` : `Commande ${r.order.number} envoyée`, `${count} article${count > 1 ? 's' : ''} · ${fmtAr(total)} — ${ctxLabel(ctx)}`);
      void qc.invalidateQueries();
      onClose();
      onCreated?.(r.order);
    },
    onError: (e) => toast.fail(e, 'Commande refusée'),
  });

  const modes: { value: 'session' | 'tab' | 'separate'; label: string }[] =
    ctx.kind === 'lounge' ? [{ value: 'tab', label: 'Addition de la table' }, { value: 'separate', label: 'Encaisser séparément' }]
    : ctx.kind === 'billiard' && ctx.sessionId ? [{ value: 'session', label: 'Ajouter à la session' }, { value: 'separate', label: 'Encaisser séparément' }] : [];

  return (
    <Modal open={open} onClose={onClose} size="wide" title={appendTo ? `Ajouter à ${appendTo.number}` : 'Nouvelle commande'} subtitle={ctxLabel(ctx)}>
      <div className="composer">
        <div className="col" style={{ gap: 12 }}>
          <div className="input-with-icon"><Search size={16} /><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Rechercher un produit…" /></div>
          <div className="cat-row">
            <button className={clsx('chip', cat === 'all' && 'active')} onClick={() => setCat('all')}>Tout</button>
            {(cats.data?.categories ?? []).filter((c) => c.isActive && c.productCount > 0).map((c) => <button key={c.id} className={clsx('chip', cat === c.id && 'active')} onClick={() => setCat(c.id)}>{c.name}</button>)}
          </div>
          {products.isLoading ? <Skeleton h={220} /> : !sellable.length ? (
            <Empty icon={<ShoppingBasket size={24} />} title="Catalogue vide">{can('products.manage') ? 'Ajoutez vos boissons et plats dans « Stock & produits ».' : 'Demandez au gérant d’ajouter les produits au catalogue.'}</Empty>
          ) : (
            <div className="p-grid">
              {shown.map((p) => {
                const q = cart[p.id]?.qty ?? 0;
                const out = block && p.available != null && p.available <= 0;
                return (
                  <button key={p.id} className={clsx('p-btn', p.categoryKind)} disabled={out} onClick={() => add(p)}>
                    {q > 0 && <span className="p-qty">{q}</span>}
                    <span className="p-name">{p.name}</span>
                    {p.available != null && <span className={clsx('p-stock', (out || p.isLow) && 'low')}>{out ? 'Épuisé' : p.isLow ? `Plus que ${p.available}` : `${p.available} dispo`}</span>}
                    <span className="p-price">{fmtAr(p.salePrice)}</span>
                  </button>
                );
              })}
              {!shown.length && <div className="faint" style={{ gridColumn: '1 / -1', padding: 12 }}>Aucun produit ne correspond.</div>}
            </div>
          )}
        </div>

        <div className="cart">
          <div className="row between"><b>Panier</b><span className="faint" style={{ fontSize: 13 }}>{count} article{count > 1 ? 's' : ''}</span></div>
          {lines.length === 0 ? <div className="faint" style={{ padding: '14px 0', textAlign: 'center' }}>Touchez un produit pour l’ajouter.</div> : lines.map((l) => (
            <div key={l.product.id} className="cart-line">
              <div className="cl-name ellipsis">{l.product.name}</div>
              <b className="tnum" style={{ textAlign: 'right', fontSize: 14 }}>{fmtAr(l.product.salePrice * l.qty, false)}</b>
              <div className="cl-tools">
                <div className="mini-stepper"><Button size="sm" variant="ghost" icon style={{ height: 28, width: 28 }} onClick={() => dec(l.product.id)} aria-label="Moins"><Minus size={14} /></Button><b>{l.qty}</b><Button size="sm" variant="ghost" icon style={{ height: 28, width: 28 }} onClick={() => add(l.product)} aria-label="Plus"><Plus size={14} /></Button></div>
                <span className="faint tnum grow" style={{ fontSize: 12 }}>× {fmtAr(l.product.salePrice)}</span>
                <Button size="sm" variant="ghost" icon style={{ height: 28, width: 28 }} onClick={() => remove(l.product.id)} aria-label="Retirer"><Trash2 size={14} /></Button>
              </div>
            </div>
          ))}
          {!appendTo && (
            <>
              {modes.length > 1 && <Field label="Facturation"><Segmented block value={mode} onChange={setMode} options={modes} /></Field>}
              {(ctx.kind !== 'billiard' || mode === 'separate' || !ctx.sessionId) && <Field label="Client (facultatif)"><CustomerPicker value={picker} onChange={setPicker} /></Field>}
              <Field label="Remarque pour la cuisine / le bar"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex. sans glaçons, bien cuit…" /></Field>
            </>
          )}
          <div className="cart-total"><span className="muted">Total</span><b>{fmtAr(total)}</b></div>
          <Button variant="primary" size="lg" block disabled={!lines.length} loading={send.isPending} onClick={() => send.mutate()}><Send size={17} /> {appendTo ? 'Ajouter à la commande' : 'Envoyer la commande'}</Button>
        </div>
      </div>
    </Modal>
  );
}
