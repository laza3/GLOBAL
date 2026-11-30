import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { conflict, notFound } from '../../lib/errors';
import { body, intParam, z, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { currentTab, loungeStatuses } from './service';
import { invoiceDto } from '../cash/routes';
import { orderDtos, type OrderRow } from '../orders/service';

export const loungeRouter = Router(); // /api/lounge-tables

/** Plan du salon : statut de chaque table client + addition ouverte. */
loungeRouter.get('/', requirePerm('orders.view', 'tables.view'), (_req, res) => {
  res.json({ now: Date.now(), tables: loungeStatuses(false) });
});

loungeRouter.get('/config', requirePerm('tables.manage', 'settings.view'), (_req, res) => {
  const rows = getDb()
    .prepare('SELECT t.*, (SELECT COUNT(*) FROM orders o WHERE o.lounge_table_id = t.id) AS orders_count FROM lounge_tables t ORDER BY t.is_active DESC, t.position, t.id')
    .all() as Record<string, any>[];
  res.json({ tables: rows.map((r) => ({ id: r.id, name: r.name, seats: r.seats, position: r.position, isActive: !!r.is_active, notes: r.notes, ordersCount: r.orders_count })) });
});

const schema = z.object({ name: zReq(40), seats: z.number().int().min(1).max(40).default(4), notes: zOpt(200) });
const nameTaken = (name: string, exceptId = 0) => !!getDb().prepare('SELECT 1 FROM lounge_tables WHERE name = ? COLLATE NOCASE AND is_active = 1 AND id <> ?').get(name, exceptId);

loungeRouter.post('/', requirePerm('tables.manage'), (req, res) => {
  const b = body(req, schema);
  const id = tx(() => {
    if (nameTaken(b.name)) throw conflict('Une table client porte déjà ce nom.');
    const db = getDb();
    const pos = ((db.prepare('SELECT COALESCE(MAX(position),0) AS m FROM lounge_tables').get() as { m: number }).m ?? 0) + 1;
    const r = db.prepare('INSERT INTO lounge_tables (name, seats, position, notes, created_at) VALUES (?,?,?,?,?)').run(b.name, b.seats, pos, b.notes ?? null, Date.now());
    const tid = Number(r.lastInsertRowid);
    logActivity({ user: req.user!, action: 'lounge.create', entityType: 'lounge_table', entityId: tid, summary: `Table client « ${b.name} » ajoutée`, ip: clientIp(req) });
    return tid;
  });
  emitChange('lounge', 'dashboard', 'activity');
  res.status(201).json({ id });
});

loungeRouter.patch('/:id', requirePerm('tables.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, schema.partial().extend({ position: z.number().int().min(0).max(999).optional() }));
  tx(() => {
    const db = getDb();
    const t = db.prepare('SELECT name FROM lounge_tables WHERE id = ?').get(id) as { name: string } | undefined;
    if (!t) throw notFound('Table client introuvable.');
    if (b.name && nameTaken(b.name, id)) throw conflict('Une table client porte déjà ce nom.');
    db.prepare('UPDATE lounge_tables SET name = COALESCE(?, name), seats = COALESCE(?, seats), position = COALESCE(?, position), notes = COALESCE(?, notes) WHERE id = ?').run(b.name ?? null, b.seats ?? null, b.position ?? null, b.notes ?? null, id);
    logActivity({ user: req.user!, action: 'lounge.update', entityType: 'lounge_table', entityId: id, summary: `Table client « ${t.name} » modifiée${b.name && b.name !== t.name ? ` → « ${b.name} »` : ''}`, ip: clientIp(req) });
  });
  emitChange('lounge', 'dashboard', 'activity');
  res.json({ ok: true });
});

/** Désactivation uniquement (l'historique des commandes reste lisible) ; refusée tant que la table a une addition ou des commandes en cours. */
loungeRouter.post('/:id/active', requirePerm('tables.manage'), (req, res) => {
  const id = intParam(req);
  const { active } = body(req, z.object({ active: z.boolean() }));
  tx(() => {
    const db = getDb();
    const t = db.prepare('SELECT name FROM lounge_tables WHERE id = ?').get(id) as { name: string } | undefined;
    if (!t) throw notFound('Table client introuvable.');
    if (!active) {
      if (currentTab(id)) throw conflict('Cette table a une addition ouverte : encaissez-la ou annulez-la avant de la retirer.');
      if (db.prepare("SELECT 1 FROM orders WHERE lounge_table_id = ? AND status IN ('pending','preparing','ready')").get(id)) throw conflict('Cette table a des commandes en cours.');
    } else if (nameTaken(t.name, id)) throw conflict('Une table client active porte déjà ce nom.');
    db.prepare('UPDATE lounge_tables SET is_active = ? WHERE id = ?').run(active ? 1 : 0, id);
    logActivity({ user: req.user!, action: active ? 'lounge.activate' : 'lounge.deactivate', entityType: 'lounge_table', entityId: id, summary: `Table client « ${t.name} » ${active ? 'réactivée' : 'retirée du salon'}`, ip: clientIp(req) });
  });
  emitChange('lounge', 'dashboard', 'activity');
  res.json({ ok: true });
});

/** Détail d'une table client : addition ouverte + commandes (actives et celles de l'addition en cours). */
loungeRouter.get('/:id', requirePerm('orders.view', 'tables.view'), (req, res) => {
  const id = intParam(req);
  const db = getDb();
  const t = db.prepare('SELECT id, name, seats FROM lounge_tables WHERE id = ?').get(id) as { id: number; name: string; seats: number } | undefined;
  if (!t) throw notFound('Table client introuvable.');
  const tab = currentTab(id);
  const rows = db
    .prepare("SELECT * FROM orders WHERE lounge_table_id = ? AND (status IN ('pending','preparing','ready') OR (invoice_id = ? AND status <> 'cancelled')) ORDER BY created_at, id")
    .all(id, tab?.id ?? 0) as OrderRow[];
  res.json({ table: t, tab: tab ? invoiceDto(tab) : null, orders: orderDtos(rows) });
});
