import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, Boxes, Plus, Search, TriangleAlert, Truck } from 'lucide-react';
import clsx from 'clsx';
import { api, qs } from '@/api/client';
import type { Category, Paged, Product, StockMovement, Supplier } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Field, Input, Modal, Notice, Select, Skeleton, Switch, Tabs } from '@/components/ui';
import { Pager } from '@/components/Pager';
import { useDebounced } from '@/components/CustomerPicker';
import { useToast } from '@/components/toast';
import { fmtAr, fmtDateTime, todayYmd } from '@/lib/format';
import { CarteTab } from './CarteTab';
import { IngredientsTab, InventoryTab, PurchasesTab } from './IngredientsTab';
import { ReportTab } from './ReportTab';
import '@/styles/orders.css';

type Tab = 'carte' | 'ingredients' | 'achats' | 'inventaire' | 'bilan' | 'mouvements' | 'fournisseurs' | 'categories';

export default function StockPage() {
  const { can } = useAuth();
  const tabs = [
    can('products.view') && { value: 'carte' as Tab, label: 'Carte' },
    can('products.view', 'stock.view') && { value: 'ingredients' as Tab, label: 'Ingrédients' },
    can('stock.view', 'stock.manage') && { value: 'achats' as Tab, label: 'Achats' },
    can('stock.manage') && { value: 'inventaire' as Tab, label: 'Inventaire' },
    can('stock.view', 'stock.manage') && { value: 'bilan' as Tab, label: 'Bilan' },
    can('stock.view', 'stock.manage') && { value: 'mouvements' as Tab, label: 'Mouvements' },
    can('stock.view', 'stock.manage') && { value: 'fournisseurs' as Tab, label: 'Fournisseurs' },
    can('products.manage') && { value: 'categories' as Tab, label: 'Catégories' },
  ].filter(Boolean) as { value: Tab; label: string }[];
  const [tab, setTab] = useState<Tab>(tabs[0]?.value ?? 'carte');
  const ov = useQuery({ queryKey: ['stock', 'overview'], queryFn: () => api.get<{ lowStock: { id: number; name: string; unit: string; stockQty: number; threshold: number }[]; outOfStock: { id: number }[]; valuation?: number; trackedCount: number }>('/stock/overview'), enabled: can('stock.view', 'stock.manage') });
  const low = ov.data?.lowStock.length ?? 0;
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Stock & produits</h1><p>Vos plats et boissons, leurs recettes, vos ingrédients et vos achats. Le stock diminue tout seul à chaque vente.</p></div>
        <div className="summary-pills">
          {low > 0 ? <span className="s-pill" style={{ ['--c' as string]: 'var(--warn)' }}><i /> <b>{low}</b> stock{low > 1 ? 's' : ''} faible{low > 1 ? 's' : ''}</span> : ov.data ? <span className="s-pill" style={{ ['--c' as string]: 'var(--ok)' }}><i /> Aucune alerte de stock</span> : null}
          {ov.data?.valuation != null && <span className="s-pill">Valeur du stock <b className="tnum">{fmtAr(ov.data.valuation)}</b></span>}
        </div>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={tabs.map((t) => (t.value === 'ingredients' && low ? { ...t, count: low } : t))} />
      {tab === 'carte' && <CarteTab />}
      {tab === 'ingredients' && <IngredientsTab />}
      {tab === 'achats' && <PurchasesTab />}
      {tab === 'inventaire' && <InventoryTab />}
      {tab === 'bilan' && <ReportTab />}
      {tab === 'mouvements' && <MovementsTab />}
      {tab === 'fournisseurs' && <SuppliersTab />}
      {tab === 'categories' && <CategoriesTab />}
    </div>
  );
}

/* ───────────── Mouvements ───────────── */
function MovementsTab() {
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(todayYmd());
  const [offset, setOffset] = useState(0);
  const q = useQuery({ queryKey: ['stock', 'movements', type, from, to, offset], queryFn: () => api.get<Paged<StockMovement>>(`/stock/movements${qs({ type, from, to, limit: 40, offset })}`), placeholderData: (p) => p });
  const r = <T,>(set: (v: T) => void) => (v: T) => { set(v); setOffset(0); };
  const tone = (t: string) => (['purchase', 'initial', 'sale_cancel'].includes(t) ? 'ok' : ['loss', 'damage', 'expired'].includes(t) ? 'bad' : t === 'sale' ? 'info' : 'warn') as 'ok' | 'bad' | 'info' | 'warn';
  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 8 }}>
        <div className="filters">
          <Select value={type} onChange={(e) => r(setType)(e.target.value)}><option value="">Tous les mouvements</option><option value="purchase">Entrées</option><option value="sale">Ventes</option><option value="sale_cancel">Annulations de vente</option><option value="loss">Pertes</option><option value="damage">Endommagés</option><option value="expired">Périmés</option><option value="adjustment">Inventaires</option></Select>
          <Input type="date" value={from} onChange={(e) => r(setFrom)(e.target.value)} aria-label="Du" />
          <Input type="date" value={to} onChange={(e) => r(setTo)(e.target.value)} aria-label="Au" />
        </div>
      </div>
      {q.isLoading ? <div className="card-body"><Skeleton h={200} /></div> : !q.data?.items.length ? <Empty icon={<Boxes size={24} />} title="Aucun mouvement">Les entrées, ventes, pertes et inventaires apparaîtront ici.</Empty> : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Date</th><th>Produit</th><th>Mouvement</th><th className="r">Quantité</th><th className="r">Stock après</th><th>Par</th></tr></thead>
            <tbody>
              {q.data.items.map((m) => (
                <tr key={m.id}>
                  <td className="muted">{fmtDateTime(m.at)}</td>
                  <td><b>{m.productName}</b>{m.note && <div className="faint" style={{ fontSize: 12 }}>{m.note}</div>}</td>
                  <td><Badge tone={tone(m.type)}>{m.typeLabel}</Badge>{m.unitCost != null && m.type === 'purchase' && <div className="faint" style={{ fontSize: 12 }}>à {fmtAr(m.unitCost)}{m.supplierName ? ` · ${m.supplierName}` : ''}</div>}</td>
                  <td className="r tnum"><b style={{ color: m.qty < 0 ? 'var(--bad)' : 'var(--ok)' }}>{m.qty > 0 ? '+' : ''}{m.qty}</b> <span className="faint">{m.unit}</span></td>
                  <td className="r tnum">{m.balanceAfter}</td>
                  <td className="muted">{m.user ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-body" style={{ paddingTop: 0 }}><Pager total={q.data?.total ?? 0} limit={40} offset={offset} onChange={setOffset} /></div>
    </div>
  );
}

/* ───────────── Fournisseurs ───────────── */
function SuppliersTab() {
  const { can } = useAuth();
  const [edit, setEdit] = useState<Supplier | 'new' | null>(null);
  const q = useQuery({ queryKey: ['stock', 'suppliers'], queryFn: () => api.get<{ suppliers: Supplier[] }>('/stock/suppliers') });
  return (
    <div className="card">
      <div className="card-head"><div><div className="card-title">Fournisseurs</div><div className="card-sub">Utilisés à l’entrée de stock et dans les fiches produits.</div></div>{can('stock.manage') && <Button variant="primary" size="sm" onClick={() => setEdit('new')}><Plus size={15} /> Fournisseur</Button>}</div>
      <div className="card-body">
        {q.isLoading ? <Skeleton h={80} /> : !q.data?.suppliers.length ? <Empty icon={<Truck size={24} />} title="Aucun fournisseur">Ajoutez vos fournisseurs pour suivre vos achats.</Empty> : q.data.suppliers.map((s) => (
          <div key={s.id} className="tx-row" style={{ opacity: s.isActive ? 1 : 0.5 }}>
            <div className="avatar"><Truck size={16} /></div>
            <div className="grow"><b>{s.name}</b><div className="faint" style={{ fontSize: 12 }}>{[s.phone, s.email, s.address].filter(Boolean).join(' · ') || 'Aucune coordonnée'} · {s.productCount} produit(s)</div></div>
            {can('stock.manage') && <Button size="sm" variant="ghost" onClick={() => setEdit(s)}>Modifier</Button>}
          </div>
        ))}
      </div>
      {edit && <SupplierModal s={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function SupplierModal({ s, onClose }: { s: Supplier | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: s?.name ?? '', phone: s?.phone ?? '', email: s?.email ?? '', address: s?.address ?? '', isActive: s?.isActive ?? true });
  const save = useMutation({
    mutationFn: () => (s ? api.patch(`/stock/suppliers/${s.id}`, f) : api.post('/stock/suppliers', f)),
    onSuccess: () => { toast.success('Fournisseur enregistré'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title={s ? 'Modifier le fournisseur' : 'Nouveau fournisseur'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!f.name.trim()} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Nom"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="Téléphone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="E-mail"><Input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Adresse"><Input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        {s && <Switch checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label="Fournisseur actif" />}
      </div>
    </Modal>
  );
}

/* ───────────── Catégories ───────────── */
function CategoriesTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<Category | 'new' | null>(null);
  const q = useQuery({ queryKey: ['catalog', 'categories'], queryFn: () => api.get<{ categories: Category[] }>('/catalog/categories') });
  const kindLabel = { drink: 'Boissons', food: 'Restauration', other: 'Autres' };
  const toggle = useMutation({ mutationFn: (v: { id: number; isActive: boolean }) => api.patch(`/catalog/categories/${v.id}`, { isActive: v.isActive }), onSuccess: () => void qc.invalidateQueries(), onError: (e) => toast.fail(e) });
  return (
    <div className="card">
      <div className="card-head"><div><div className="card-title">Catégories de produits</div><div className="card-sub">Le type (boissons / restauration / autres) alimente les revenus par activité dans les statistiques.</div></div><Button variant="primary" size="sm" onClick={() => setEdit('new')}><Plus size={15} /> Catégorie</Button></div>
      <div className="card-body">
        {q.data?.categories.map((c) => (
          <div key={c.id} className="tx-row" style={{ opacity: c.isActive ? 1 : 0.5 }}>
            <div className="grow"><b>{c.name}</b><div className="faint" style={{ fontSize: 12 }}>Revenus : {kindLabel[c.kind]} · {c.productCount} produit(s)</div></div>
            <Button size="sm" variant="ghost" onClick={() => setEdit(c)}>Modifier</Button>
            <Button size="sm" variant="ghost" onClick={() => toggle.mutate({ id: c.id, isActive: !c.isActive })}>{c.isActive ? 'Retirer' : 'Réactiver'}</Button>
          </div>
        ))}
      </div>
      {edit && <CategoryModal c={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function CategoryModal({ c, onClose }: { c: Category | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(c?.name ?? '');
  const [kind, setKind] = useState<Category['kind']>(c?.kind ?? 'drink');
  const save = useMutation({
    mutationFn: () => (c ? api.patch(`/catalog/categories/${c.id}`, { name: name.trim(), kind }) : api.post('/catalog/categories', { name: name.trim(), kind })),
    onSuccess: () => { toast.success('Catégorie enregistrée'); void qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.fail(e),
  });
  return (
    <Modal open onClose={onClose} size="narrow" title={c ? 'Modifier la catégorie' : 'Nouvelle catégorie'} footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>Enregistrer</Button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label="Nom"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. Cocktails, Snacks…" autoFocus /></Field>
        <Field label="Compte dans les revenus de" hint="Pour les statistiques : boissons, restauration ou autres."><Select value={kind} onChange={(e) => setKind(e.target.value as Category['kind'])}><option value="drink">Boissons</option><option value="food">Restauration</option><option value="other">Autres</option></Select></Field>
      </div>
    </Modal>
  );
}
