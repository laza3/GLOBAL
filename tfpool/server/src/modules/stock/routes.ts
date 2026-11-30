import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zDate, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { hasPerm, requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { formatAr } from '@shared/money';
import { applyStock, getProduct, round3, type MovementType } from './service';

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
      delta = round3(b.qty - p.stock_qty);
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
      summary: `${TYPE_LABEL[b.type]} — ${p.name} : ${delta > 0 ? '+' : ''}${round3(delta)} ${p.unit} (stock ${balance})${b.type === 'purchase' ? ` à ${formatAr(b.unitCost!)}` : ''}${b.note ? ` — ${b.note}` : ''}`,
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
  const bad = rows.filter((r) => Math.abs(r.stock_qty - r.s) > 0.0005);
  res.json({ ok: bad.length === 0, checked: rows.length, mismatches: bad.map((b) => ({ id: b.id, name: b.name, stored: b.stock_qty, fromMovements: round3(b.s) })) });
});
