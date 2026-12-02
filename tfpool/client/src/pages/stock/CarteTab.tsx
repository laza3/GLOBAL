import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileSpreadsheet, Plus, Search, TriangleAlert, UtensilsCrossed } from 'lucide-react';
import { api, qs } from '@/api/client';
import type { Product } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Input, Modal, Notice, Segmented, Skeleton } from '@/components/ui';
import { useToast } from '@/components/toast';
import { fmtAr } from '@/lib/format';
import { ProductModal } from './ProductModal';

interface ImportPlan {
  ingredients: { name: string }[];
  drinks: { name: string }[];
  dishes: { name: string; recipe: unknown[] }[];
  issues: { level: 'warn' | 'info'; text: string }[];
}
interface Preview { plan: ImportPlan; existing: { ingredients: number; drinks: number; dishes: number } }
interface Applied { result: { ingredients: number; drinks: number; dishes: number; recipeLines: number; alreadyThere: string[] }; issues: ImportPlan['issues'] }

/** « Carte » : ce qu'on vend (plats et boissons), avec le coût des ingrédients et la marge. */
export function CarteTab() {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [show, setShow] = useState<'all' | 'food' | 'drink'>('all');
  const [edit, setEdit] = useState<Product | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const q = useQuery({ queryKey: ['catalog', 'products', 'carte'], queryFn: () => api.get<{ products: Product[] }>(`/catalog/products${qs({ kind: 'item' })}`) });
  const retire = useMutation({
    mutationFn: (id: number) => api.post(`/catalog/products/${id}/active`, { active: false }),
    onSuccess: () => { toast.success('Retiré de la carte'); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e),
  });
  const manage = can('products.manage');
  const all = q.data?.products ?? [];
  const list = all.filter((p) => (show === 'all' || p.categoryKind === show) && (!text.trim() || p.name.toLowerCase().includes(text.trim().toLowerCase())));
  const showCost = all.some((p) => p.purchasePrice != null);
  const costOf = (p: Product) => (p.recipeCost ?? p.purchasePrice ?? 0) || null;
  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 8 }}>
        <div className="filters">
          <div className="input-with-icon" style={{ flex: '1 1 200px' }}><Search size={16} /><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Rechercher un plat ou une boisson…" /></div>
          <Segmented value={show} onChange={setShow} options={[{ value: 'all', label: 'Tout' }, { value: 'food', label: 'Plats' }, { value: 'drink', label: 'Boissons' }]} />
          {manage && (
            <Button variant="primary" onClick={() => setEdit('new')}><Plus size={16} /> Plat ou boisson</Button>
          )}
        </div>
      </div>
      {q.isLoading ? <div className="card-body"><Skeleton h={200} /></div> : !list.length ? (
        <Empty icon={<UtensilsCrossed size={24} />} title={all.length ? 'Aucun résultat' : 'La carte est vide'}
          action={manage && !all.length ? <Button variant="primary" onClick={() => setEdit('new')}><Plus size={16} /> Ajouter un plat</Button> : undefined}>
          {all.length ? 'Essayez un autre mot.' : manage ? 'Ajoutez votre premier plat. Pour reprendre d’un coup votre fichier Excel (plats, recettes, boissons), utilisez le lien « Importer depuis un fichier Excel » en bas de cette page.' : 'Le catalogue est vide.'}
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Plat / boisson</th><th className="r">Prix de vente</th>{showCost && <th className="r">Coût</th>}{showCost && <th className="r">Marge</th>}<th>Disponible</th><th /></tr></thead>
            <tbody>
              {list.map((p) => {
                const cost = costOf(p);
                const margin = cost != null ? p.salePrice - cost : null;
                const noRecipe = p.categoryKind === 'food' && !p.components.length && !p.trackStock;
                return (
                  <tr key={p.id}>
                    <td>
                      <b>{p.name}</b>
                      <div className="chips" style={{ marginTop: 4 }}>
                        <span className="faint" style={{ fontSize: 12 }}>{p.categoryName ?? '—'}{p.components.length > 0 ? ` · ${p.components.length} ingrédient${p.components.length > 1 ? 's' : ''}` : ''}</span>
                        {noRecipe && <Badge tone="warn">Sans recette</Badge>}
                        {p.missingPrice && <Badge tone="warn">Ingrédient sans prix</Badge>}
                        {margin != null && margin <= 0 && <Badge tone="bad">Vendu à perte</Badge>}
                      </div>
                    </td>
                    <td className="r tnum"><b>{fmtAr(p.salePrice)}</b></td>
                    {showCost && <td className="r tnum muted">{cost != null ? fmtAr(cost) : '—'}</td>}
                    {showCost && <td className="r tnum" style={{ color: margin != null && margin <= 0 ? 'var(--bad)' : undefined }}>{margin != null ? <>{fmtAr(margin)} <span className="faint" style={{ fontSize: 12 }}>({Math.round((margin / p.salePrice) * 100)} %)</span></> : '—'}</td>}
                    <td className="tnum">{p.available != null ? <span style={{ color: p.available <= 0 ? 'var(--bad)' : undefined }}>{p.available <= 0 ? 'Épuisé' : `${p.available} portion${p.available > 1 ? 's' : ''}`}</span> : <span className="faint">—</span>}</td>
                    <td className="r">{manage && <div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}><Button size="sm" variant="outline" onClick={() => setEdit(p)}>{p.components.length || p.categoryKind === 'food' ? 'Recette' : 'Modifier'}</Button><Button size="sm" variant="ghost" onClick={() => { if (window.confirm(`Retirer « ${p.name} » de la carte ? (L’historique est conservé.)`)) retire.mutate(p.id); }}>Retirer</Button></div>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {manage && (
        <div className="card-body" style={{ paddingTop: 4, display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--text-3)', fontSize: 12.5 }} onClick={() => setImporting(true)}><FileSpreadsheet size={13} /> Importer depuis un fichier Excel</button>
        </div>
      )}
      {edit && <ProductModal product={edit === 'new' ? null : edit} fixedKind="item" onClose={() => setEdit(null)} />}
      {importing && <ImportModal onClose={() => setImporting(false)} />}
    </div>
  );
}

/** Importer le classeur Excel de la salle : on choisit le fichier, on VOIT ce qui sera créé et ce qui est à vérifier, puis on confirme. */
function ImportModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [done, setDone] = useState<Applied | null>(null);
  const preview = useMutation({ mutationFn: (f: File) => api.upload<Preview>('/catalog/import/preview', f), onError: (e) => toast.fail(e, 'Lecture impossible') });
  const apply = useMutation({
    mutationFn: (f: File) => api.upload<Applied>('/catalog/import/apply', f),
    onSuccess: (r) => { setDone(r); void qc.invalidateQueries(); },
    onError: (e) => toast.fail(e, 'Import impossible'),
  });
  const p = preview.data;
  const warns = p?.plan.issues.filter((i) => i.level === 'warn') ?? [];
  const infos = p?.plan.issues.filter((i) => i.level === 'info') ?? [];
  const withRecipe = p?.plan.dishes.filter((d) => d.recipe.length).length ?? 0;
  return (
    <Modal open onClose={onClose} size="wide" title="Importer depuis Excel" subtitle="Plats, recettes, ingrédients et boissons : tout est créé d’un coup. Rien n’est écrasé."
      footer={done ? <Button variant="primary" onClick={onClose}>Terminer</Button> : <><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" loading={apply.isPending} disabled={!file || !p} onClick={() => file && apply.mutate(file)}>Importer maintenant</Button></>}>
      <div className="col" style={{ gap: 14 }}>
        {done ? (
          <>
            <Notice tone="ok" icon={<CheckCircle2 size={18} />}><b>Import terminé.</b> {done.result.dishes} plat(s), {done.result.drinks} boisson(s), {done.result.ingredients} ingrédient(s) et {done.result.recipeLines} ligne(s) de recette ajoutés.{done.result.alreadyThere.length ? ` ${done.result.alreadyThere.length} élément(s) existaient déjà et n’ont pas été modifiés.` : ''}</Notice>
            <div className="card" style={{ background: 'var(--surface-2)', padding: 14 }}>
              <b>Et maintenant ?</b>
              <ol style={{ margin: '8px 0 0 18px', padding: 0, lineHeight: 1.7 }}>
                <li>Onglet <b>Inventaire</b> : comptez vos ingrédients et boissons (stock de départ).</li>
                <li>Onglet <b>Ingrédients</b> : renseignez les prix manquants et les seuils d’alerte.</li>
                <li>Onglet <b>Carte</b> : complétez les plats « sans recette » ou « vendus à perte ».</li>
              </ol>
            </div>
          </>
        ) : (
          <>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <input ref={input} type="file" accept=".xlsx,.xlsm" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f) preview.mutate(f); }} />
              <Button variant={file ? 'outline' : 'primary'} onClick={() => input.current?.click()}><FileSpreadsheet size={16} /> {file ? 'Choisir un autre fichier' : 'Choisir mon fichier Excel'}</Button>
              {file && <span className="muted">{file.name}</span>}
            </div>
            {!file && <div className="faint" style={{ fontSize: 13 }}>Le fichier de gestion de la salle (.xlsx ou .xlsm) avec ses feuilles « Menu », « Recettes », « Achats ingrédients » et « Achats Produit ». Aucune macro n’est exécutée.</div>}
            {preview.isPending && <Skeleton h={120} />}
            {p && (
              <>
                <div className="summary-pills">
                  <span className="s-pill"><b>{p.plan.dishes.length}</b> plats ({withRecipe} avec recette)</span>
                  <span className="s-pill"><b>{p.plan.drinks.length}</b> boissons</span>
                  <span className="s-pill"><b>{p.plan.ingredients.length}</b> ingrédients</span>
                  {p.existing.ingredients + p.existing.drinks + p.existing.dishes > 0 && <span className="s-pill" style={{ ['--c' as string]: 'var(--info)' }}><b>{p.existing.ingredients + p.existing.drinks + p.existing.dishes}</b> déjà présents (laissés tels quels)</span>}
                </div>
                {warns.length > 0 && (
                  <Notice tone="warn" icon={<TriangleAlert size={18} />}>
                    <b>{warns.length} point{warns.length > 1 ? 's' : ''} à vérifier</b> (l’import reste possible, vous corrigerez ensuite) :
                    <ul style={{ margin: '6px 0 0 18px', padding: 0, maxHeight: 190, overflowY: 'auto', lineHeight: 1.55 }}>{warns.map((w, i) => <li key={i}>{w.text}</li>)}</ul>
                  </Notice>
                )}
                {infos.length > 0 && <div className="faint" style={{ fontSize: 13 }}>{infos.map((w, i) => <div key={i}>• {w.text}</div>)}</div>}
                {!warns.length && <Notice tone="ok" icon={<CheckCircle2 size={18} />}>Aucun problème détecté dans le fichier.</Notice>}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
