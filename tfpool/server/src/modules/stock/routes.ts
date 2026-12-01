import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zDate, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { hasPerm, requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { formatAr } from '@shared/money';
import { addDays, businessDayStart } from '@shared/time';
import ExcelJS from 'exceljs';
import { dayCutoffHour } from '../settings/service';
import { applyStock, getProduct, roundQty, type MovementType } from './service';

export const stockRouter = Router(); // /api/stock

// ═══════════════ Fournisseurs ═══════════════
const supDto = (s: Record<string, any>) => ({ id: s.id, name: s.name, phone: s.phone, email: s.email, address: s.address, notes: s.notes, isActive: !!s.is_active, productCount: s.product_count ?? 0 });

stockRouter.get('/suppliers', requirePerm('stock.view', 'stock.manage', 'products.manage'), (_req, res) => {
  const rows = getDb().prepare('SELECT s.*, (SELECT COUNT(*) FROM products p WHERE p.supplier_id = s.id AND p.is_active = 1) AS product_count FROM suppliers s ORDER BY s.is_active DESC, s.name COLLATE NOCASE').all() as Record<string, any>[];
  res.json({ suppliers: rows.map(supDto) });
});

const supSchema = z.object({ name: zReq(80), phone: zOpt(40), email: zOpt(120), address: zOpt(200), notes: zOpt(300) });

stockRouter.post('/suppliers', requirePerm('stock.manage'), (req, res) => {
  const b = body(req, supSchema);
  const id = tx(() => {
    const db = getDb();
    if (db.prepare('SELECT 1 FROM suppliers WHERE name = ? COLLATE NOCASE AND is_active = 1').get(b.name)) throw conflict('Ce fournisseur existe déjà.');
    const r = db.prepare('INSERT INTO suppliers (name, phone, email, address, notes, created_at) VALUES (?,?,?,?,?,?)').run(b.name, b.phone || null, b.email || null, b.address || null, b.notes || null, Date.now());
    logActivity({ user: req.user!, action: 'stock.supplier_create', entityType: 'supplier', entityId: Number(r.lastInsertRowid), summary: `Fournisseur « ${b.name} » ajouté`, ip: clientIp(req) });
    return Number(r.lastInsertRowid);
  });
  emitChange('stock', 'activity');
  res.status(201).json({ id });
});

stockRouter.patch('/suppliers/:id', requirePerm('stock.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, supSchema.partial().extend({ isActive: z.boolean().optional() }));
  tx(() => {
    const db = getDb();
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!s) throw notFound('Fournisseur introuvable.');
    db.prepare('UPDATE suppliers SET name=?, phone=?, email=?, address=?, notes=?, is_active=? WHERE id=?').run(
      b.name ?? s.name, b.phone !== undefined ? b.phone || null : s.phone, b.email !== undefined ? b.email || null : s.email, b.address !== undefined ? b.address || null : s.address,
      b.notes !== undefined ? b.notes || null : s.notes, b.isActive === undefined ? s.is_active : b.isActive ? 1 : 0, id,
    );
    logActivity({ user: req.user!, action: 'stock.supplier_update', entityType: 'supplier', entityId: id, summary: `Fournisseur « ${b.name ?? s.name} » modifié`, ip: clientIp(req) });
  });
  emitChange('stock', 'activity');
  res.json({ ok: true });
});

// ═══════════════ Mouvements ═══════════════
const moveSchema = z.object({
  productId: z.number().int().positive(),
  type: z.enum(['purchase', 'adjustment', 'loss', 'damage', 'expired', 'return']),
  /** Quantité (toujours positive) pour entrée / sortie ; pour « adjustment » : quantité réellement comptée (inventaire). */
  qty: z.number().min(0).max(1_000_000),
  unitCost: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  supplierId: z.number().int().positive().nullable().optional(),
  note: zOpt(300),
});

const TYPE_LABEL: Record<string, string> = { initial: 'Stock de départ', purchase: 'Entrée (achat)', sale: 'Vente', sale_cancel: 'Annulation de vente', adjustment: 'Inventaire / ajustement', loss: 'Perte', damage: 'Produit endommagé', expired: 'Produit périmé', return: 'Retour fournisseur' };

stockRouter.post('/movements', requirePerm('stock.manage'), (req, res) => {
  const b = body(req, moveSchema);
  const out = tx(() => {
    const p = getProduct(b.productId);
    if (!p.track_stock) throw badRequest(`« ${p.name} » n'est pas suivi en stock : activez le suivi dans la fiche produit.`);
    let delta: number;
    if (b.type === 'purchase') {
      if (b.qty <= 0) throw badRequest('Indiquez une quantité supérieure à 0.');
      if (b.unitCost == null) throw badRequest("Indiquez le prix d'achat unitaire.");
      delta = b.qty;
    } else if (b.type === 'adjustment') {
      delta = roundQty(b.qty - p.stock_qty);
      if (delta === 0) throw badRequest('Le stock compté est identique au stock théorique.');
      if (!b.note || b.note.trim().length < 3) throw badRequest('Un motif est obligatoire pour un ajustement d’inventaire.');
    } else {
      if (b.qty <= 0) throw badRequest('Indiquez une quantité supérieure à 0.');
      delta = -b.qty; // perte, produit endommagé, périmé, retour fournisseur
    }
    if (b.supplierId && !getDb().prepare('SELECT 1 FROM suppliers WHERE id = ?').get(b.supplierId)) throw badRequest('Fournisseur inconnu.');
    const balance = applyStock({ productId: p.id, delta, type: b.type as MovementType, unitCost: b.type === 'purchase' ? b.unitCost : p.purchase_price, supplierId: b.supplierId ?? (b.type === 'purchase' ? p.supplier_id : null), note: b.note ?? null, userId: req.user!.id });
    // « Dernier prix d'achat » : l'entrée met à jour le prix d'achat de référence (valorisation et marge).
    if (b.type === 'purchase' && b.unitCost != null && b.unitCost !== p.purchase_price) getDb().prepare('UPDATE products SET purchase_price = ?, updated_at = ? WHERE id = ?').run(b.unitCost, Date.now(), p.id);
    logActivity({
      user: req.user!, action: `stock.${b.type}`, entityType: 'product', entityId: p.id,
      summary: `${TYPE_LABEL[b.type]} — ${p.name} : ${delta > 0 ? '+' : ''}${roundQty(delta)} ${p.unit} (stock ${balance})${b.type === 'purchase' ? ` à ${formatAr(b.unitCost!)}` : ''}${b.note ? ` — ${b.note}` : ''}`,
      detail: { delta, balance, unitCost: b.unitCost ?? null }, ip: clientIp(req),
    });
    return { balance, delta };
  });
  emitChange('stock', 'catalog', 'activity', 'finance');
  res.status(201).json(out);
});

const movQuery = z.object({
  productId: z.coerce.number().int().optional(),
  type: z.string().trim().max(20).optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(40),
  offset: z.coerce.number().int().min(0).default(0),
});

stockRouter.get('/movements', requirePerm('stock.view', 'stock.manage'), (req, res) => {
  const q = query(req, movQuery);
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.productId) { where.push('m.product_id = ?'); args.push(q.productId); }
  if (q.type) { where.push('m.type = ?'); args.push(q.type); }
  if (q.from) { where.push('m.business_date >= ?'); args.push(q.from); }
  if (q.to) { where.push('m.business_date <= ?'); args.push(q.to); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM stock_movements m ${w}`).get(...args) as { n: number }).n;
  const rows = db
    .prepare(`SELECT m.*, p.name AS product_name, p.unit, u.display_name AS user_name, s.name AS supplier_name FROM stock_movements m JOIN products p ON p.id = m.product_id LEFT JOIN users u ON u.id = m.created_by LEFT JOIN suppliers s ON s.id = m.supplier_id ${w} ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`)
    .all(...args, q.limit, q.offset) as Record<string, any>[];
  const cost = hasPerm(req, 'stock.manage') || hasPerm(req, 'finance.view');
  res.json({
    total,
    items: rows.map((r) => ({
      id: r.id, productId: r.product_id, productName: r.product_name, unit: r.unit, type: r.type, typeLabel: TYPE_LABEL[r.type] ?? r.type, qty: r.qty, balanceAfter: r.balance_after,
      unitCost: cost ? r.unit_cost : null, supplierName: r.supplier_name, note: r.note, refType: r.ref_type, refId: r.ref_id, at: r.created_at, user: r.user_name,
    })),
  });
});

/** Synthèse : alertes de stock faible, valorisation (prix d'achat) et pertes de la période. */
stockRouter.get('/overview', requirePerm('stock.view', 'stock.manage'), (req, res) => {
  const db = getDb();
  const low = db.prepare("SELECT id, name, unit, stock_qty, low_stock_threshold FROM products WHERE is_active = 1 AND track_stock = 1 AND low_stock_threshold > 0 AND stock_qty <= low_stock_threshold ORDER BY (stock_qty / low_stock_threshold), name").all() as Record<string, any>[];
  const out = db.prepare("SELECT id, name, unit FROM products WHERE is_active = 1 AND track_stock = 1 AND stock_qty <= 0 ORDER BY name").all() as Record<string, any>[];
  const cost = hasPerm(req, 'stock.manage') || hasPerm(req, 'finance.view');
  const body: Record<string, unknown> = {
    lowStock: low.map((p) => ({ id: p.id, name: p.name, unit: p.unit, stockQty: p.stock_qty, threshold: p.low_stock_threshold })),
    outOfStock: out.map((p) => ({ id: p.id, name: p.name, unit: p.unit })),
    trackedCount: (db.prepare('SELECT COUNT(*) AS n FROM products WHERE is_active = 1 AND track_stock = 1').get() as { n: number }).n,
  };
  if (cost) {
    body.valuation = Math.round((db.prepare('SELECT COALESCE(SUM(stock_qty * purchase_price),0) AS v FROM products WHERE is_active = 1 AND track_stock = 1 AND stock_qty > 0').get() as { v: number }).v);
    const month = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 8) + '01';
    const losses = db.prepare("SELECT type, COALESCE(SUM(-qty * COALESCE(unit_cost,0)),0) AS v, COUNT(*) AS n FROM stock_movements WHERE type IN ('loss','damage','expired') AND business_date >= ? GROUP BY type").all(month) as { type: string; v: number; n: number }[];
    body.lossesThisMonth = losses.map((l) => ({ type: l.type, label: TYPE_LABEL[l.type], value: Math.round(l.v), count: l.n }));
  }
  res.json(body);
});

/** Contrôle d'intégrité : le solde de chaque produit doit égaler la somme de ses mouvements. */
stockRouter.get('/verify', requirePerm('stock.manage'), (_req, res) => {
  const rows = getDb()
    .prepare(`SELECT p.id, p.name, p.stock_qty, COALESCE((SELECT SUM(qty) FROM stock_movements m WHERE m.product_id = p.id),0) AS s FROM products p WHERE p.track_stock = 1`)
    .all() as { id: number; name: string; stock_qty: number; s: number }[];
  const bad = rows.filter((r) => Math.abs(r.stock_qty - r.s) > 0.00005);
  res.json({ ok: bad.length === 0, checked: rows.length, mismatches: bad.map((b) => ({ id: b.id, name: b.name, stored: b.stock_qty, fromMovements: roundQty(b.s) })) });
});


// ═══════════════ Achat en une saisie (plusieurs ingrédients / produits) ═══════════════
const purchaseSchema = z.object({
  supplierId: z.number().int().positive().nullable().optional(),
  note: zOpt(300),
  lines: z.array(z.object({
    productId: z.number().int().positive(),
    qty: z.number().positive().max(1_000_000),
    unitCost: z.number().int().min(0).max(1_000_000_000),
  })).min(1, 'Ajoutez au moins une ligne.').max(100),
});

/** Un achat complet (comme la feuille « Achats » de l'Excel) : toutes les lignes sont enregistrées ensemble, ou aucune. */
stockRouter.post('/purchases', requirePerm('stock.manage'), (req, res) => {
  const b = body(req, purchaseSchema);
  const out = tx(() => {
    const db = getDb();
    if (b.supplierId && !db.prepare('SELECT 1 FROM suppliers WHERE id = ?').get(b.supplierId)) throw badRequest('Fournisseur inconnu.');
    let total = 0;
    for (const l of b.lines) {
      const p = getProduct(l.productId);
      if (!p.track_stock) throw badRequest(`« ${p.name} » n'est pas suivi en stock.`);
      applyStock({ productId: p.id, delta: l.qty, type: 'purchase', unitCost: l.unitCost, supplierId: b.supplierId ?? p.supplier_id, note: b.note ?? null, userId: req.user!.id });
      // « Dernier prix d'achat » : alimente le coût des recettes.
      if (l.unitCost !== p.purchase_price) db.prepare('UPDATE products SET purchase_price = ?, updated_at = ? WHERE id = ?').run(l.unitCost, Date.now(), p.id);
      total += Math.round(l.qty * l.unitCost);
    }
    const sup = b.supplierId ? (db.prepare('SELECT name FROM suppliers WHERE id = ?').get(b.supplierId) as { name: string }).name : null;
    logActivity({ user: req.user!, action: 'stock.purchase_batch', entityType: 'stock', entityId: null, summary: `Achat enregistré : ${b.lines.length} ligne(s), ${formatAr(total)}${sup ? ` chez ${sup}` : ''}`, detail: { lines: b.lines.length, total }, ip: clientIp(req) });
    return { lines: b.lines.length, total };
  });
  emitChange('stock', 'catalog', 'activity', 'finance');
  res.status(201).json(out);
});

// ═══════════════ Inventaire (on compte, le logiciel corrige) ═══════════════
const inventorySchema = z.object({
  note: zOpt(200),
  counts: z.array(z.object({ productId: z.number().int().positive(), counted: z.number().min(0).max(1_000_000) })).min(1, 'Aucune quantité saisie.').max(500),
});

stockRouter.post('/inventory', requirePerm('stock.manage'), (req, res) => {
  const b = body(req, inventorySchema);
  const out = tx(() => {
    let adjusted = 0;
    let unchanged = 0;
    const label = (b.note && b.note.trim()) || 'Inventaire';
    for (const c of b.counts) {
      const p = getProduct(c.productId);
      if (!p.track_stock) throw badRequest(`« ${p.name} » n'est pas suivi en stock.`);
      const delta = roundQty(c.counted - p.stock_qty);
      if (delta === 0) { unchanged++; continue; }
      applyStock({ productId: p.id, delta, type: 'adjustment', unitCost: p.purchase_price, note: label, userId: req.user!.id });
      adjusted++;
    }
    logActivity({ user: req.user!, action: 'stock.inventory', entityType: 'stock', entityId: null, summary: `Inventaire : ${adjusted} produit(s) corrigé(s), ${unchanged} inchangé(s) — ${label}`, detail: { adjusted, unchanged }, ip: clientIp(req) });
    return { adjusted, unchanged };
  });
  emitChange('stock', 'catalog', 'activity');
  res.status(201).json(out);
});

// ═══════════════ Bilan : ce qui entre, ce qui sort ═══════════════
const reportQuery = z.object({ from: zDate, to: zDate });

function buildReport(from: string, to: string, withCost: boolean) {
  const db = getDb();
  const cut = dayCutoffHour();
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.unit, p.kind, p.stock_qty,
         COALESCE((SELECT SUM(qty) FROM stock_movements m0 WHERE m0.product_id = p.id AND m0.business_date < @from), 0) AS opening,
         COALESCE(SUM(CASE WHEN m.type IN ('initial','purchase') THEN m.qty END), 0) AS entries,
         COALESCE(SUM(CASE WHEN m.type IN ('sale','sale_cancel') THEN m.qty END), 0) AS sales_net,
         COALESCE(SUM(CASE WHEN m.type IN ('loss','damage','expired') THEN m.qty END), 0) AS losses,
         COALESCE(SUM(CASE WHEN m.type = 'return' THEN m.qty END), 0) AS returns,
         COALESCE(SUM(CASE WHEN m.type = 'adjustment' THEN m.qty END), 0) AS adjustments,
         COALESCE(SUM(CASE WHEN m.type = 'purchase' THEN m.qty * COALESCE(m.unit_cost, 0) END), 0) AS purchase_value,
         COALESCE(SUM(CASE WHEN m.type IN ('sale','sale_cancel') THEN -m.qty * COALESCE(m.unit_cost, 0) END), 0) AS consumed_value
       FROM products p LEFT JOIN stock_movements m ON m.product_id = p.id AND m.business_date BETWEEN @from AND @to
       WHERE p.track_stock = 1 GROUP BY p.id ORDER BY p.kind DESC, p.name COLLATE NOCASE`,
    )
    .all({ from, to }) as Record<string, any>[];
  const items = rows
    .map((r) => {
      const closing = roundQty(r.opening + r.entries + r.sales_net + r.losses + r.returns + r.adjustments);
      return {
        id: r.id as number, name: r.name as string, unit: r.unit as string, kind: r.kind as 'item' | 'ingredient',
        opening: roundQty(r.opening), entries: roundQty(r.entries), consumed: roundQty(-r.sales_net), losses: roundQty(-r.losses), returns: roundQty(-r.returns), adjustments: roundQty(r.adjustments),
        closing, stockNow: r.stock_qty as number,
        purchaseValue: withCost ? Math.round(r.purchase_value) : null, consumedValue: withCost ? Math.round(r.consumed_value) : null,
      };
    })
    .filter((r) => r.opening !== 0 || r.entries !== 0 || r.consumed !== 0 || r.losses !== 0 || r.returns !== 0 || r.adjustments !== 0 || r.stockNow !== 0);
  const start = businessDayStart(from, cut);
  const end = businessDayStart(addDays(to, 1), cut);
  const dishes = db
    .prepare(
      `SELECT oi.product_id AS id, oi.name, SUM(oi.qty) AS qty, SUM(oi.line_total) AS revenue, SUM(oi.unit_cost * oi.qty) AS cost
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE oi.voided = 0 AND o.status <> 'cancelled' AND o.created_at >= ? AND o.created_at < ? GROUP BY oi.product_id, oi.name ORDER BY revenue DESC`,
    )
    .all(start, end) as { id: number; name: string; qty: number; revenue: number; cost: number }[];
  return {
    from, to, items,
    dishes: dishes.map((d) => ({ id: d.id, name: d.name, qty: d.qty, revenue: d.revenue, cost: withCost ? Math.round(d.cost) : null, margin: withCost ? Math.round(d.revenue - d.cost) : null })),
    totals: withCost ? { purchases: items.reduce((a, r) => a + (r.purchaseValue ?? 0), 0), consumed: items.reduce((a, r) => a + (r.consumedValue ?? 0), 0) } : null,
  };
}

stockRouter.get('/report', requirePerm('stock.view', 'stock.manage'), (req, res) => {
  const q = query(req, reportQuery);
  if (q.from > q.to) throw badRequest('La date de début est après la date de fin.');
  res.json(buildReport(q.from, q.to, hasPerm(req, 'stock.manage') || hasPerm(req, 'finance.view')));
});

stockRouter.get('/report/export', requirePerm('stock.manage', 'reports.export'), async (req, res) => {
  const q = query(req, reportQuery);
  if (q.from > q.to) throw badRequest('La date de début est après la date de fin.');
  const r = buildReport(q.from, q.to, true);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TF POOL';
  wb.created = new Date();
  const head = (ws: ExcelJS.Worksheet) => { ws.getRow(1).font = { bold: true }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFBE64F' } }; ws.views = [{ state: 'frozen', ySplit: 1 }]; };
  const w1 = wb.addWorksheet('Stock');
  w1.columns = [{ header: 'Produit', width: 30 }, { header: 'Type', width: 12 }, { header: 'Unité', width: 10 }, { header: 'Stock début', width: 14 }, { header: 'Entrées (achats)', width: 16 }, { header: 'Consommé (ventes)', width: 18 }, { header: 'Pertes', width: 10 }, { header: 'Retours fournisseur', width: 18 }, { header: 'Ajustements', width: 13 }, { header: 'Stock fin', width: 12 }, { header: 'Valeur achats (Ar)', width: 18 }, { header: 'Valeur consommée (Ar)', width: 22 }];
  head(w1);
  for (const i of r.items) w1.addRow([i.name, i.kind === 'ingredient' ? 'Ingrédient' : 'Produit', i.unit, i.opening, i.entries, i.consumed, i.losses, i.returns, i.adjustments, i.closing, i.purchaseValue, i.consumedValue]);
  const w2 = wb.addWorksheet('Plats vendus');
  w2.columns = [{ header: 'Plat / produit', width: 32 }, { header: 'Quantité vendue', width: 16 }, { header: 'Chiffre d\'affaires (Ar)', width: 22 }, { header: 'Coût des ingrédients (Ar)', width: 24 }, { header: 'Marge (Ar)', width: 14 }];
  head(w2);
  for (const d of r.dishes) w2.addRow([d.name, d.qty, d.revenue, d.cost, d.margin]);
  logActivity({ user: req.user!, action: 'report.export', entityType: 'report', entityId: `stock-${q.from}_${q.to}`, summary: `Bilan des stocks exporté (${q.from} → ${q.to})`, ip: clientIp(req) });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="tfpool-stock-${q.from}_${q.to}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});
