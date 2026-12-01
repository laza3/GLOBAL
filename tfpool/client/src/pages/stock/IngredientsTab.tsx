import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, Plus, Search, ShoppingBasket, Trash2, TriangleAlert, Wheat } from 'lucide-react';
import clsx from 'clsx';
import { api, qs } from '@/api/client';
import type { Paged, Product, StockMovement, Supplier } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, DecimalInput, Empty, Field, Input, Modal, Notice, NumberInput, Segmented, Select, Skeleton } from '@/components/ui';
import { Pager } from '@/components/Pager';
import { useToast } from '@/components/toast';
import { fmtAr, fmtDateTime, fmtQty } from '@/lib/format';
import { MoveModal } from './ProductModal';

const UNITS = ['kg', 'L', 'pièce', 'bouteille', 'sachet', 'paquet', 'boîte'];
const useProducts = (kind?: 'item' | 'ingredient') => useQuery({ queryKey: ['catalog', 'products', 'liste', kind ?? 'all'], queryFn: () => api.get<{ products: Product[] }>(`/catalog/products${qs({ kind })}`) });
const useSuppliers = () => useQuery({ queryKey: ['stock', 'suppliers'], queryFn: () => api.get<{ suppliers: Supplier[] }>('/stock/suppliers') });

/* ─────────────── Ingrédients ─────────────── */
export function IngredientsTab() {
  const { can } = useAuth();
  const [text, setText] = useState('');
  const [edit, setEdit] = useState<Product | 'new' | null>(null);
  const [move, setMove] = useState<{ p: Product; type: 'purchase' | 'loss' } | null>(null);
  const [buying, setBuying] = useState(false);
  const q = useProducts('ingredient');
  const all = q.data?.products ?? [];
  const state = (p: Product) => (p.stockQty <= 0 ? 'out' : p.isLow ? 'low' : 'ok');
  const list = useMemo(
    () => all.filter((p) => !text.trim() || p.name.toLowerCase().includes(text.trim().toLowerCase())).sort((a, b) => ['out', 'low', 'ok'].indexOf(state(a)) - ['out', 'low', 'ok'].indexOf(state(b)) || a.name.localeCompare(b.name)),
    [all, text],
  );
  const out = all.filter((p) => state(p) === 'out').length;
  const low = all.filter((p) => state(p) === 'low').length;
  const manage = can('products.manage');
  const stockManage = can('stock.manage');
  return (
    <div className="col" style={{ gap: 14 }}>
      {(out > 0 || low > 0) && (
        <Notice tone="warn" icon={<TriangleAlert size={18} />}>
          {out > 0 && <><b>{out} ingrédient{out > 1 ? 's' : ''} épuisé{out > 1 ? 's' : ''}</b>{low > 0 ? ' · ' : '.'}</>}{low > 0 && <><b>{low} bientôt épuisé{low > 1 ? 's' : ''}</b>.</>} Pensez à racheter (bouton « Acheter » sur la ligne).
        </Notice>
      )}
      <div className="card">
        <div className="card-body" style={{ paddingBottom: 8 }}>
          <div className="filters">
            <div className="input-with-icon" style={{ flex: '1 1 200px' }}><Search size={16} /><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Rechercher un ingrédient…" /></div>
            {stockManage && <Button variant="outline" onClick={() => setBuying(true)}><ShoppingBasket size={16} /> Nouvel achat</Button>}
            {manage && <Button variant="primary" onClick={() => setEdit('new')}><Plus size={16} /> Ingrédient</Button>}
          </div>
        </div>
        {q.isLoading ? <div className="card-body"><Skeleton h={200} /></div> : !list.length ? (
          <Empty icon={<Wheat size={24} />} title={all.length ? 'Aucun résultat' : 'Aucun ingrédient'}>{all.length ? 'Essayez un autre mot.' : 'Importez votre fichier Excel depuis l’onglet « Carte », ou ajoutez vos ingrédients (farine, huile, poulet…).'}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Ingrédient</th><th>En stock</th><th className="r">Prix d’achat</th><th className="r">Alerte à</th><th /></tr></thead>
              <tbody>
                {list.map((p) => {
                  const st = state(p);
                  const max = Math.max(p.lowStockThreshold * 3, p.stockQty, 1);
                  return (
                    <tr key={p.id}>
                      <td><b>{p.name}</b>{p.supplierName && <div className="faint" style={{ fontSize: 12 }}>{p.supplierName}</div>}</td>
                      <td style={{ minWidth: 190 }}>
                        <div className="row" style={{ gap: 10 }}>
                          <div className={clsx('stock-bar', st === 'ok' ? '' : st)} style={{ width: 70 }}><i style={{ width: `${Math.max(3, Math.min(100, (p.stockQty / max) * 100))}%` }} /></div>
                          <b className="tnum" style={{ color: st === 'out' ? 'var(--bad)' : st === 'low' ? 'var(--warn)' : undefined }}>{fmtQty(p.stockQty)}</b><span className="faint">{p.unit}</span>
                          {st === 'out' && <Badge tone="bad">Épuisé</Badge>}{st === 'low' && <Badge tone="warn">Bas</Badge>}
                        </div>
                      </td>
                      <td className="r tnum">{p.purchasePrice ? <>{fmtAr(p.purchasePrice)} <span className="faint" style={{ fontSize: 12 }}>/ {p.unit}</span></> : <Badge tone="warn">Sans prix</Badge>}</td>
                      <td className="r tnum muted">{p.lowStockThreshold ? `${fmtQty(p.lowStockThreshold)} ${p.unit}` : '—'}</td>
                      <td className="r">
                        <div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
                          {stockManage && <Button size="sm" variant="outline" onClick={() => setMove({ p, type: 'purchase' })}>Acheter</Button>}
                          {stockManage && <Button size="sm" variant="ghost" onClick={() => setMove({ p, type: 'loss' })}>Perte</Button>}
                          {manage && <Button size="sm" variant="ghost" onClick={() => setEdit(p)}>Modifier</Button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {edit && <IngredientModal product={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {move && <MoveModal product={move.p} initialType={move.type} onClose={() => setMove(null)} />}
      {buying && <PurchaseModal onClose={() => setBuying(false)} />}
    </div>
  );
}

function IngredientModal({ product, onClose }: { product: Product | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const sups = useSuppliers();
  const [name, setName] = useState(product?.name ?? '');
  const [unit, setUnit] = useState(product?.unit ?? 'kg');
  const [price, setPrice] = useState<number | null>(product?.purchasePrice ?? null);
  const [supplierId, setSupplierId] = useState<number | ''>(product?.supplierId ?? '');
  const [threshold, setThreshold] = useState<number | null>(product?.lowStockThreshold ?? null);
  const [initial, setInitial] = useState<number | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(), categoryId: product?.categoryId ?? null, kind: 'ingredient', sku: product?.sku ?? null, unit: unit.trim() || 'unité', salePrice: 0, purchasePrice: price ?? 0, trackStock: true,
        lowStockThreshold: threshold ?? 0, supplierId: supplierId || null, notes: product?.notes ?? null, components: [], ...(product ? {} : { initialStock: initial && initial > 0 ? initial : undefined }),
      };
      return product ? api.put(`/catalog/products/${product.id}`, body) : api.post('/catalog/products', body);
    },
    onSuccess: () => { toast.success(product ? 'Ingrédient modifié' : 'Ingrédient ajouté'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Enregistrement impossible'),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title={product ? `Modifier « ${product.name} »` : 'Nouvel ingrédient'} subtitle="Le prix est celui d’UNE unité (ex. 3 500 Ar le kg de farine)."
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Nom"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. Farine" autoFocus /></Field>
        <div className="form-grid">
          <Field label="Unité d’achat" hint="kg, L, pièce… (celle de vos recettes)"><Input value={unit} onChange={(e) => setUnit(e.target.value)} list="tf-units" placeholder="kg" /><datalist id="tf-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist></Field>
          <Field label={`Prix d’achat (par ${unit || 'unité'})`} hint="Mis à jour à chaque achat."><NumberInput value={price} onChange={setPrice} suffix="Ar" /></Field>
          <Field label="Alerte « bientôt épuisé » à partir de" hint="Facultatif"><DecimalInput value={threshold} onChange={setThreshold} suffix={unit || 'unité'} /></Field>
          <Field label="Fournisseur habituel"><Select value={supplierId} onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : '')}><option value="">—</option>{(sups.data?.suppliers ?? []).filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          {!product && <Field label="Stock actuel" hint="Facultatif : vous pourrez compter plus tard (onglet Inventaire)."><DecimalInput value={initial} onChange={setInitial} suffix={unit || 'unité'} /></Field>}
        </div>
      </div>
    </Modal>
  );
}

/* ─────────────── Achats ─────────────── */
interface Line { productId: number | ''; qty: number | null; unitCost: number | null }

/** Un achat complet en une fois : fournisseur, puis une ligne par ingrédient (comme la feuille « Achats » de l’Excel, en plus rapide). */
function PurchaseModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const prods = useProducts();
  const sups = useSuppliers();
  const [supplierId, setSupplierId] = useState<number | ''>('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([{ productId: '', qty: null, unitCost: null }]);
  const tracked = (prods.data?.products ?? []).filter((p) => p.trackStock);
  const byId = new Map(tracked.map((p) => [p.id, p]));
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const used = lines.filter((l) => l.productId !== '' || l.qty != null || l.unitCost != null);
  const complete = used.length > 0 && used.every((l) => l.productId !== '' && l.qty != null && l.qty > 0 && l.unitCost != null);
  const total = used.reduce((a, l) => a + Math.round((l.qty ?? 0) * (l.unitCost ?? 0)), 0);
  const save = useMutation({
    mutationFn: () => api.post<{ lines: number; total: number }>('/stock/purchases', { supplierId: supplierId || null, note: note.trim() || null, lines: used.map((l) => ({ productId: l.productId as number, qty: l.qty as number, unitCost: l.unitCost as number })) }),
    onSuccess: (r) => { toast.success('Achat enregistré', `${r.lines} ligne(s) · ${fmtAr(r.total)} — le stock est à jour`); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Achat refusé'),
  });
  return (
    <Modal open onClose={onClose} size="wide" title="Nouvel achat" subtitle="Une ligne par produit acheté. Le stock augmente et le dernier prix d’achat est mis à jour."
      footer={<><span className="grow tnum" style={{ fontSize: 15 }}>Total : <b>{fmtAr(total)}</b></span><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!complete} onClick={() => save.mutate()}>Enregistrer l’achat</Button></>}>
      <div className="col" style={{ gap: 14 }}>
        <div className="form-grid">
          <Field label="Fournisseur (facultatif)"><Select value={supplierId} onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : '')}><option value="">—</option>{(sups.data?.suppliers ?? []).filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field label="Remarque (facultatif)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex. livraison du matin" /></Field>
        </div>
        <div className="col" style={{ gap: 8 }}>
          {lines.map((l, i) => {
            const p = l.productId === '' ? undefined : byId.get(l.productId);
            return (
              <div key={i} className="row" style={{ gap: 8, alignItems: 'center' }}>
                <div className="grow" style={{ minWidth: 150 }}>
                  <Select value={l.productId} onChange={(e) => { const id = e.target.value ? Number(e.target.value) : ''; set(i, { productId: id, unitCost: id !== '' && byId.get(id)?.purchasePrice ? byId.get(id)!.purchasePrice : l.unitCost }); }}>
                    <option value="">Choisir…</option>
                    <optgroup label="Ingrédients">{tracked.filter((x) => x.kind === 'ingredient').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
                    <optgroup label="Boissons et produits revendus">{tracked.filter((x) => x.kind === 'item').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
                  </Select>
                </div>
                <div style={{ width: 128 }}><DecimalInput value={l.qty} onChange={(v) => set(i, { qty: v })} suffix={p?.unit ?? 'qté'} placeholder="Quantité" /></div>
                <div style={{ width: 132 }}><NumberInput value={l.unitCost} onChange={(v) => set(i, { unitCost: v })} suffix="Ar / unité" placeholder="Prix" /></div>
                <div className="tnum" style={{ width: 92, textAlign: 'right' }}>{l.qty && l.unitCost != null ? <b>{fmtAr(Math.round(l.qty * l.unitCost))}</b> : <span className="faint">—</span>}</div>
                <Button size="sm" variant="ghost" icon disabled={lines.length <= 1} onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Retirer la ligne"><Trash2 size={15} /></Button>
              </div>
            );
          })}
          <div><Button size="sm" variant="outline" onClick={() => setLines([...lines, { productId: '', qty: null, unitCost: null }])}><Plus size={14} /> Ajouter une ligne</Button></div>
        </div>
        {!tracked.length && !prods.isLoading && <Notice tone="warn">Aucun ingrédient ni produit suivi en stock : ajoutez-les d’abord (onglet « Ingrédients »).</Notice>}
      </div>
    </Modal>
  );
}

export function PurchasesTab() {
  const { can } = useAuth();
  const [buying, setBuying] = useState(false);
  const [offset, setOffset] = useState(0);
  const q = useQuery({ queryKey: ['stock', 'movements', 'purchases', offset], queryFn: () => api.get<Paged<StockMovement>>(`/stock/movements${qs({ type: 'purchase', limit: 30, offset })}`) });
  return (
    <div className="card">
      <div className="card-head">
        <div><div className="card-title">Achats</div><div className="card-sub">Tout ce qui est entré en stock : ingrédients et boissons.</div></div>
        {can('stock.manage') && <Button variant="primary" onClick={() => setBuying(true)}><ShoppingBasket size={16} /> Nouvel achat</Button>}
      </div>
      {q.isLoading ? <div className="card-body"><Skeleton h={160} /></div> : !q.data?.items.length ? (
        <Empty icon={<ShoppingBasket size={24} />} title="Aucun achat enregistré">Cliquez sur « Nouvel achat » après chaque livraison : le stock se met à jour tout seul.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Date</th><th>Produit</th><th className="r">Quantité</th><th className="r">Prix unitaire</th><th className="r">Total</th><th>Fournisseur</th></tr></thead>
            <tbody>
              {q.data.items.map((m) => (
                <tr key={m.id}>
                  <td className="muted">{fmtDateTime(m.at)}</td>
                  <td><b>{m.productName}</b>{m.note && <div className="faint" style={{ fontSize: 12 }}>{m.note}</div>}</td>
                  <td className="r tnum">{fmtQty(m.qty)} <span className="faint">{m.unit}</span></td>
                  <td className="r tnum muted">{m.unitCost != null ? fmtAr(m.unitCost) : '—'}</td>
                  <td className="r tnum"><b>{m.unitCost != null ? fmtAr(Math.round(m.qty * m.unitCost)) : '—'}</b></td>
                  <td className="muted">{m.supplierName ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={q.data?.total ?? 0} limit={30} offset={offset} onChange={setOffset} /></div>
      {buying && <PurchaseModal onClose={() => setBuying(false)} />}
    </div>
  );
}

/* ─────────────── Inventaire ─────────────── */
export function InventoryTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const [kind, setKind] = useState<'ingredient' | 'item'>('ingredient');
  const [text, setText] = useState('');
  const [counts, setCounts] = useState<Record<number, number | null>>({});
  const [note, setNote] = useState('');
  const q = useProducts();
  const rows = (q.data?.products ?? []).filter((p) => p.trackStock && p.kind === kind && (!text.trim() || p.name.toLowerCase().includes(text.trim().toLowerCase())));
  const filled = Object.entries(counts).filter(([, v]) => v != null).map(([id, v]) => ({ productId: Number(id), counted: v as number }));
  const save = useMutation({
    mutationFn: () => api.post<{ adjusted: number; unchanged: number }>('/stock/inventory', { note: note.trim() || null, counts: filled }),
    onSuccess: (r) => { toast.success('Inventaire enregistré', `${r.adjusted} produit(s) corrigé(s), ${r.unchanged} inchangé(s)`); setCounts({}); setNote(''); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e, 'Inventaire refusé'),
  });
  return (
    <div className="col" style={{ gap: 14 }}>
      <Notice tone="info" icon={<ClipboardCheck size={18} />}><b>Comment faire ?</b> Comptez ce qu’il y a vraiment en rayon et tapez la quantité dans la colonne « Compté ». Laissez vide ce que vous ne comptez pas. Le logiciel corrige le stock et garde la trace de chaque écart.</Notice>
      <div className="card">
        <div className="card-body" style={{ paddingBottom: 8 }}>
          <div className="filters">
            <Segmented value={kind} onChange={setKind} options={[{ value: 'ingredient', label: 'Ingrédients' }, { value: 'item', label: 'Boissons et produits' }]} />
            <div className="input-with-icon" style={{ flex: '1 1 180px' }}><Search size={16} /><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Rechercher…" /></div>
          </div>
        </div>
        {q.isLoading ? <div className="card-body"><Skeleton h={200} /></div> : !rows.length ? <Empty icon={<ClipboardCheck size={24} />} title="Rien à compter ici">Aucun produit suivi en stock dans cette liste.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Produit</th><th className="r">Stock du logiciel</th><th style={{ width: 190 }}>Compté</th><th className="r">Écart</th></tr></thead>
              <tbody>
                {rows.map((p) => {
                  const c = counts[p.id] ?? null;
                  const gap = c != null ? Math.round((c - p.stockQty) * 1e6) / 1e6 : null;
                  return (
                    <tr key={p.id}>
                      <td><b>{p.name}</b></td>
                      <td className="r tnum">{fmtQty(p.stockQty)} <span className="faint">{p.unit}</span></td>
                      <td><DecimalInput value={c} onChange={(v) => setCounts({ ...counts, [p.id]: v })} suffix={p.unit} placeholder="—" /></td>
                      <td className="r tnum">{gap == null ? <span className="faint">—</span> : gap === 0 ? <Badge tone="ok">OK</Badge> : <b style={{ color: gap < 0 ? 'var(--bad)' : 'var(--ok)' }}>{gap > 0 ? '+' : ''}{fmtQty(gap)}</b>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="card-body">
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <div className="grow" style={{ minWidth: 200 }}><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Remarque (ex. inventaire du dimanche soir)" /></div>
            <Button variant="primary" loading={save.isPending} disabled={!filled.length} onClick={() => save.mutate()}><ClipboardCheck size={16} /> Enregistrer l’inventaire{filled.length ? ` (${filled.length})` : ''}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
