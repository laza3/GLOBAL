import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '@/api/client';
import type { Category, Product, Supplier } from '@/api/types';
import { Button, DecimalInput, Field, Input, Modal, Notice, NumberInput, Segmented, Select, Switch } from '@/components/ui';
import { useToast } from '@/components/toast';
import { fmtAr, fmtQty } from '@/lib/format';

/** `fixedKind` : depuis « Carte » on ne crée que des plats / boissons vendus (les ingrédients ont leur propre écran, plus simple). */
export function ProductModal({ product, onClose, fixedKind }: { product: Product | null; onClose: () => void; fixedKind?: 'item' | 'ingredient' }) {
  const toast = useToast();
  const qc = useQueryClient();
  const cats = useQuery({ queryKey: ['catalog', 'categories'], queryFn: () => api.get<{ categories: Category[] }>('/catalog/categories') });
  const sups = useQuery({ queryKey: ['stock', 'suppliers'], queryFn: () => api.get<{ suppliers: Supplier[] }>('/stock/suppliers') });
  const all = useQuery({ queryKey: ['catalog', 'products', 'all'], queryFn: () => api.get<{ products: Product[] }>('/catalog/products?all=true') });
  const ingredients = useMemo(() => (all.data?.products ?? []).filter((p) => p.kind === 'ingredient' && p.isActive), [all.data]);

  const [kind, setKind] = useState<'item' | 'ingredient'>(fixedKind ?? product?.kind ?? 'item');
  const [name, setName] = useState(product?.name ?? '');
  const [categoryId, setCategoryId] = useState<number | ''>(product?.categoryId ?? '');
  const [salePrice, setSalePrice] = useState<number | null>(product?.salePrice ?? null);
  const [purchasePrice, setPurchasePrice] = useState<number | null>(product?.purchasePrice ?? 0);
  const [track, setTrack] = useState(product?.trackStock ?? false);
  const [unit, setUnit] = useState(product?.unit ?? 'unité');
  const [threshold, setThreshold] = useState<number | null>(product?.lowStockThreshold ?? 0);
  const [initial, setInitial] = useState<number | null>(null);
  const [supplierId, setSupplierId] = useState<number | ''>(product?.supplierId ?? '');
  const [sku, setSku] = useState(product?.sku ?? '');
  const [comps, setComps] = useState<{ componentId: number | ''; qty: number | null }[]>(product?.components.map((c) => ({ componentId: c.componentId, qty: c.qty })) ?? []);

  useEffect(() => { if (kind === 'ingredient') setTrack(true); }, [kind]);
  const recipeCost = comps.reduce((a, c) => a + (c.componentId && c.qty ? (ingredients.find((i) => i.id === c.componentId)?.purchasePrice ?? 0) * c.qty : 0), 0);
  const margin = salePrice && recipeCost ? salePrice - recipeCost : salePrice && purchasePrice ? salePrice - purchasePrice : null;

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(), categoryId: kind === 'item' ? (categoryId || null) : (categoryId || null), kind, sku: sku.trim() || null, unit: unit.trim() || 'unité', salePrice: kind === 'item' ? (salePrice ?? 0) : 0, purchasePrice: purchasePrice ?? 0,
        trackStock: track, lowStockThreshold: threshold ?? 0, supplierId: supplierId || null, notes: null,
        components: kind === 'item' ? comps.filter((c) => c.componentId && c.qty).map((c) => ({ componentId: c.componentId as number, qty: c.qty as number })) : [],
        ...(product ? {} : { initialStock: track && initial ? initial : undefined }),
      };
      return product ? api.put(`/catalog/products/${product.id}`, body) : api.post('/catalog/products', body);
    },
    onSuccess: () => { toast.success(product ? 'Produit modifié' : 'Produit créé'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Enregistrement impossible'),
  });

  return (
    <Modal open onClose={onClose} size="wide" title={product ? `Modifier « ${product.name} »` : 'Nouveau plat ou boisson'}
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!name.trim() || (kind === 'item' && !salePrice)} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 16 }}>
        {!fixedKind && <Segmented value={kind} onChange={setKind} options={[{ value: 'item', label: 'Produit vendu' }, { value: 'ingredient', label: 'Ingrédient (non vendu)' }]} />}
        <div className="form-grid">
          <Field label="Nom"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'item' ? 'ex. Coca-Cola 33 cl' : 'ex. Pain à burger'} autoFocus /></Field>
          <Field label="Catégorie"><Select value={categoryId} onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : '')}><option value="">Sans catégorie</option>{(cats.data?.categories ?? []).filter((c) => c.isActive).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          {kind === 'item' && <Field label="Prix de vente"><NumberInput value={salePrice} onChange={setSalePrice} suffix="Ar" /></Field>}
          <Field label={comps.length ? 'Prix d’achat (ignoré : calculé par la recette)' : 'Prix d’achat'} hint="Mis à jour automatiquement à chaque entrée de stock."><NumberInput value={purchasePrice} onChange={setPurchasePrice} suffix="Ar" disabled={comps.length > 0} /></Field>
        </div>
        {kind === 'item' && salePrice != null && salePrice > 0 && (margin != null ? <Notice tone={margin > 0 ? 'ok' : 'bad'}>Prix de vente <b>{fmtAr(salePrice)}</b>{recipeCost ? <> · coût des ingrédients <b>{fmtAr(Math.round(recipeCost))}</b></> : <> · coût d’achat <b>{fmtAr(purchasePrice ?? 0)}</b></>} · <b>marge {fmtAr(margin)}</b> ({Math.round((margin / salePrice) * 100)} %){margin <= 0 ? ' — le plat se vend à perte : vérifiez les quantités ou les prix.' : ''}</Notice> : null)}

        {/* Un plat à recette n'a pas de stock propre : il suit celui de ses ingrédients. */}
        {(kind === 'ingredient' || comps.length === 0) && (
        <div className="col" style={{ gap: 12 }}>
          <Switch checked={track} onChange={setTrack} disabled={kind === 'ingredient'} label={<span><b>Suivre le stock</b><div className="faint" style={{ fontSize: 12.5 }}>{kind === 'ingredient' ? 'Toujours actif pour un ingrédient.' : 'Le stock diminue à chaque commande et alerte quand il devient faible.'}</div></span>} />
          {track && (
            <div className="form-grid">
              <Field label="Unité"><Input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="bouteille, kg, pièce…" /></Field>
              <Field label="Seuil d’alerte (stock faible)"><DecimalInput value={threshold} onChange={setThreshold} min={0} /></Field>
              {!product && <Field label="Stock de départ" hint="Quantité actuellement en rayon."><DecimalInput value={initial} onChange={setInitial} min={0} /></Field>}
              <Field label="Fournisseur habituel"><Select value={supplierId} onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : '')}><option value="">—</option>{(sups.data?.suppliers ?? []).filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            </div>
          )}
        </div>
        )}

        {kind === 'item' && (
          <div className="col" style={{ gap: 10 }}>
            <div>
              <span className="label">Recette</span>
              <div className="faint" style={{ fontSize: 12.5 }}>Pour UNE portion : chaque ingrédient avec la quantité utilisée (ex. farine 0,125 kg). À chaque vente, le stock de ces ingrédients diminue tout seul. Facultatif pour une boisson.</div>
            </div>
            {comps.map((c, i) => {
              const ing = ingredients.find((g) => g.id === c.componentId);
              const line = ing && c.qty ? (ing.purchasePrice ?? 0) * c.qty : 0;
              return (
                <div key={i} className="row" style={{ gap: 10 }}>
                  <div className="grow"><Select value={c.componentId} onChange={(e) => setComps(comps.map((x, j) => (j === i ? { ...x, componentId: e.target.value ? Number(e.target.value) : '' } : x)))}><option value="">Choisir un ingrédient…</option>{ingredients.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select></div>
                  <div style={{ width: 150 }}><DecimalInput value={c.qty} onChange={(v) => setComps(comps.map((x, j) => (j === i ? { ...x, qty: v } : x)))} suffix={ing?.unit ?? 'qté'} placeholder="0,125" /></div>
                  <div className="tnum faint" style={{ width: 84, textAlign: 'right', fontSize: 13 }} title={ing ? `${fmtQty(c.qty)} ${ing.unit} × ${fmtAr(ing.purchasePrice ?? 0)}` : undefined}>{ing && c.qty ? (ing.purchasePrice ? fmtAr(Math.round(line)) : <span style={{ color: 'var(--warn)' }}>sans prix</span>) : ''}</div>
                  <Button size="sm" variant="ghost" icon onClick={() => setComps(comps.filter((_, j) => j !== i))} aria-label="Retirer"><Trash2 size={15} /></Button>
                </div>
              );
            })}
            <div><Button size="sm" variant="outline" onClick={() => setComps([...comps, { componentId: '', qty: null }])} disabled={!ingredients.length}><Plus size={14} /> Ajouter un ingrédient</Button>{!ingredients.length && <span className="faint" style={{ fontSize: 12.5, marginLeft: 10 }}>Créez d’abord vos ingrédients (onglet « Ingrédients ») ou importez votre Excel.</span>}</div>
          </div>
        )}
      </div>
    </Modal>
  );
}

const MOVES = [
  { value: 'purchase', label: 'Entrée de stock (achat / livraison)', sign: 1 },
  { value: 'loss', label: 'Perte', sign: -1 },
  { value: 'damage', label: 'Produit endommagé', sign: -1 },
  { value: 'expired', label: 'Produit périmé', sign: -1 },
  { value: 'return', label: 'Retour au fournisseur', sign: -1 },
  { value: 'adjustment', label: 'Inventaire (quantité réellement comptée)', sign: 0 },
] as const;

export function MoveModal({ product, initialType = 'purchase', onClose }: { product: Product; initialType?: (typeof MOVES)[number]['value']; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const sups = useQuery({ queryKey: ['stock', 'suppliers'], queryFn: () => api.get<{ suppliers: Supplier[] }>('/stock/suppliers') });
  const [type, setType] = useState<(typeof MOVES)[number]['value']>(initialType);
  const [qty, setQty] = useState<number | null>(null);
  const [cost, setCost] = useState<number | null>(product.purchasePrice ?? null);
  const [supplierId, setSupplierId] = useState<number | ''>(product.supplierId ?? '');
  const [note, setNote] = useState('');
  const m = MOVES.find((x) => x.value === type)!;
  const after = qty == null ? null : type === 'adjustment' ? qty : product.stockQty + m.sign * qty;
  const save = useMutation({
    mutationFn: () => api.post('/stock/movements', { productId: product.id, type, qty: qty ?? 0, unitCost: type === 'purchase' ? cost : undefined, supplierId: supplierId || null, note: note.trim() || null }),
    onSuccess: () => { toast.success('Mouvement de stock enregistré'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e, 'Mouvement refusé'),
  });
  const bad = qty == null || (type !== 'adjustment' && qty <= 0) || (type === 'purchase' && cost == null) || (type === 'adjustment' && note.trim().length < 3) || (after != null && after < 0);
  return (
    <Modal open onClose={onClose} size="narrow" title={`Stock — ${product.name}`} subtitle={`En stock : ${fmtQty(product.stockQty)} ${product.unit}`}
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={bad} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Type de mouvement"><Select value={type} onChange={(e) => setType(e.target.value as typeof type)}>{MOVES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</Select></Field>
        <Field label={type === 'adjustment' ? 'Quantité comptée' : 'Quantité'}><DecimalInput value={qty} onChange={setQty} min={0} suffix={product.unit} autoFocus /></Field>
        {type === 'purchase' && (
          <div className="form-grid">
            <Field label="Prix d’achat unitaire"><NumberInput value={cost} onChange={setCost} suffix="Ar" /></Field>
            <Field label="Fournisseur"><Select value={supplierId} onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : '')}><option value="">—</option>{(sups.data?.suppliers ?? []).filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          </div>
        )}
        <Field label={type === 'adjustment' ? 'Motif (obligatoire)' : 'Remarque'}><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={type === 'adjustment' ? 'ex. inventaire du dimanche' : 'facultatif'} /></Field>
        {after != null && <Notice tone={after < 0 ? 'bad' : 'info'}>Stock après opération : <b>{fmtQty(after)} {product.unit}</b>{after < 0 ? ' — impossible (stock négatif).' : ''}</Notice>}
      </div>
    </Modal>
  );
}
