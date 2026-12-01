import express, { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zAmount, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { hasPerm, requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { formatAr } from '@shared/money';
import { applyStock, getComponents, getProduct, roundQty, unitCost, type ProductRow } from '../stock/service';
import { applyPlan, existingNames, norm, parseWorkbook } from './import';

export const catalogRouter = Router(); // /api/catalog

// ═══════════════ Catégories ═══════════════
const catDto = (c: Record<string, any>) => ({ id: c.id, name: c.name, kind: c.kind as 'drink' | 'food' | 'other', position: c.position, isActive: !!c.is_active, productCount: c.product_count ?? 0 });

catalogRouter.get('/categories', requirePerm('products.view', 'orders.view', 'stock.view'), (_req, res) => {
  const rows = getDb().prepare('SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.is_active = 1) AS product_count FROM product_categories c ORDER BY c.is_active DESC, c.position, c.id').all() as Record<string, any>[];
  res.json({ categories: rows.map(catDto) });
});

const catSchema = z.object({ name: zReq(40), kind: z.enum(['drink', 'food', 'other']) });

catalogRouter.post('/categories', requirePerm('products.manage'), (req, res) => {
  const b = body(req, catSchema);
  const id = tx(() => {
    const db = getDb();
    if (db.prepare('SELECT 1 FROM product_categories WHERE name = ? COLLATE NOCASE AND is_active = 1').get(b.name)) throw conflict('Une catégorie porte déjà ce nom.');
    const pos = ((db.prepare('SELECT COALESCE(MAX(position),0) AS m FROM product_categories').get() as { m: number }).m ?? 0) + 1;
    const r = db.prepare('INSERT INTO product_categories (name, kind, position, created_at) VALUES (?,?,?,?)').run(b.name, b.kind, pos, Date.now());
    logActivity({ user: req.user!, action: 'catalog.category_create', entityType: 'category', entityId: Number(r.lastInsertRowid), summary: `Catégorie « ${b.name} » créée`, ip: clientIp(req) });
    return Number(r.lastInsertRowid);
  });
  emitChange('catalog', 'activity');
  res.status(201).json({ id });
});

catalogRouter.patch('/categories/:id', requirePerm('products.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, catSchema.partial().extend({ isActive: z.boolean().optional() }));
  tx(() => {
    const db = getDb();
    const c = db.prepare('SELECT * FROM product_categories WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!c) throw notFound('Catégorie introuvable.');
    const name = b.name ?? c.name;
    if (b.name && db.prepare('SELECT 1 FROM product_categories WHERE name = ? COLLATE NOCASE AND is_active = 1 AND id <> ?').get(b.name, id)) throw conflict('Une catégorie porte déjà ce nom.');
    if (b.isActive === false && db.prepare('SELECT 1 FROM products WHERE category_id = ? AND is_active = 1').get(id)) throw conflict('Cette catégorie contient encore des produits actifs.');
    db.prepare('UPDATE product_categories SET name = ?, kind = ?, is_active = ? WHERE id = ?').run(name, b.kind ?? c.kind, b.isActive === undefined ? c.is_active : b.isActive ? 1 : 0, id);
    logActivity({ user: req.user!, action: 'catalog.category_update', entityType: 'category', entityId: id, summary: `Catégorie « ${name} » modifiée`, detail: b, ip: clientIp(req) });
  });
  emitChange('catalog', 'activity');
  res.json({ ok: true });
});

// ═══════════════ Produits ═══════════════
export function productDto(p: ProductRow & { category_name?: string | null; category_kind?: string | null; supplier_name?: string | null }, canCost: boolean) {
  const comps = getComponents(p.id);
  const recipeCost = comps.length ? Math.round(comps.reduce((a, c) => a + c.qty * c.purchasePrice, 0)) : null;
  // Disponibilité réelle : produit suivi ET ingrédients de la recette
  let available: number | null = null;
  if (p.track_stock) available = p.stock_qty;
  for (const c of comps) {
    const n = Math.floor((c.stockQty / c.qty) * 1000) / 1000;
    available = available == null ? n : Math.min(available, n);
  }
  return {
    id: p.id, name: p.name, categoryId: p.category_id, categoryName: p.category_name ?? null, categoryKind: (p.category_kind ?? 'other') as 'drink' | 'food' | 'other', kind: p.kind, sku: p.sku, unit: p.unit,
    salePrice: p.sale_price, purchasePrice: canCost ? p.purchase_price : null, recipeCost: canCost ? recipeCost : null,
    trackStock: !!p.track_stock, stockQty: p.stock_qty, lowStockThreshold: p.low_stock_threshold,
    isLow: !!p.track_stock && p.low_stock_threshold > 0 && p.stock_qty <= p.low_stock_threshold,
    available: available != null ? Math.floor(available) : null,
    supplierId: p.supplier_id, supplierName: p.supplier_name ?? null, isActive: !!p.is_active, notes: p.notes,
    components: comps.map((c) => ({ componentId: c.componentId, name: c.name, qty: c.qty, unit: c.unit, purchasePrice: canCost ? c.purchasePrice : null })),
    missingPrice: canCost && comps.some((c) => c.purchasePrice === 0),
  };
}

const PSEL = `SELECT p.*, c.name AS category_name, c.kind AS category_kind, s.name AS supplier_name FROM products p LEFT JOIN product_categories c ON c.id = p.category_id LEFT JOIN suppliers s ON s.id = p.supplier_id`;
const canSeeCost = (req: Parameters<typeof hasPerm>[0]) => hasPerm(req, 'products.manage') || hasPerm(req, 'stock.manage') || hasPerm(req, 'finance.view');

const listQuery = z.object({
  q: z.string().trim().max(80).optional(),
  categoryId: z.coerce.number().int().optional(),
  kind: z.enum(['item', 'ingredient']).optional(),
  all: z.coerce.boolean().optional(),
  low: z.coerce.boolean().optional(),
});

catalogRouter.get('/products', requirePerm('products.view', 'orders.view', 'stock.view'), (req, res) => {
  const q = query(req, listQuery);
  const where: string[] = [];
  const args: unknown[] = [];
  if (!q.all) where.push('p.is_active = 1');
  if (q.q) { where.push('(p.name LIKE ? OR p.sku LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`); }
  if (q.categoryId) { where.push('p.category_id = ?'); args.push(q.categoryId); }
  if (q.kind) { where.push('p.kind = ?'); args.push(q.kind); }
  if (q.low) where.push('p.track_stock = 1 AND p.low_stock_threshold > 0 AND p.stock_qty <= p.low_stock_threshold');
  const rows = getDb().prepare(`${PSEL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.is_active DESC, c.position, p.name COLLATE NOCASE`).all(...args) as (ProductRow & { category_name: string | null; category_kind: string | null; supplier_name: string | null })[];
  const cost = canSeeCost(req);
  res.json({ products: rows.map((r) => productDto(r, cost)) });
});

const compSchema = z.object({ componentId: z.number().int().positive(), qty: z.number().positive().max(100000) });
const productSchema = z.object({
  name: zReq(80),
  categoryId: z.number().int().positive().nullable().default(null),
  kind: z.enum(['item', 'ingredient']).default('item'),
  sku: zOpt(40),
  unit: z.string().trim().min(1).max(20).default('unité'),
  salePrice: zAmount.default(0),
  purchasePrice: zAmount.default(0),
  trackStock: z.boolean().default(false),
  lowStockThreshold: z.number().min(0).max(1_000_000).default(0),
  supplierId: z.number().int().positive().nullable().default(null),
  notes: zOpt(300),
  components: z.array(compSchema).max(30).default([]),
  /** Stock de départ (création uniquement) : enregistré comme mouvement « initial ». */
  initialStock: z.number().min(0).max(1_000_000).optional(),
});

function checkProduct(b: z.infer<typeof productSchema>, selfId = 0) {
  const db = getDb();
  if (b.kind === 'ingredient' && b.components.length) throw badRequest('Un ingrédient ne peut pas avoir de recette.');
  if (b.kind === 'item' && b.salePrice <= 0) throw badRequest('Un produit vendu doit avoir un prix de vente supérieur à 0.');
  if (b.categoryId && !db.prepare('SELECT 1 FROM product_categories WHERE id = ?').get(b.categoryId)) throw badRequest('Catégorie inconnue.');
  if (b.supplierId && !db.prepare('SELECT 1 FROM suppliers WHERE id = ?').get(b.supplierId)) throw badRequest('Fournisseur inconnu.');
  if (db.prepare('SELECT 1 FROM products WHERE name = ? COLLATE NOCASE AND is_active = 1 AND id <> ?').get(b.name, selfId)) throw conflict('Un produit actif porte déjà ce nom.');
  const seen = new Set<number>();
  for (const c of b.components) {
    if (c.componentId === selfId || seen.has(c.componentId)) throw badRequest('Recette invalide (composant en double ou identique au produit).');
    seen.add(c.componentId);
    const comp = db.prepare('SELECT kind, name FROM products WHERE id = ? AND is_active = 1').get(c.componentId) as { kind: string; name: string } | undefined;
    if (!comp) throw badRequest('Un composant de la recette est introuvable.');
    if (comp.kind !== 'ingredient') throw badRequest(`« ${comp.name} » n'est pas un ingrédient : seuls les ingrédients (non vendus, suivis en stock) peuvent composer une recette.`);
  }
}

function saveComponents(productId: number, comps: { componentId: number; qty: number }[]) {
  const db = getDb();
  db.prepare('DELETE FROM product_components WHERE product_id = ?').run(productId);
  const ins = db.prepare('INSERT INTO product_components (product_id, component_id, qty) VALUES (?,?,?)');
  for (const c of comps) ins.run(productId, c.componentId, c.qty);
}

catalogRouter.post('/products', requirePerm('products.manage'), (req, res) => {
  const b = body(req, productSchema);
  const id = tx(() => {
    const db = getDb();
    checkProduct(b);
    const track = b.kind === 'ingredient' ? true : b.trackStock;
    const now = Date.now();
    const r = db
      .prepare(`INSERT INTO products (name, category_id, kind, sku, unit, sale_price, purchase_price, track_stock, low_stock_threshold, supplier_id, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(b.name, b.categoryId, b.kind, b.sku || null, b.unit, b.kind === 'ingredient' ? 0 : b.salePrice, b.purchasePrice, track ? 1 : 0, b.lowStockThreshold, b.supplierId, b.notes || null, now, now);
    const pid = Number(r.lastInsertRowid);
    saveComponents(pid, b.components);
    if (track && b.initialStock && b.initialStock > 0) applyStock({ productId: pid, delta: b.initialStock, type: 'initial', unitCost: b.purchasePrice, note: 'Stock de départ', userId: req.user!.id });
    logActivity({ user: req.user!, action: 'catalog.product_create', entityType: 'product', entityId: pid, summary: `Produit « ${b.name} » créé (${formatAr(b.salePrice)})`, ip: clientIp(req) });
    return pid;
  });
  emitChange('catalog', 'stock', 'activity');
  res.status(201).json({ id });
});

catalogRouter.put('/products/:id', requirePerm('products.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, productSchema);
  tx(() => {
    const db = getDb();
    const before = getProduct(id);
    checkProduct(b, id);
    const track = b.kind === 'ingredient' ? true : b.trackStock;
    if (before.kind !== b.kind && db.prepare('SELECT 1 FROM order_items WHERE product_id = ?').get(id)) throw conflict('Le type ne peut plus changer : ce produit a déjà été vendu.');
    db.prepare(`UPDATE products SET name=?, category_id=?, kind=?, sku=?, unit=?, sale_price=?, purchase_price=?, track_stock=?, low_stock_threshold=?, supplier_id=?, notes=?, updated_at=? WHERE id=?`)
      .run(b.name, b.categoryId, b.kind, b.sku || null, b.unit, b.kind === 'ingredient' ? 0 : b.salePrice, b.purchasePrice, track ? 1 : 0, b.lowStockThreshold, b.supplierId, b.notes || null, Date.now(), id);
    saveComponents(id, b.components);
    const changes: string[] = [];
    if (before.sale_price !== b.salePrice) changes.push(`prix de vente ${formatAr(before.sale_price)} → ${formatAr(b.salePrice)}`);
    if (before.purchase_price !== b.purchasePrice) changes.push(`prix d'achat ${formatAr(before.purchase_price)} → ${formatAr(b.purchasePrice)}`);
    logActivity({
      user: req.user!, action: before.sale_price !== b.salePrice ? 'catalog.price_change' : 'catalog.product_update', entityType: 'product', entityId: id,
      summary: `Produit « ${b.name} » modifié${changes.length ? ` (${changes.join(', ')})` : ''}`, detail: { before: { sale: before.sale_price, purchase: before.purchase_price }, after: { sale: b.salePrice, purchase: b.purchasePrice } }, ip: clientIp(req),
    });
  });
  emitChange('catalog', 'stock', 'activity');
  res.json({ ok: true });
});

catalogRouter.post('/products/:id/active', requirePerm('products.manage'), (req, res) => {
  const id = intParam(req);
  const { active } = body(req, z.object({ active: z.boolean() }));
  tx(() => {
    const db = getDb();
    const p = getProduct(id);
    if (active && db.prepare('SELECT 1 FROM products WHERE name = ? COLLATE NOCASE AND is_active = 1 AND id <> ?').get(p.name, id)) throw conflict('Un produit actif porte déjà ce nom.');
    if (!active && db.prepare('SELECT 1 FROM product_components pc JOIN products x ON x.id = pc.product_id WHERE pc.component_id = ? AND x.is_active = 1').get(id)) throw conflict('Cet ingrédient est utilisé dans la recette d’un produit actif.');
    db.prepare('UPDATE products SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, Date.now(), id);
    logActivity({ user: req.user!, action: 'catalog.product_toggle', entityType: 'product', entityId: id, summary: `Produit « ${p.name} » ${active ? 'réactivé' : 'retiré du catalogue'}`, ip: clientIp(req) });
  });
  emitChange('catalog', 'activity');
  res.json({ ok: true });
});

void roundQty;
void unitCost;


// ═══════════════ Import du classeur Excel de la salle ═══════════════
// Le fichier est envoyé tel quel (corps binaire). « preview » n'écrit RIEN ; « apply » crée ce qui manque, en une seule transaction.
const rawFile = express.raw({ type: () => true, limit: '40mb' });

async function planOf(req: express.Request) {
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || !buf.length) throw badRequest('Aucun fichier reçu.');
  try {
    return await parseWorkbook(buf);
  } catch (e) {
    throw badRequest((e as Error).message);
  }
}

catalogRouter.post('/import/preview', requirePerm('products.manage'), rawFile, async (req, res) => {
  const plan = await planOf(req);
  const have = existingNames();
  const count = (names: string[]) => names.filter((n) => have.has(norm(n))).length;
  res.json({
    plan,
    existing: { ingredients: count(plan.ingredients.map((i) => i.name)), drinks: count(plan.drinks.map((d) => d.name)), dishes: count(plan.dishes.map((d) => d.name)) },
  });
});

catalogRouter.post('/import/apply', requirePerm('products.manage'), rawFile, async (req, res) => {
  const plan = await planOf(req);
  const result = tx(() => {
    const r = applyPlan(plan);
    logActivity({
      user: req.user!, action: 'catalog.import', entityType: 'catalog', entityId: null,
      summary: `Import Excel : ${r.dishes} plat(s), ${r.drinks} boisson(s), ${r.ingredients} ingrédient(s), ${r.recipeLines} ligne(s) de recette${r.alreadyThere.length ? ` (${r.alreadyThere.length} déjà présent(s), laissé(s) tel(s) quel(s))` : ''}`,
      detail: { ...r, alreadyThere: r.alreadyThere.slice(0, 50) }, ip: clientIp(req),
    });
    return r;
  });
  emitChange('catalog', 'stock', 'activity');
  res.status(201).json({ result, issues: plan.issues });
});
