import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { body, intParam, query, z, zDate, zOpt, zReason } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { hasPerm, requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { computeSessionPrice } from '@shared/pricing';
import { addDays, businessDayStart, formatDuration } from '@shared/time';
import { formatAr } from '@shared/money';
import { addLine, getOrCreateSessionInvoice, getInvoice, recalcInvoice } from '../cash/service';
import { planConfig, resolvePlan } from '../tariffs/service';
import { computeTables } from '../tables/status';
import { dayCutoffHour, getSetting } from '../settings/service';
import { elapsedMs, getSessionRow, sessionDtos, snapshotOf, type SessionRow, type Snapshot } from './service';

export const sessionsRouter = Router();

const playerSchema = z.object({ customerId: z.number().int().positive().nullable().optional(), name: z.string().trim().min(1).max(80) });

const startSchema = z.object({
  tableId: z.number().int().positive(),
  customerId: z.number().int().positive().nullable().optional(),
  customerName: zOpt(80),
  playersCount: z.number().int().min(1).max(12).default(2),
  players: z.array(playerSchema).max(12).optional(),
  planId: z.number().int().positive().nullable().optional(),
  reservationId: z.number().int().positive().nullable().optional(),
  /** Tarif « demi-heure / heure non définie » : 'block' = le client annonce 30 min ; 'hourly' (défaut) = heure non définie ou 1 h et plus. */
  billingMode: z.enum(['block', 'hourly']).optional(),
  note: zOpt(300),
  /** L'employé confirme malgré une réservation imminente sur cette table. */
  ignoreReservation: z.boolean().optional(),
});

const tableName = (id: number) => (getDb().prepare('SELECT name FROM billiard_tables WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? `Table ${id}`;

sessionsRouter.post('/start', requirePerm('sessions.operate'), (req, res) => {
  const b = body(req, startSchema);
  const out = tx(() => {
    const db = getDb();
    const now = Date.now();
    const table = db.prepare('SELECT id, name, is_active, maintenance FROM billiard_tables WHERE id = ?').get(b.tableId) as { id: number; name: string; is_active: number; maintenance: number } | undefined;
    if (!table || !table.is_active) throw notFound('Table introuvable.');
    if (table.maintenance) throw conflict(`${table.name} est en maintenance.`);
    // Contrôle applicatif (message clair) ; l'index unique ux_sessions_one_open_per_table garantit l'invariant même en cas de course.
    if (db.prepare("SELECT 1 FROM sessions WHERE table_id = ? AND status IN ('active','paused')").get(b.tableId)) throw conflict(`${table.name} a déjà une session en cours.`);

    // Réservation imminente sur cette table ?
    const hold = getSetting('reservations').holdMinutes * 60_000;
    const resv = db
      .prepare(`SELECT id, customer_name, start_at FROM reservations WHERE table_id = ? AND status IN ('pending','confirmed') AND end_at > ? AND start_at <= ? ORDER BY start_at LIMIT 1`)
      .get(b.tableId, now, now + hold) as { id: number; customer_name: string; start_at: number } | undefined;
    if (resv && resv.id !== b.reservationId && !b.ignoreReservation)
      throw new AppError(409, 'table_reserved', `${table.name} est réservée pour ${resv.customer_name}.`, { reservationId: resv.id, startAt: resv.start_at, customerName: resv.customer_name });

    let customerName = b.customerName?.trim() || null;
    let customerId = b.customerId ?? null;
    let reservationId: number | null = null;
    let reservedMode: 'block' | 'hourly' | null = null;
    if (b.reservationId) {
      const r = db.prepare('SELECT id, table_id, status, customer_id, customer_name, duration_min, open_ended FROM reservations WHERE id = ?').get(b.reservationId) as { id: number; table_id: number; status: string; customer_id: number | null; customer_name: string; duration_min: number; open_ended: number } | undefined;
      if (!r) throw notFound('Réservation introuvable.');
      if (r.table_id !== b.tableId) throw badRequest('Cette réservation concerne une autre table.');
      if (!['pending', 'confirmed'].includes(r.status)) throw conflict('Cette réservation n’est plus active.');
      reservationId = r.id;
      reservedMode = r.open_ended || r.duration_min > 30 ? 'hourly' : 'block'; // réservée pour 30 min → demi-heure ; sinon tarif horaire
      customerId ??= r.customer_id;
      customerName ??= r.customer_name;
    }
    if (customerId) {
      const c = db.prepare('SELECT name FROM customers WHERE id = ? AND is_active = 1').get(customerId) as { name: string } | undefined;
      if (!c) throw badRequest('Client introuvable.');
      customerName = c.name;
    }

    const plan = resolvePlan(b.tableId, now, b.planId);
    const mode = b.billingMode ?? reservedMode ?? 'hourly';
    const snapshot: Snapshot = { planId: plan.id, planName: plan.name, version: plan.version, config: plan.openTime ? { ...planConfig(plan), sessionMode: mode } : planConfig(plan) };
    const r = db
      .prepare(
        `INSERT INTO sessions (table_id, customer_id, customer_name, players_count, status, started_at, plan_id, plan_name, pricing_snapshot, reservation_id, note, started_by)
         VALUES (?,?,?,?, 'active', ?,?,?,?,?,?,?)`,
      )
      .run(b.tableId, customerId, customerName, b.players?.length ? Math.max(b.playersCount, b.players.length) : b.playersCount, now, plan.id, plan.name, JSON.stringify(snapshot), reservationId, b.note ?? null, req.user!.id);
    const sid = Number(r.lastInsertRowid);
    const insP = db.prepare('INSERT INTO session_players (session_id, customer_id, name) VALUES (?,?,?)');
    for (const p of b.players ?? []) insP.run(sid, p.customerId ?? null, p.name);
    db.prepare("INSERT INTO session_events (session_id, type, at, user_id, detail) VALUES (?, 'start', ?, ?, ?)").run(sid, now, req.user!.id, JSON.stringify({ plan: plan.name, version: plan.version, mode: plan.openTime ? mode : null }));
    if (reservationId) db.prepare("UPDATE reservations SET status = 'in_progress', session_id = ?, updated_at = ? WHERE id = ?").run(sid, now, reservationId);
    logActivity({
      user: req.user!, action: 'session.start', entityType: 'session', entityId: sid,
      summary: `Session démarrée sur ${table.name}${customerName ? ` pour ${customerName}` : ''} (tarif « ${plan.name} »)`, detail: { tableId: b.tableId, planId: plan.id }, ip: clientIp(req),
    });
    return sid;
  });
  emitChange('tables', 'sessions', 'dashboard', 'activity', 'reservations');
  res.status(201).json({ id: out, session: sessionDtos([getSessionRow(out)!])[0] });
});

function openSession(id: number): SessionRow {
  const s = getSessionRow(id);
  if (!s) throw notFound('Session introuvable.');
  return s;
}

sessionsRouter.post('/:id/pause', requirePerm('sessions.operate'), (req, res) => {
  const id = intParam(req);
  tx(() => {
    const s = openSession(id);
    if (s.status !== 'active') throw conflict(s.status === 'paused' ? 'La session est déjà en pause.' : 'Cette session est terminée.');
    const now = Date.now();
    getDb().prepare("UPDATE sessions SET status = 'paused', paused_at = ? WHERE id = ?").run(now, id);
    getDb().prepare("INSERT INTO session_events (session_id, type, at, user_id) VALUES (?, 'pause', ?, ?)").run(id, now, req.user!.id);
    logActivity({ user: req.user!, action: 'session.pause', entityType: 'session', entityId: id, summary: `Session en pause sur ${tableName(s.table_id)}`, ip: clientIp(req) });
  });
  emitChange('tables', 'sessions', 'activity');
  res.json({ session: sessionDtos([getSessionRow(id)!])[0] });
});

sessionsRouter.post('/:id/resume', requirePerm('sessions.operate'), (req, res) => {
  const id = intParam(req);
  tx(() => {
    const s = openSession(id);
    if (s.status !== 'paused' || !s.paused_at) throw conflict("Cette session n'est pas en pause.");
    const now = Date.now();
    getDb().prepare("UPDATE sessions SET status = 'active', paused_total_ms = paused_total_ms + ?, paused_at = NULL WHERE id = ?").run(Math.max(0, now - s.paused_at), id);
    getDb().prepare("INSERT INTO session_events (session_id, type, at, user_id) VALUES (?, 'resume', ?, ?)").run(id, now, req.user!.id);
    logActivity({ user: req.user!, action: 'session.resume', entityType: 'session', entityId: id, summary: `Session reprise sur ${tableName(s.table_id)}`, ip: clientIp(req) });
  });
  emitChange('tables', 'sessions', 'activity');
  res.json({ session: sessionDtos([getSessionRow(id)!])[0] });
});

const endSchema = z.object({ finalAmount: z.number().int().min(0).max(1_000_000_000).optional(), reason: zOpt(300) });

/**
 * Clôture : calcule le montant avec la grille FIGÉE au démarrage, puis transmet UNE SEULE FOIS à la caisse
 * (facture unique par session + ligne « Billard » unique, dans la même transaction que le passage à « terminée »).
 */
sessionsRouter.post('/:id/end', requirePerm('sessions.operate'), (req, res) => {
  const id = intParam(req);
  const b = body(req, endSchema);
  const result = tx(() => {
    const db = getDb();
    const s = openSession(id);
    if (s.status !== 'active' && s.status !== 'paused') throw conflict('Cette session est déjà terminée.');
    const now = Date.now();
    const paused = s.status === 'paused' && s.paused_at ? Math.max(0, now - s.paused_at) : 0;
    const closing: SessionRow = { ...s, status: 'ended', ended_at: now, paused_at: null, paused_total_ms: s.paused_total_ms + paused };
    const elapsed = elapsedMs(closing, now);
    const price = computeSessionPrice(snapshotOf(s).config, elapsed);

    let amount = price.amount;
    let overridden = 0;
    let needsReview = 0;
    let reason: string | null = null;
    const wantsOverride = b.finalAmount !== undefined && b.finalAmount !== price.amount;
    if (price.needsReview && b.finalAmount === undefined) {
      needsReview = 1; // montant provisoire : un responsable doit valider avant encaissement
    } else if (wantsOverride) {
      if (!hasPerm(req, 'sessions.override_price')) throw forbidden("Seul un responsable peut modifier le montant d'une session.");
      if (!b.reason || b.reason.trim().length < 3) throw badRequest('Un motif est obligatoire pour modifier le montant.');
      amount = b.finalAmount!;
      overridden = 1;
      reason = b.reason.trim();
    } else if (price.needsReview && b.finalAmount !== undefined) {
      if (!hasPerm(req, 'sessions.override_price')) throw forbidden('Seul un responsable peut valider le montant au-delà de la grille.');
      amount = b.finalAmount;
      reason = b.reason?.trim() || 'Durée au-delà de la grille tarifaire';
      overridden = 1;
    }

    db.prepare(
      `UPDATE sessions SET status = 'ended', ended_at = ?, paused_at = NULL, paused_total_ms = ?, billed_minutes = ?, computed_amount = ?, final_amount = ?,
         price_overridden = ?, override_reason = ?, needs_review = ?, ended_by = ? WHERE id = ?`,
    ).run(now, closing.paused_total_ms, price.billedMinutes, price.amount, amount, overridden, reason, needsReview, req.user!.id, id);

    const invoiceId = getOrCreateSessionInvoice(id, req.user!.id);
    addLine({ invoiceId, kind: 'billiard', stream: 'billiard', label: `Billard — ${tableName(s.table_id)} · ${formatDuration(elapsed)}`, unitPrice: amount, userId: req.user!.id });
    const inv = recalcInvoice(invoiceId);
    if (s.reservation_id) db.prepare("UPDATE reservations SET status = 'done', updated_at = ? WHERE id = ? AND status = 'in_progress'").run(now, s.reservation_id);
    db.prepare("INSERT INTO session_events (session_id, type, at, user_id, detail) VALUES (?, 'end', ?, ?, ?)").run(id, now, req.user!.id, JSON.stringify({ amount, computed: price.amount, overridden: !!overridden, needsReview: !!needsReview }));
    logActivity({
      user: req.user!, action: 'session.end', entityType: 'session', entityId: id,
      summary: `Session terminée sur ${tableName(s.table_id)} : ${formatDuration(elapsed)} — ${formatAr(amount)}${needsReview ? ' (montant à valider)' : ''}${overridden ? ' (montant modifié)' : ''}`,
      detail: { invoice: inv.number, amount, computed: price.amount, reason }, ip: clientIp(req),
    });
    return { invoiceId, needsReview: !!needsReview };
  });
  emitChange('tables', 'sessions', 'cash', 'invoices', 'dashboard', 'activity', 'reservations');
  res.json({ session: sessionDtos([getSessionRow(id)!])[0], invoice: getInvoice(result.invoiceId), needsReview: result.needsReview });
});

/** Un responsable valide / corrige le montant d'une session terminée tant que la facture n'est pas soldée. */
sessionsRouter.post('/:id/validate-amount', requirePerm('sessions.override_price'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ amount: z.number().int().min(0).max(1_000_000_000), reason: zReason }));
  tx(() => {
    const db = getDb();
    const s = openSession(id);
    if (s.status !== 'ended' || !s.invoice_id) throw conflict("Seule une session terminée peut être corrigée.");
    const inv = getInvoice(s.invoice_id);
    if (inv.status === 'void') throw conflict('La facture est annulée.');
    const old = s.final_amount ?? 0;
    const newTotal = Math.max(0, inv.total - old + b.amount);
    if (inv.paid_amount > newTotal) throw conflict('Des paiements dépassent déjà ce nouveau montant : remboursez d’abord.');
    db.prepare('UPDATE sessions SET final_amount = ?, needs_review = 0, price_overridden = 1, override_reason = ? WHERE id = ?').run(b.amount, b.reason, id);
    db.prepare("UPDATE invoice_lines SET unit_price = ?, total = ? WHERE invoice_id = ? AND kind = 'billiard' AND voided = 0").run(b.amount, b.amount, s.invoice_id);
    recalcInvoice(s.invoice_id);
    db.prepare("INSERT INTO session_events (session_id, type, at, user_id, detail) VALUES (?, 'override', ?, ?, ?)").run(id, Date.now(), req.user!.id, JSON.stringify({ from: old, to: b.amount, reason: b.reason }));
    logActivity({ user: req.user!, action: 'session.override', entityType: 'session', entityId: id, summary: `Montant de session corrigé : ${formatAr(old)} → ${formatAr(b.amount)} (${b.reason})`, ip: clientIp(req) });
  });
  emitChange('sessions', 'cash', 'invoices', 'dashboard', 'activity');
  res.json({ session: sessionDtos([getSessionRow(id)!])[0] });
});

sessionsRouter.post('/:id/cancel', requirePerm('sessions.cancel'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ reason: zReason }));
  tx(() => {
    const s = openSession(id);
    if (s.status !== 'active' && s.status !== 'paused') throw conflict('Seule une session en cours peut être annulée.');
    getDb().prepare("UPDATE sessions SET status = 'cancelled', ended_at = ?, paused_at = NULL, cancel_reason = ?, ended_by = ? WHERE id = ?").run(Date.now(), b.reason, req.user!.id, id);
    getDb().prepare("INSERT INTO session_events (session_id, type, at, user_id, detail) VALUES (?, 'cancel', ?, ?, ?)").run(id, Date.now(), req.user!.id, JSON.stringify({ reason: b.reason }));
    if (s.reservation_id) getDb().prepare("UPDATE reservations SET status = 'confirmed', session_id = NULL, updated_at = ? WHERE id = ? AND status = 'in_progress'").run(Date.now(), s.reservation_id);
    logActivity({ user: req.user!, action: 'session.cancel', entityType: 'session', entityId: id, summary: `Session annulée sur ${tableName(s.table_id)} : ${b.reason}`, ip: clientIp(req) });
  });
  emitChange('tables', 'sessions', 'dashboard', 'activity', 'reservations');
  res.json({ ok: true });
});

const patchSchema = z.object({
  customerId: z.number().int().positive().nullable().optional(),
  customerName: zOpt(80),
  playersCount: z.number().int().min(1).max(12).optional(),
  players: z.array(playerSchema).max(12).optional(),
  note: zOpt(300),
  /** Changer de mode de facturation pendant la partie (ex. le client avait annoncé 30 min puis joue plus longtemps). */
  billingMode: z.enum(['block', 'hourly']).optional(),
});

/** Modifier le client / les joueurs / la remarque d'une session en cours. */
sessionsRouter.patch('/:id', requirePerm('sessions.operate'), (req, res) => {
  const id = intParam(req);
  const b = body(req, patchSchema);
  tx(() => {
    const db = getDb();
    const s = openSession(id);
    if (s.status !== 'active' && s.status !== 'paused') throw conflict('Cette session est terminée.');
    let customerId = s.customer_id;
    let customerName = s.customer_name;
    if (b.customerId !== undefined) {
      customerId = b.customerId;
      customerName = null;
      if (customerId) {
        const c = db.prepare('SELECT name FROM customers WHERE id = ? AND is_active = 1').get(customerId) as { name: string } | undefined;
        if (!c) throw badRequest('Client introuvable.');
        customerName = c.name;
      }
    }
    if (b.customerName !== undefined && !b.customerId) customerName = b.customerName?.trim() || customerName;
    let players = s.players_count;
    if (b.players) {
      db.prepare('DELETE FROM session_players WHERE session_id = ?').run(id);
      const ins = db.prepare('INSERT INTO session_players (session_id, customer_id, name) VALUES (?,?,?)');
      for (const p of b.players) ins.run(id, p.customerId ?? null, p.name);
      players = Math.max(b.playersCount ?? players, b.players.length);
    } else if (b.playersCount) players = b.playersCount;
    db.prepare('UPDATE sessions SET customer_id = ?, customer_name = ?, players_count = ?, note = COALESCE(?, note) WHERE id = ?').run(customerId, customerName, players, b.note ?? null, id);
    if (s.invoice_id) db.prepare('UPDATE invoices SET customer_id = ?, customer_name = ? WHERE id = ?').run(customerId, customerName, s.invoice_id);
    if (b.billingMode) {
      const snap = snapshotOf(s);
      if (!snap.config.openTime) throw badRequest('Le tarif de cette session n’a pas de mode demi-heure / heure non définie.');
      const from = snap.config.sessionMode ?? 'hourly';
      if (from !== b.billingMode) {
        snap.config.sessionMode = b.billingMode;
        db.prepare('UPDATE sessions SET pricing_snapshot = ? WHERE id = ?').run(JSON.stringify(snap), id);
        db.prepare("INSERT INTO session_events (session_id, type, at, user_id, detail) VALUES (?, 'mode', ?, ?, ?)").run(id, Date.now(), req.user!.id, JSON.stringify({ from, to: b.billingMode }));
        logActivity({ user: req.user!, action: 'session.billing_mode', entityType: 'session', entityId: id, summary: `Facturation de ${tableName(s.table_id)} : ${from === 'block' ? '30 min' : 'heure non définie'} → ${b.billingMode === 'block' ? '30 min' : 'heure non définie'}`, ip: clientIp(req) });
      }
    }
    logActivity({ user: req.user!, action: 'session.update', entityType: 'session', entityId: id, summary: `Session sur ${tableName(s.table_id)} mise à jour${customerName ? ` (${customerName})` : ''}`, ip: clientIp(req) });
  });
  emitChange('tables', 'sessions', 'activity');
  res.json({ session: sessionDtos([getSessionRow(id)!])[0] });
});

// ───────────── Historique ─────────────
const listQuery = z.object({
  status: z.enum(['active', 'paused', 'ended', 'cancelled']).optional(),
  tableId: z.coerce.number().int().optional(),
  customerId: z.coerce.number().int().optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});

sessionsRouter.get('/', requirePerm('sessions.history'), (req, res) => {
  const q = query(req, listQuery);
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.status) { where.push('s.status = ?'); args.push(q.status); }
  if (q.tableId) { where.push('s.table_id = ?'); args.push(q.tableId); }
  if (q.customerId) { where.push('(s.customer_id = ? OR EXISTS (SELECT 1 FROM session_players sp WHERE sp.session_id = s.id AND sp.customer_id = ?))'); args.push(q.customerId, q.customerId); }
  if (q.from) { where.push('s.started_at >= ?'); args.push(businessDayStart(q.from, dayCutoffHour())); }
  if (q.to) { where.push('s.started_at < ?'); args.push(businessDayStart(addDays(q.to, 1), dayCutoffHour())); }
  if (q.q) { where.push('(s.customer_name LIKE ? OR EXISTS (SELECT 1 FROM session_players sp WHERE sp.session_id = s.id AND sp.name LIKE ?))'); args.push(`%${q.q}%`, `%${q.q}%`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM sessions s ${w}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT s.* FROM sessions s ${w} ORDER BY s.started_at DESC, s.id DESC LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as SessionRow[];
  const dtos = sessionDtos(rows);
  const inv = new Map(
    (db.prepare(`SELECT id, number, status, total, paid_amount FROM invoices WHERE id IN (${rows.map((r) => r.invoice_id ?? 0).join(',') || '0'})`).all() as { id: number; number: string; status: string; total: number; paid_amount: number }[]).map((i) => [i.id, i]),
  );
  res.json({ total, items: dtos.map((d) => ({ ...d, invoice: d.invoiceId ? (inv.get(d.invoiceId) ?? null) : null })) });
});

sessionsRouter.get('/:id', requirePerm('sessions.history'), (req, res) => {
  const id = intParam(req);
  const s = openSession(id);
  const db = getDb();
  const events = db
    .prepare('SELECT e.id, e.type, e.at, e.detail, u.display_name AS user FROM session_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.session_id = ? ORDER BY e.at, e.id')
    .all(id) as { id: number; type: string; at: number; detail: string | null; user: string | null }[];
  res.json({ session: sessionDtos([s])[0], events: events.map((e) => ({ ...e, detail: e.detail ? JSON.parse(e.detail) : null })), cancelReason: s.cancel_reason, overrideReason: s.override_reason });
});
