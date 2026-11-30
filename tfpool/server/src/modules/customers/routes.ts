import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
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
  res.json({ total, items: rows.map(customerDto) });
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
