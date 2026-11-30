import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { conflict, forbidden, notFound } from '../../lib/errors';
import { body, intParam, query, z, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { hasPerm, requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';

export const customersRouter = Router();

/** Numéro de téléphone : on garde chiffres et « + » initial pour détecter les doublons malgré les espaces. */
export const normPhone = (p?: string | null) => {
  const s = (p ?? '').replace(/[^\d+]/g, '');
  return s.length ? s : null;
};

export interface CustomerRow {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  loyalty_points: number;
  is_active: number;
  created_at: number;
}
export const customerDto = (c: CustomerRow) => ({ id: c.id, name: c.name, phone: c.phone, email: c.email, notes: c.notes, loyaltyPoints: c.loyalty_points, isActive: !!c.is_active, createdAt: c.created_at });

const searchQuery = z.object({
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(30),
  offset: z.coerce.number().int().min(0).default(0),
  includeInactive: z.coerce.boolean().optional(),
  stats: z.coerce.boolean().optional(),
});

customersRouter.get('/', requirePerm('customers.view', 'sessions.operate', 'orders.manage', 'reservations.manage'), (req, res) => {
  const q = query(req, searchQuery);
  const where = [q.includeInactive ? '1=1' : 'is_active = 1'];
  const args: unknown[] = [];
  if (q.q) {
    where.push('(name LIKE ? OR phone LIKE ?)');
    args.push(`%${q.q}%`, `%${q.q.replace(/[^\d+]/g, '') || q.q}%`);
  }
  const w = `WHERE ${where.join(' AND ')}`;
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM customers ${w}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT * FROM customers ${w} ORDER BY name COLLATE NOCASE LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as CustomerRow[];
  if (!q.stats) return void res.json({ total, items: rows.map(customerDto) });
  const st = customerStats(rows.map((r) => r.id));
  const money = canSeeMoney(req);
  res.json({ total, items: rows.map((r) => ({ ...customerDto(r), visits: st.get(r.id)?.visits ?? 0, lastVisit: st.get(r.id)?.last ?? null, spent: money ? (st.get(r.id)?.spent ?? 0) : null })) });
});

const customerSchema = z.object({
  name: zReq(80),
  phone: zOpt(30),
  email: zOpt(120),
  notes: zOpt(1000),
});

function assertPhoneFree(phone: string | null, exceptId = 0) {
  if (!phone) return;
  const dup = getDb().prepare("SELECT id, name FROM customers WHERE phone = ? AND id <> ? AND phone <> ''").get(phone, exceptId) as { id: number; name: string } | undefined;
  if (dup) throw conflict(`Ce numéro est déjà enregistré pour ${dup.name}.`, { customerId: dup.id });
}

customersRouter.post('/', requirePerm('customers.manage', 'sessions.operate', 'reservations.manage'), (req, res) => {
  const b = body(req, customerSchema);
  const phone = normPhone(b.phone);
  const id = tx(() => {
    assertPhoneFree(phone);
    const now = Date.now();
    const r = getDb().prepare('INSERT INTO customers (name, phone, email, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(b.name, phone, b.email || null, b.notes || null, req.user!.id, now, now);
    const cid = Number(r.lastInsertRowid);
    logActivity({ user: req.user!, action: 'customer.create', entityType: 'customer', entityId: cid, summary: `Client « ${b.name} » créé`, ip: clientIp(req) });
    return cid;
  });
  emitChange('customers', 'activity');
  res.status(201).json({ id, customer: customerDto(getDb().prepare('SELECT * FROM customers WHERE id = ?').get(id) as CustomerRow) });
});

customersRouter.patch('/:id', requirePerm('customers.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, customerSchema.partial().extend({ isActive: z.boolean().optional() }));
  tx(() => {
    const db = getDb();
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as CustomerRow | undefined;
    if (!c) throw notFound('Client introuvable.');
    const phone = b.phone !== undefined ? normPhone(b.phone) : c.phone;
    assertPhoneFree(phone, id);
    db.prepare('UPDATE customers SET name = ?, phone = ?, email = ?, notes = ?, is_active = ?, updated_at = ? WHERE id = ?').run(
      b.name ?? c.name, phone, b.email !== undefined ? b.email || null : c.email, b.notes !== undefined ? b.notes || null : c.notes, b.isActive === undefined ? c.is_active : b.isActive ? 1 : 0, Date.now(), id,
    );
    logActivity({ user: req.user!, action: 'customer.update', entityType: 'customer', entityId: id, summary: `Client « ${b.name ?? c.name} » modifié`, ip: clientIp(req) });
  });
  emitChange('customers', 'activity');
  res.json({ ok: true });
});

const canSeeMoney = (req: Parameters<typeof hasPerm>[0]) => hasPerm(req, 'cash.view') || hasPerm(req, 'finance.view');

/** Visites (jours distincts avec une session ou une commande), dernière visite et dépenses payées, en une seule passe SQL. */
function customerStats(ids: number[]) {
  const out = new Map<number, { visits: number; last: number | null; spent: number }>();
  if (!ids.length) return out;
  const ph = ids.map(() => '?').join(',');
  const db = getDb();
  const v = db
    .prepare(
      `SELECT cid, COUNT(DISTINCT d) AS visits, MAX(ts) AS last FROM (
         SELECT customer_id AS cid, date(started_at/1000+10800,'unixepoch') AS d, started_at AS ts FROM sessions WHERE customer_id IN (${ph}) AND status = 'ended'
         UNION ALL SELECT customer_id, date(created_at/1000+10800,'unixepoch'), created_at FROM orders WHERE customer_id IN (${ph}) AND status <> 'cancelled'
         UNION ALL SELECT sp.customer_id, date(s.started_at/1000+10800,'unixepoch'), s.started_at FROM session_players sp JOIN sessions s ON s.id = sp.session_id WHERE sp.customer_id IN (${ph}) AND s.status = 'ended'
       ) GROUP BY cid`,
    )
    .all(...ids, ...ids, ...ids) as { cid: number; visits: number; last: number }[];
  const sp = db.prepare(`SELECT customer_id AS cid, COALESCE(SUM(paid_amount),0) AS spent FROM invoices WHERE customer_id IN (${ph}) AND status <> 'void' GROUP BY customer_id`).all(...ids) as { cid: number; spent: number }[];
  for (const id of ids) out.set(id, { visits: 0, last: null, spent: 0 });
  for (const r of v) out.get(r.cid)!.visits = r.visits, (out.get(r.cid)!.last = r.last);
  for (const r of sp) out.get(r.cid)!.spent = r.spent;
  return out;
}

const topQuery = z.object({ by: z.enum(['spent', 'visits']).default('spent'), limit: z.coerce.number().int().min(1).max(50).default(10) });

/** Meilleurs clients. Le classement par dépenses est réservé aux rôles financiers. */
customersRouter.get('/top', requirePerm('customers.view'), (req, res) => {
  const q = query(req, topQuery);
  if (q.by === 'spent' && !canSeeMoney(req)) throw forbidden();
  const rows = getDb().prepare('SELECT * FROM customers WHERE is_active = 1').all() as CustomerRow[];
  const st = customerStats(rows.map((r) => r.id));
  const money = canSeeMoney(req);
  const list = rows.map((r) => ({ ...customerDto(r), visits: st.get(r.id)?.visits ?? 0, lastVisit: st.get(r.id)?.last ?? null, spent: money ? (st.get(r.id)?.spent ?? 0) : null }))
    .filter((c) => (q.by === 'spent' ? (c.spent ?? 0) > 0 : c.visits > 0))
    .sort((a, b) => (q.by === 'spent' ? (b.spent ?? 0) - (a.spent ?? 0) : b.visits - a.visits) || a.name.localeCompare(b.name))
    .slice(0, q.limit);
  res.json({ by: q.by, items: list });
});

customersRouter.get('/:id', requirePerm('customers.view'), (req, res) => {
  const id = intParam(req);
  const db = getDb();
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as CustomerRow | undefined;
  if (!c) throw notFound('Client introuvable.');
  const st = customerStats([id]).get(id)!;
  const money = canSeeMoney(req);
  const sessions = db
    .prepare(`SELECT s.id, s.started_at, s.ended_at, s.status, s.final_amount, s.paused_total_ms, t.name AS table_name FROM sessions s JOIN billiard_tables t ON t.id = s.table_id
              WHERE s.customer_id = ? OR EXISTS (SELECT 1 FROM session_players sp WHERE sp.session_id = s.id AND sp.customer_id = ?) ORDER BY s.started_at DESC LIMIT 25`)
    .all(id, id) as Record<string, any>[];
  const orders = db
    .prepare(`SELECT o.id, o.number, o.status, o.total, o.created_at, lt.name AS lounge_name, bt.name AS table_name FROM orders o LEFT JOIN lounge_tables lt ON lt.id = o.lounge_table_id LEFT JOIN billiard_tables bt ON bt.id = o.table_id WHERE o.customer_id = ? ORDER BY o.created_at DESC LIMIT 25`)
    .all(id) as Record<string, any>[];
  const ledger = db.prepare('SELECT l.*, u.display_name AS user_name FROM loyalty_ledger l LEFT JOIN users u ON u.id = l.created_by WHERE l.customer_id = ? ORDER BY l.created_at DESC, l.id DESC LIMIT 50').all(id) as Record<string, any>[];
  const sessionCount = (db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE (customer_id = ? OR EXISTS (SELECT 1 FROM session_players sp WHERE sp.session_id = sessions.id AND sp.customer_id = ?)) AND status = 'ended'").get(id, id) as { n: number }).n;
  const orderCount = (db.prepare("SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND status <> 'cancelled'").get(id) as { n: number }).n;
  const body: Record<string, unknown> = {
    customer: customerDto(c),
    stats: { visits: st.visits, lastVisit: st.last, sessions: sessionCount, orders: orderCount, spent: money ? st.spent : null },
    sessions: sessions.map((s) => ({ id: s.id, tableName: s.table_name, startedAt: s.started_at, endedAt: s.ended_at, status: s.status, amount: money ? s.final_amount : null, durationMs: s.ended_at ? Math.max(0, s.ended_at - s.started_at - s.paused_total_ms) : null })),
    orders: orders.map((o) => ({ id: o.id, number: o.number, status: o.status, total: money ? o.total : null, at: o.created_at, place: o.lounge_name ?? (o.table_name ? `Billard · ${o.table_name}` : 'Comptoir') })),
    ledger: ledger.map((l) => ({ id: l.id, points: l.points, kind: l.kind, balanceAfter: l.balance_after, note: l.note, at: l.created_at, user: l.user_name })),
  };
  if (money) {
    body.invoices = (db.prepare("SELECT id, number, status, total, paid_amount, issued_at FROM invoices WHERE customer_id = ? AND status <> 'void' ORDER BY issued_at DESC LIMIT 25").all(id) as Record<string, any>[])
      .map((i) => ({ id: i.id, number: i.number, status: i.status, total: i.total, paid: i.paid_amount, at: i.issued_at }));
  }
  res.json(body);
});
