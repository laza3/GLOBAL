import { getDb } from '../../db/connection';
import { businessDate } from '@shared/time';
import { AppError, notFound } from '../../lib/errors';
import { dayCutoffHour } from '../settings/service';

export type MovementType = 'initial' | 'purchase' | 'sale' | 'sale_cancel' | 'adjustment' | 'loss' | 'damage' | 'expired' | 'return';

/** Quantités de stock : 6 décimales (une recette peut demander 0,00375 kg de levure). */
export const roundQty = (n: number) => Math.round(n * 1_000_000) / 1_000_000;

export interface ProductRow {
  id: number;
  name: string;
  category_id: number | null;
  kind: 'item' | 'ingredient';
  sku: string | null;
  unit: string;
  sale_price: number;
  purchase_price: number;
  track_stock: number;
  stock_qty: number;
  low_stock_threshold: number;
  supplier_id: number | null;
  is_active: number;
  notes: string | null;
}

export function getProduct(id: number): ProductRow {
  const p = getDb().prepare('SELECT * FROM products WHERE id = ?').get(id) as ProductRow | undefined;
  if (!p) throw notFound('Produit introuvable.');
  return p;
}

export interface StockChange {
  productId: number;
  /** Variation signée : + entrée, − sortie. */
  delta: number;
  type: MovementType;
  unitCost?: number | null;
  supplierId?: number | null;
  refType?: string | null;
  refId?: number | null;
  note?: string | null;
  userId: number | null;
  /** Autorise un solde négatif (jamais par défaut). */
  allowNegative?: boolean;
}

/** Seul point d'écriture du stock : met à jour le solde ET journalise le mouvement dans la même transaction. */
export function applyStock(c: StockChange): number {
  const db = getDb();
  const p = getProduct(c.productId);
  const next = roundQty(p.stock_qty + c.delta);
  if (next < -1e-9 && !c.allowNegative) throw new AppError(409, 'insufficient_stock', `Stock insuffisant pour « ${p.name} » (disponible : ${p.stock_qty} ${p.unit}).`, { productId: p.id });
  const now = Date.now();
  db.prepare('UPDATE products SET stock_qty = ?, updated_at = ? WHERE id = ?').run(next, now, p.id);
  db.prepare(
    `INSERT INTO stock_movements (product_id, type, qty, unit_cost, balance_after, supplier_id, ref_type, ref_id, note, business_date, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(p.id, c.type, roundQty(c.delta), c.unitCost ?? null, next, c.supplierId ?? null, c.refType ?? null, c.refId ?? null, c.note ?? null, businessDate(now, dayCutoffHour()), c.userId, now);
  return next;
}

export interface Component {
  componentId: number;
  name: string;
  qty: number;
  unit: string;
  purchasePrice: number;
  stockQty: number;
}

export function getComponents(productId: number): Component[] {
  return (
    getDb()
      .prepare(
        `SELECT pc.component_id AS componentId, c.name, pc.qty, c.unit, c.purchase_price AS purchasePrice, c.stock_qty AS stockQty
         FROM product_components pc JOIN products c ON c.id = pc.component_id WHERE pc.product_id = ? ORDER BY c.name`,
      )
      .all(productId) as Component[]
  );
}

/** Coût de revient d'une unité vendue : somme des ingrédients de la recette, sinon prix d'achat du produit. */
export function unitCost(p: ProductRow): number {
  const comps = getComponents(p.id);
  if (comps.length) return Math.round(comps.reduce((a, c) => a + c.qty * c.purchasePrice, 0));
  return p.purchase_price;
}

/** Besoins en stock pour vendre `qty` unités d'un produit : lui-même (si suivi) et les ingrédients de sa recette. */
export function stockNeeds(p: ProductRow, qty: number): { productId: number; name: string; qty: number; available: number; unit: string }[] {
  const needs: { productId: number; name: string; qty: number; available: number; unit: string }[] = [];
  if (p.track_stock) needs.push({ productId: p.id, name: p.name, qty, available: p.stock_qty, unit: p.unit });
  for (const c of getComponents(p.id)) needs.push({ productId: c.componentId, name: c.name, qty: roundQty(c.qty * qty), available: c.stockQty, unit: c.unit });
  return needs;
}
