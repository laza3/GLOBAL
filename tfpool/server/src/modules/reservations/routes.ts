import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zDate, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { addDays, businessDayStart, formatLocalTime } from '@shared/time';
import { dayCutoffHour } from '../settings/service';
import { normPhone } from '../customers/routes';

export const reservationsRouter = Router(); // /api/reservations

/** Réservation « heure non définie » : pas d'heure de fin ; la table est bloquée pour les AUTRES réservations pendant cette durée indicative. */
export const OPEN_ENDED_HOLD_MIN = 120;

interface ResRow {
  id: number; table_id: number; customer_id: number | null; customer_name: string; phone: string | null; start_at: number; end_at: number; duration_min: number;
  players: number; comment: string | null; status: 'pending' | 'confirmed' | 'in_progress' | 'done' | 'cancelled'; session_id: number | null; cancel_reason: string | null; created_at: number; open_ended: number;
}

const dto = (r: ResRow, tableName?: string, createdBy?: string | null) => ({
  id: r.id, tableId: r.table_id, tableName, customerId: r.customer_id, customerName: r.customer_name, phone: r.phone, startAt: r.start_at, endAt: r.end_at, durationMin: r.duration_min,
  players: r.players, comment: r.comment, status: r.status, sessionId: r.session_id, cancelReason: r.cancel_reason, createdAt: r.created_at, createdBy: createdBy ?? null, openEnded: !!r.open_ended,
});

const BLOCKING = "('pending','confirmed','in_progress')";

/** Réservations incompatibles avec le créneau [start, end[ sur une table (chevauchement strict : début < fin_autre ET fin > début_autre). */
export function findConflicts(tableId: number, startAt: number, endAt: number, exceptId = 0): ResRow[] {
  return getDb()
    .prepare(`SELECT * FROM reservations WHERE table_id = ? AND id <> ? AND status IN ${BLOCKING} AND start_at < ? AND end_at > ? ORDER BY start_at`)
    .all(tableId, exceptId, endAt, startAt) as ResRow[];
}

const conflictMessage = (c: ResRow, tname: string) => c.open_ended
  ? `${tname} est déjà réservée à partir de ${formatLocalTime(c.start_at)}, heure non définie (${c.customer_name}).`
  : `${tname} est déjà réservée de ${formatLocalTime(c.start_at)} à ${formatLocalTime(c.end_at)} (${c.customer_name}).`;

const listQuery = z.object({
  from: zDate.optional(),
  to: zDate.optional(),
  status: z.enum(['pending', 'confirmed', 'in_progress', 'done', 'cancelled', 'open']).optional(),
  tableId: z.coerce.number().int().optional(),
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

reservationsRouter.get('/', requirePerm('reservations.view'), (req, res) => {
  const q = query(req, listQuery);
  const cut = dayCutoffHour();
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.from) { where.push('r.end_at > ?'); args.push(businessDayStart(q.from, cut)); }
  if (q.to) { where.push('r.start_at < ?'); args.push(businessDayStart(addDays(q.to, 1), cut)); }
  if (q.status === 'open') where.push(`r.status IN ${BLOCKING}`);
  else if (q.status) { where.push('r.status = ?'); args.push(q.status); }
  if (q.tableId) { where.push('r.table_id = ?'); args.push(q.tableId); }
  if (q.q) { where.push('(r.customer_name LIKE ? OR r.phone LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM reservations r ${w}`).get(...args) as { n: number }).n;
  const rows = db
    .prepare(`SELECT r.*, t.name AS table_name, u.display_name AS user_name FROM reservations r JOIN billiard_tables t ON t.id = r.table_id LEFT JOIN users u ON u.id = r.created_by ${w} ORDER BY r.start_at, r.id LIMIT ? OFFSET ?`)
    .all(...args, q.limit, q.offset) as (ResRow & { table_name: string; user_name: string | null })[];
  res.json({ total, now: Date.now(), items: rows.map((r) => dto(r, r.table_name, r.user_name)) });
});

/** Vérification en direct d'un créneau (utilisée par le formulaire) — la création revérifie de toute façon côté serveur. */
reservationsRouter.get('/availability', requirePerm('reservations.view'), (req, res) => {
  const q = query(req, z.object({ tableId: z.coerce.number().int(), startAt: z.coerce.number().int(), durationMin: z.coerce.number().int().min(5).max(720), exceptId: z.coerce.number().int().default(0) }));
  const end = q.startAt + q.durationMin * 60_000;
  const conflicts = findConflicts(q.tableId, q.startAt, end, q.exceptId);
  const busy = getDb().prepare("SELECT customer_name FROM sessions WHERE table_id = ? AND status IN ('active','paused')").get(q.tableId) as { customer_name: string | null } | undefined;
  res.json({ free: conflicts.length === 0, conflicts: conflicts.map((c) => dto(c)), sessionInProgress: !!busy && q.startAt < Date.now() + 3 * 3600_000 });
});

const resSchema = z.object({
  tableId: z.number().int().positive(),
  customerId: z.number().int().positive().nullable().optional(),
  customerName: zReq(80),
  phone: zOpt(30),
  startAt: z.number().int(),
  durationMin: z.number().int().min(15).max(720),
  /** Heure non définie : le client paie le temps réellement joué ; `durationMin` est alors ignorée. */
  openEnded: z.boolean().default(false),
  players: z.number().int().min(1).max(20).default(2),
  comment: zOpt(300),
  status: z.enum(['pending', 'confirmed']).default('confirmed'),
});

const durationOf = (b: { durationMin: number; openEnded: boolean }) => (b.openEnded ? OPEN_ENDED_HOLD_MIN : b.durationMin);

function validateSlot(b: { tableId: number; startAt: number; durationMin: number; openEnded: boolean }, exceptId = 0) {
  const db = getDb();
  const t = db.prepare('SELECT name, is_active, maintenance FROM billiard_tables WHERE id = ?').get(b.tableId) as { name: string; is_active: number; maintenance: number } | undefined;
  if (!t || !t.is_active) throw notFound('Table introuvable.');
  if (t.maintenance) throw conflict(`${t.name} est en maintenance.`);
  const end = b.startAt + durationOf(b) * 60_000;
  const c = findConflicts(b.tableId, b.startAt, end, exceptId);
  if (c.length) throw new AppError(409, 'reservation_conflict', conflictMessage(c[0]!, t.name), { conflicts: c.map((x) => ({ id: x.id, startAt: x.start_at, endAt: x.end_at, customerName: x.customer_name })) });
  return { end, tableName: t.name };
}

reservationsRouter.post('/', requirePerm('reservations.manage'), (req, res) => {
  const b = body(req, resSchema);
  const id = tx(() => {
    const db = getDb();
    if (b.startAt < Date.now() - 30 * 60_000) throw badRequest('Ce créneau est déjà passé.');
    const { end, tableName } = validateSlot(b);
    let name = b.customerName.trim();
    if (b.customerId) {
      const c = db.prepare('SELECT name FROM customers WHERE id = ? AND is_active = 1').get(b.customerId) as { name: string } | undefined;
      if (!c) throw badRequest('Client introuvable.');
      name = c.name;
    }
    const now = Date.now();
    const r = db
      .prepare(`INSERT INTO reservations (table_id, customer_id, customer_name, phone, start_at, end_at, duration_min, open_ended, players, comment, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(b.tableId, b.customerId ?? null, name, normPhone(b.phone), b.startAt, end, durationOf(b), b.openEnded ? 1 : 0, b.players, b.comment || null, b.status, req.user!.id, now, now);
    logActivity({ user: req.user!, action: 'reservation.create', entityType: 'reservation', entityId: Number(r.lastInsertRowid), summary: `Réservation ${tableName} — ${name}, ${formatLocalTime(b.startAt)}${b.openEnded ? ' (heure non définie)' : `–${formatLocalTime(end)}`}`, ip: clientIp(req) });
    return Number(r.lastInsertRowid);
  });
  emitChange('reservations', 'tables', 'dashboard', 'activity');
  res.status(201).json({ id });
});

reservationsRouter.put('/:id', requirePerm('reservations.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, resSchema);
  tx(() => {
    const db = getDb();
    const cur = db.prepare('SELECT * FROM reservations WHERE id = ?').get(id) as ResRow | undefined;
    if (!cur) throw notFound('Réservation introuvable.');
    if (!['pending', 'confirmed'].includes(cur.status)) throw conflict('Cette réservation ne peut plus être modifiée.');
    const { end, tableName } = validateSlot(b, id);
    let name = b.customerName.trim();
    if (b.customerId) {
      const c = db.prepare('SELECT name FROM customers WHERE id = ? AND is_active = 1').get(b.customerId) as { name: string } | undefined;
      if (!c) throw badRequest('Client introuvable.');
      name = c.name;
    }
    db.prepare('UPDATE reservations SET table_id=?, customer_id=?, customer_name=?, phone=?, start_at=?, end_at=?, duration_min=?, open_ended=?, players=?, comment=?, status=?, updated_at=? WHERE id=?')
      .run(b.tableId, b.customerId ?? null, name, normPhone(b.phone), b.startAt, end, durationOf(b), b.openEnded ? 1 : 0, b.players, b.comment || null, b.status, Date.now(), id);
    logActivity({ user: req.user!, action: 'reservation.update', entityType: 'reservation', entityId: id, summary: `Réservation ${tableName} — ${name} modifiée (${formatLocalTime(b.startAt)}–${formatLocalTime(end)})`, ip: clientIp(req) });
  });
  emitChange('reservations', 'tables', 'dashboard', 'activity');
  res.json({ ok: true });
});

const TRANSITIONS: Record<string, string[]> = { pending: ['confirmed', 'cancelled'], confirmed: ['pending', 'cancelled', 'done'], in_progress: ['done'], done: [], cancelled: [] };

reservationsRouter.post('/:id/status', requirePerm('reservations.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ status: z.enum(['pending', 'confirmed', 'done', 'cancelled']), reason: zOpt(200) }));
  tx(() => {
    const db = getDb();
    const cur = db.prepare('SELECT r.*, t.name AS table_name FROM reservations r JOIN billiard_tables t ON t.id = r.table_id WHERE r.id = ?').get(id) as (ResRow & { table_name: string }) | undefined;
    if (!cur) throw notFound('Réservation introuvable.');
    if (!TRANSITIONS[cur.status]!.includes(b.status)) throw conflict(`Passage « ${cur.status} » → « ${b.status} » impossible.`);
    if (b.status === 'cancelled' && (!b.reason || b.reason.trim().length < 3)) throw badRequest("Indiquez un motif d'annulation (ex. client absent, demande du client).");
    db.prepare('UPDATE reservations SET status = ?, cancel_reason = ?, updated_at = ? WHERE id = ?').run(b.status, b.status === 'cancelled' ? b.reason!.trim() : null, Date.now(), id);
    logActivity({ user: req.user!, action: `reservation.${b.status}`, entityType: 'reservation', entityId: id, summary: `Réservation ${cur.table_name} — ${cur.customer_name} : ${{ pending: 'en attente', confirmed: 'confirmée', done: 'terminée', cancelled: `annulée (${b.reason})` }[b.status]}`, ip: clientIp(req) });
  });
  emitChange('reservations', 'tables', 'dashboard', 'activity');
  res.json({ ok: true });
});
