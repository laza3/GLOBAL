import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { conflict, notFound } from '../../lib/errors';
import { body, intParam, z, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { computeTables } from './status';
import { sessionDtos, type SessionRow } from '../sessions/service';

export const tablesRouter = Router();

/** Vue d'ensemble des tables : statut + session active (avec la grille figée pour le chronomètre du client). */
tablesRouter.get('/', requirePerm('tables.view'), (_req, res) => {
  const now = Date.now();
  const tables = computeTables(now, false);
  const open = getDb().prepare("SELECT * FROM sessions WHERE status IN ('active','paused')").all() as SessionRow[];
  const dtos = sessionDtos(open, now);
  res.json({
    now,
    tables: tables.map((t) => ({ ...t, session: dtos.find((s) => s.tableId === t.id) ?? null })),
  });
});

/** Toutes les tables (y compris désactivées) pour la configuration. */
tablesRouter.get('/config', requirePerm('tables.manage', 'settings.view'), (_req, res) => {
  const rows = getDb()
    .prepare(
      `SELECT t.id, t.name, t.position, t.is_active, t.maintenance, t.maintenance_note, t.default_plan_id, t.notes,
              (SELECT COUNT(*) FROM sessions s WHERE s.table_id = t.id) AS sessions_count
       FROM billiard_tables t ORDER BY t.is_active DESC, t.position, t.id`,
    )
    .all() as Record<string, any>[];
  res.json({
    tables: rows.map((r) => ({
      id: r.id, name: r.name, position: r.position, isActive: !!r.is_active, maintenance: !!r.maintenance, maintenanceNote: r.maintenance_note,
      defaultPlanId: r.default_plan_id, notes: r.notes, sessionsCount: r.sessions_count,
    })),
  });
});

const tableSchema = z.object({
  name: zReq(40),
  notes: zOpt(300),
  defaultPlanId: z.number().int().positive().nullable().optional(),
});

const nameTaken = (name: string, exceptId = 0) =>
  !!getDb().prepare('SELECT 1 FROM billiard_tables WHERE name = ? COLLATE NOCASE AND is_active = 1 AND id <> ?').get(name, exceptId);

tablesRouter.post('/', requirePerm('tables.manage'), (req, res) => {
  const b = body(req, tableSchema);
  const id = tx(() => {
    const db = getDb();
    if (nameTaken(b.name)) throw conflict('Une table porte déjà ce nom.');
    if (b.defaultPlanId && !db.prepare('SELECT 1 FROM tariff_plans WHERE id = ? AND is_active = 1').get(b.defaultPlanId)) throw notFound('Tarif introuvable.');
    const pos = ((db.prepare('SELECT COALESCE(MAX(position),0) AS m FROM billiard_tables').get() as { m: number }).m ?? 0) + 1;
    const r = db.prepare('INSERT INTO billiard_tables (name, position, default_plan_id, notes, created_at) VALUES (?,?,?,?,?)').run(b.name, pos, b.defaultPlanId ?? null, b.notes ?? null, Date.now());
    const tid = Number(r.lastInsertRowid);
    logActivity({ user: req.user!, action: 'table.create', entityType: 'table', entityId: tid, summary: `Table « ${b.name} » ajoutée`, ip: clientIp(req) });
    return tid;
  });
  emitChange('tables', 'dashboard', 'activity');
  res.status(201).json({ id });
});

tablesRouter.patch('/:id', requirePerm('tables.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, tableSchema.partial().extend({ position: z.number().int().min(0).max(999).optional() }));
  tx(() => {
    const db = getDb();
    const t = db.prepare('SELECT * FROM billiard_tables WHERE id = ?').get(id) as { name: string; is_active: number } | undefined;
    if (!t) throw notFound('Table introuvable.');
    if (b.name && nameTaken(b.name, id)) throw conflict('Une table porte déjà ce nom.');
    db.prepare('UPDATE billiard_tables SET name = COALESCE(?, name), position = COALESCE(?, position), notes = COALESCE(?, notes), default_plan_id = CASE WHEN ? THEN ? ELSE default_plan_id END WHERE id = ?').run(
      b.name ?? null, b.position ?? null, b.notes ?? null, b.defaultPlanId !== undefined ? 1 : 0, b.defaultPlanId ?? null, id,
    );
    logActivity({ user: req.user!, action: 'table.update', entityType: 'table', entityId: id, summary: `Table « ${t.name} » modifiée${b.name && b.name !== t.name ? ` → « ${b.name} »` : ''}`, ip: clientIp(req) });
  });
  emitChange('tables', 'dashboard', 'activity');
  res.json({ ok: true });
});

tablesRouter.post('/:id/maintenance', requirePerm('tables.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ maintenance: z.boolean(), note: zOpt(200) }));
  tx(() => {
    const db = getDb();
    const t = db.prepare('SELECT name, is_active FROM billiard_tables WHERE id = ?').get(id) as { name: string; is_active: number } | undefined;
    if (!t || !t.is_active) throw notFound('Table introuvable.');
    if (b.maintenance && db.prepare("SELECT 1 FROM sessions WHERE table_id = ? AND status IN ('active','paused')").get(id)) throw conflict('Terminez la session en cours avant la mise en maintenance.');
    db.prepare('UPDATE billiard_tables SET maintenance = ?, maintenance_note = ? WHERE id = ?').run(b.maintenance ? 1 : 0, b.maintenance ? (b.note ?? null) : null, id);
    logActivity({ user: req.user!, action: 'table.maintenance', entityType: 'table', entityId: id, summary: `${t.name} : ${b.maintenance ? `mise en maintenance${b.note ? ` (${b.note})` : ''}` : 'remise en service'}`, ip: clientIp(req) });
  });
  emitChange('tables', 'dashboard', 'activity');
  res.json({ ok: true });
});

/** Désactivation (jamais de suppression : l'historique des sessions reste lisible). */
tablesRouter.post('/:id/active', requirePerm('tables.manage'), (req, res) => {
  const id = intParam(req);
  const { active } = body(req, z.object({ active: z.boolean() }));
  tx(() => {
    const db = getDb();
    const t = db.prepare('SELECT name FROM billiard_tables WHERE id = ?').get(id) as { name: string } | undefined;
    if (!t) throw notFound('Table introuvable.');
    if (!active && db.prepare("SELECT 1 FROM sessions WHERE table_id = ? AND status IN ('active','paused')").get(id)) throw conflict('Cette table a une session en cours.');
    if (active && nameTaken(t.name, id)) throw conflict('Une table active porte déjà ce nom.');
    db.prepare('UPDATE billiard_tables SET is_active = ?, maintenance = 0 WHERE id = ?').run(active ? 1 : 0, id);
    logActivity({ user: req.user!, action: active ? 'table.activate' : 'table.deactivate', entityType: 'table', entityId: id, summary: `Table « ${t.name} » ${active ? 'réactivée' : 'retirée du plan de salle'}`, ip: clientIp(req) });
  });
  emitChange('tables', 'dashboard', 'activity');
  res.json({ ok: true });
});
