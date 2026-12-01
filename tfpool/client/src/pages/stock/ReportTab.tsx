import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Scale } from 'lucide-react';
import { api, qs } from '@/api/client';
import { useAuth } from '@/auth/AuthContext';
import { Badge, Button, Empty, Input, Segmented, Skeleton } from '@/components/ui';
import { fmtAr, fmtQty, todayYmd } from '@/lib/format';

interface Item { id: number; name: string; unit: string; kind: 'item' | 'ingredient'; opening: number; entries: number; consumed: number; losses: number; returns: number; adjustments: number; closing: number; stockNow: number; purchaseValue: number | null; consumedValue: number | null }
interface Dish { id: number; name: string; qty: number; revenue: number; cost: number | null; margin: number | null }
interface Report { from: string; to: string; items: Item[]; dishes: Dish[]; totals: { purchases: number; consumed: number } | null }

const pad = (n: number) => String(n).padStart(2, '0');
const monthStart = (ymd: string, back = 0) => { const [y, m] = ymd.split('-').map(Number) as [number, number]; const d = new Date(Date.UTC(y, m - 1 - back, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`; };
const monthEnd = (ymd: string, back = 0) => { const [y, m] = ymd.split('-').map(Number) as [number, number]; const d = new Date(Date.UTC(y, m - back, 0)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const daysAgo = (ymd: string, n: number) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

/** « Bilan » : pour chaque ingrédient / boisson, ce qui est entré, ce qui est sorti (ventes, pertes) et ce qui reste, sur la période choisie. */
export function ReportTab() {
  const { can } = useAuth();
  const today = todayYmd();
  const [period, setPeriod] = useState<'month' | 'last' | 'week' | 'custom'>('month');
  const [custom, setCustom] = useState({ from: monthStart(today), to: today });
  const [kind, setKind] = useState<'all' | 'ingredient' | 'item'>('all');
  const range = period === 'month' ? { from: monthStart(today), to: today } : period === 'last' ? { from: monthStart(today, 1), to: monthEnd(today, 1) } : period === 'week' ? { from: daysAgo(today, 6), to: today } : custom;
  const valid = range.from && range.to && range.from <= range.to;
  const q = useQuery({ queryKey: ['stock', 'report', range.from, range.to], queryFn: () => api.get<Report>(`/stock/report${qs(range)}`), enabled: !!valid });
  const items = useMemo(() => (q.data?.items ?? []).filter((i) => kind === 'all' || i.kind === kind), [q.data, kind]);
  const showCost = q.data?.totals != null;
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="card">
        <div className="card-body">
          <div className="filters">
            <Segmented value={period} onChange={setPeriod} options={[{ value: 'month', label: 'Ce mois' }, { value: 'last', label: 'Mois dernier' }, { value: 'week', label: '7 jours' }, { value: 'custom', label: 'Dates…' }]} />
            {period === 'custom' && <><Input type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} aria-label="Du" /><Input type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} aria-label="Au" /></>}
            <Segmented value={kind} onChange={setKind} options={[{ value: 'all', label: 'Tout' }, { value: 'ingredient', label: 'Ingrédients' }, { value: 'item', label: 'Boissons' }]} />
            {can('stock.manage', 'reports.export') && valid && <a className="btn btn-outline" href={`/api/stock/report/export${qs(range)}`} download><Download size={16} /> Exporter en Excel</a>}
          </div>
          <div className="faint" style={{ fontSize: 12.5, marginTop: 8 }}>Du {range.from} au {range.to}. « Consommé » = ce que les plats vendus ont utilisé (annulations déduites). « Ajust. » = corrections d’inventaire.</div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><div><div className="card-title">Entrées et sorties par produit</div>{showCost && q.data?.totals && <div className="card-sub">Achats de la période : <b>{fmtAr(q.data.totals.purchases)}</b> · matières consommées : <b>{fmtAr(q.data.totals.consumed)}</b></div>}</div></div>
        {q.isLoading ? <div className="card-body"><Skeleton h={200} /></div> : !items.length ? <Empty icon={<Scale size={24} />} title="Aucun mouvement sur cette période">Les achats, ventes, pertes et inventaires apparaîtront ici.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Produit</th><th className="r">Début</th><th className="r">Entrées</th><th className="r">Consommé</th><th className="r">Pertes</th><th className="r">Ajust.</th><th className="r">Fin</th>{showCost && <th className="r">Achats (Ar)</th>}</tr></thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    <td><b>{i.name}</b> <span className="faint" style={{ fontSize: 12 }}>{i.unit}</span></td>
                    <td className="r tnum muted">{fmtQty(i.opening)}</td>
                    <td className="r tnum" style={{ color: i.entries ? 'var(--ok)' : undefined }}>{i.entries ? `+${fmtQty(i.entries)}` : '—'}</td>
                    <td className="r tnum">{i.consumed ? fmtQty(i.consumed) : '—'}</td>
                    <td className="r tnum" style={{ color: i.losses + i.returns ? 'var(--bad)' : undefined }}>{i.losses + i.returns ? fmtQty(i.losses + i.returns) : '—'}</td>
                    <td className="r tnum">{i.adjustments ? `${i.adjustments > 0 ? '+' : ''}${fmtQty(i.adjustments)}` : '—'}</td>
                    <td className="r tnum"><b style={{ color: i.closing <= 0 ? 'var(--bad)' : undefined }}>{fmtQty(i.closing)}</b></td>
                    {showCost && <td className="r tnum muted">{i.purchaseValue ? fmtAr(i.purchaseValue) : '—'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-head"><div><div className="card-title">Plats et boissons vendus</div><div className="card-sub">Ce que la salle a réellement vendu sur la période{showCost ? ', avec le coût des ingrédients et la marge' : ''}.</div></div></div>
        {q.isLoading ? <div className="card-body"><Skeleton h={120} /></div> : !q.data?.dishes.length ? <Empty icon={<Scale size={24} />} title="Aucune vente sur cette période" /> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Plat / boisson</th><th className="r">Quantité</th><th className="r">Chiffre d’affaires</th>{showCost && <th className="r">Coût</th>}{showCost && <th className="r">Marge</th>}</tr></thead>
              <tbody>
                {q.data.dishes.map((d) => (
                  <tr key={d.id}>
                    <td><b>{d.name}</b></td>
                    <td className="r tnum">{d.qty}</td>
                    <td className="r tnum">{fmtAr(d.revenue)}</td>
                    {showCost && <td className="r tnum muted">{d.cost ? fmtAr(d.cost) : <Badge tone="warn">sans recette</Badge>}</td>}
                    {showCost && <td className="r tnum" style={{ color: (d.margin ?? 0) < 0 ? 'var(--bad)' : undefined }}>{d.margin != null ? fmtAr(d.margin) : '—'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
