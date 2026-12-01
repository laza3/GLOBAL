import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zAmount, zHHMM, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { validatePricingConfig } from '@shared/pricing';
import { getPlan, listPlans, planConfig, type Plan } from './service';
import { localMinutesOfDay, localWeekday, parseHHMM } from '@shared/time';
import type { AuthUser } from '../../auth/sessions';

export const tariffsRouter = Router();

const tier = z.object({ upTo: z.number().int().min(1).max(1440), price: zAmount });
const planSchema = z.object({
  name: zReq(80),
  description: zOpt(300),
  priority: z.number().int().min(0).max(100).default(0),
  tiers: z.array(tier).min(1).max(12),
  extraStepMinutes: z.number().int().min(1).max(240).nullable().default(null),
  extraStepPrice: zAmount.nullable().default(null),
  repeatGrid: z.boolean().default(false),
  openTime: z.boolean().default(false),
  roundingMode: z.enum(['none', 'up', 'nearest', 'down']).default('none'),
  roundingStepMinutes: z.number().int().min(1).max(120).default(1),
  graceMinutes: z.number().int().min(0).max(60).default(0),
  appliesTableIds: z.array(z.number().int().positive()).nullable().default(null),
  appliesDays: z.array(z.number().int().min(0).max(6)).nullable().default(null),
  appliesFrom: zHHMM.nullable().default(null),
  appliesTo: zHHMM.nullable().default(null),
  validFrom: z.number().int().nullable().default(null),
  validUntil: z.number().int().nullable().default(null),
  reason: zOpt(300),
});
type PlanInput = z.infer<typeof planSchema>;

function checkPlan(b: PlanInput) {
  const errors = validatePricingConfig({
    tiers: b.tiers, extraStepMinutes: b.extraStepMinutes, extraStepPrice: b.extraStepPrice, repeatGrid: b.repeatGrid, openTime: b.openTime,
    roundingMode: b.roundingMode, roundingStepMinutes: b.roundingStepMinutes, graceMinutes: b.graceMinutes,
  });
  if (errors.length) throw badRequest(errors[0]!, errors);
  if ((b.appliesFrom == null) !== (b.appliesTo == null)) throw badRequest("Renseignez l'heure de début ET de fin, ou aucune des deux.");
  if (b.validFrom && b.validUntil && b.validFrom > b.validUntil) throw badRequest('La date de fin de validité précède la date de début.');
}

const logChange = (user: AuthUser, entity: 'plan' | 'promotion', id: number, name: string, action: string, before: unknown, after: unknown, reason?: string | null) =>
  getDb()
    .prepare('INSERT INTO tariff_changes (at, user_id, username, entity, entity_id, entity_name, action, before, after, reason) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(Date.now(), user.id, user.username, entity, id, name, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, reason ?? null);

const insertPlanSql = `INSERT INTO tariff_plans (name, description, kind, is_default, is_active, priority, tiers, extra_step_minutes, extra_step_price, repeat_grid, open_time,
  rounding_mode, rounding_step_minutes, grace_minutes, applies_table_ids, applies_days, applies_from, applies_to, valid_from, valid_until, version, created_at, updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`;

tariffsRouter.get('/plans', requirePerm('tariffs.view', 'tables.view', 'sessions.operate'), (_req, res) => {
  res.json({ plans: listPlans(true) });
});

tariffsRouter.post('/plans', requirePerm('tariffs.manage'), (req, res) => {
  const b = body(req, planSchema);
  checkPlan(b);
  const id = tx(() => {
    const now = Date.now();
    const r = getDb()
      .prepare(insertPlanSql)
      .run(b.name, b.description ?? null, 'special', 0, 1, b.priority, JSON.stringify(b.tiers), b.extraStepMinutes, b.extraStepPrice, b.repeatGrid ? 1 : 0, b.openTime ? 1 : 0, b.roundingMode, b.roundingStepMinutes, b.graceMinutes,
        b.appliesTableIds ? JSON.stringify(b.appliesTableIds) : null, b.appliesDays ? JSON.stringify(b.appliesDays) : null, b.appliesFrom, b.appliesTo, b.validFrom, b.validUntil, now, now);
    const pid = Number(r.lastInsertRowid);
    logChange(req.user!, 'plan', pid, b.name, 'create', null, getPlan(pid), b.reason);
    logActivity({ user: req.user!, action: 'tariff.create', entityType: 'tariff_plan', entityId: pid, summary: `Tarif « ${b.name} » créé`, detail: { tiers: b.tiers }, ip: clientIp(req) });
    return pid;
  });
  emitChange('tariffs', 'activity');
  res.status(201).json({ id });
});

tariffsRouter.put('/plans/:id', requirePerm('tariffs.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, planSchema);
  checkPlan(b);
  tx(() => {
    const before = getPlan(id);
    const next = before.kind === 'standard' ? { ...b, appliesTableIds: null, appliesDays: null, appliesFrom: null, appliesTo: null, validFrom: null, validUntil: null } : b;
    getDb()
      .prepare(
        `UPDATE tariff_plans SET name=?, description=?, priority=?, tiers=?, extra_step_minutes=?, extra_step_price=?, repeat_grid=?, open_time=?, rounding_mode=?, rounding_step_minutes=?, grace_minutes=?,
          applies_table_ids=?, applies_days=?, applies_from=?, applies_to=?, valid_from=?, valid_until=?, version = version + 1, updated_at=? WHERE id=?`,
      )
      .run(next.name, next.description ?? null, next.priority, JSON.stringify(next.tiers), next.extraStepMinutes, next.extraStepPrice, next.repeatGrid ? 1 : 0, next.openTime ? 1 : 0, next.roundingMode, next.roundingStepMinutes, next.graceMinutes,
        next.appliesTableIds ? JSON.stringify(next.appliesTableIds) : null, next.appliesDays ? JSON.stringify(next.appliesDays) : null, next.appliesFrom, next.appliesTo, next.validFrom, next.validUntil, Date.now(), id);
    const after = getPlan(id);
    logChange(req.user!, 'plan', id, after.name, 'update', before, after, b.reason);
    logActivity({ user: req.user!, action: 'tariff.update', entityType: 'tariff_plan', entityId: id, summary: `Tarif « ${after.name} » modifié (v${after.version}) — sans effet sur les sessions déjà démarrées`, detail: { before: before.tiers, after: after.tiers }, ip: clientIp(req) });
  });
  emitChange('tariffs', 'activity');
  res.json({ ok: true });
});

tariffsRouter.post('/plans/:id/default', requirePerm('tariffs.manage'), (req, res) => {
  const id = intParam(req);
  tx(() => {
    const db = getDb();
    const p = getPlan(id);
    if (!p.isActive) throw conflict('Réactivez ce tarif avant de le définir par défaut.');
    const old = db.prepare('SELECT id FROM tariff_plans WHERE is_default = 1').get() as { id: number } | undefined;
    if (old?.id === id) return;
    db.prepare("UPDATE tariff_plans SET is_default = 0, kind = 'special' WHERE is_default = 1").run();
    db.prepare("UPDATE tariff_plans SET is_default = 1, kind = 'standard', applies_table_ids = NULL, applies_days = NULL, applies_from = NULL, applies_to = NULL, valid_from = NULL, valid_until = NULL, version = version + 1, updated_at = ? WHERE id = ?").run(Date.now(), id);
    logChange(req.user!, 'plan', id, p.name, 'set_default', { defaultPlanId: old?.id ?? null }, { defaultPlanId: id });
    logActivity({ user: req.user!, action: 'tariff.default', entityType: 'tariff_plan', entityId: id, summary: `Tarif « ${p.name} » défini comme tarif par défaut`, ip: clientIp(req) });
  });
  emitChange('tariffs', 'activity');
  res.json({ ok: true });
});

tariffsRouter.post('/plans/:id/active', requirePerm('tariffs.manage'), (req, res) => {
  const id = intParam(req);
  const { active, reason } = body(req, z.object({ active: z.boolean(), reason: zOpt(300) }));
  tx(() => {
    const p = getPlan(id);
    if (!active && p.isDefault) throw conflict('Le tarif par défaut ne peut pas être désactivé : choisissez d’abord un autre tarif par défaut.');
    getDb().prepare('UPDATE tariff_plans SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, Date.now(), id);
    logChange(req.user!, 'plan', id, p.name, active ? 'activate' : 'deactivate', { isActive: p.isActive }, { isActive: active }, reason);
    logActivity({ user: req.user!, action: active ? 'tariff.activate' : 'tariff.deactivate', entityType: 'tariff_plan', entityId: id, summary: `Tarif « ${p.name} » ${active ? 'réactivé' : 'désactivé'}`, ip: clientIp(req) });
  });
  emitChange('tariffs', 'activity');
  res.json({ ok: true });
});

// ───────────── Promotions ─────────────
const promoSchema = z.object({
  name: zReq(80),
  description: zOpt(300),
  discountKind: z.enum(['percent', 'fixed']),
  value: z.number().int().min(1).max(1_000_000_000),
  scope: z.enum(['all', 'billiard', 'products']).default('all'),
  autoApply: z.boolean().default(false),
  validFrom: z.number().int().nullable().default(null),
  validUntil: z.number().int().nullable().default(null),
  appliesDays: z.array(z.number().int().min(0).max(6)).nullable().default(null),
  appliesFrom: zHHMM.nullable().default(null),
  appliesTo: zHHMM.nullable().default(null),
  minAmount: zAmount.default(0),
  reason: zOpt(300),
}).refine((p) => p.discountKind !== 'percent' || p.value <= 100, { message: 'Un pourcentage ne peut pas dépasser 100.', path: ['value'] });

const rowToPromo = (r: Record<string, any>) => ({
  id: r.id, name: r.name, description: r.description, discountKind: r.discount_kind, value: r.value, scope: r.scope, isActive: !!r.is_active, autoApply: !!r.auto_apply,
  validFrom: r.valid_from, validUntil: r.valid_until, appliesDays: r.applies_days ? JSON.parse(r.applies_days) : null, appliesFrom: r.applies_from, appliesTo: r.applies_to, minAmount: r.min_amount,
});
export type Promo = ReturnType<typeof rowToPromo>;

/** Une promotion est utilisable à cet instant si elle est active et que sa période / ses jours / sa plage horaire correspondent. */
export function promoApplicableAt(p: Promo, at = Date.now()): boolean {
  if (!p.isActive) return false;
  if (p.validFrom && at < p.validFrom) return false;
  if (p.validUntil && at > p.validUntil) return false;
  if (p.appliesDays && !p.appliesDays.includes(localWeekday(at))) return false;
  const from = parseHHMM(p.appliesFrom);
  const to = parseHHMM(p.appliesTo);
  if (from != null && to != null) {
    const m = localMinutesOfDay(at);
    if (!(from <= to ? m >= from && m < to : m >= from || m < to)) return false;
  }
  return true;
}

export const listPromotions = () => (getDb().prepare('SELECT * FROM promotions ORDER BY is_active DESC, id DESC').all() as Record<string, any>[]).map(rowToPromo);
export function getPromotion(id: number): Promo {
  const r = getDb().prepare('SELECT * FROM promotions WHERE id = ?').get(id) as Record<string, any> | undefined;
  if (!r) throw notFound('Promotion introuvable.');
  return rowToPromo(r);
}

tariffsRouter.get('/promotions', requirePerm('tariffs.view', 'discounts.apply'), (_req, res) => {
  res.json({ promotions: listPromotions().map((p) => ({ ...p, applicableNow: promoApplicableAt(p) })) });
});

tariffsRouter.post('/promotions', requirePerm('tariffs.manage'), (req, res) => {
  const b = body(req, promoSchema);
  const id = tx(() => {
    const now = Date.now();
    const r = getDb()
      .prepare(`INSERT INTO promotions (name, description, discount_kind, value, scope, is_active, auto_apply, valid_from, valid_until, applies_days, applies_from, applies_to, min_amount, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?,?,?,?,?,?,?,?)`)
      .run(b.name, b.description ?? null, b.discountKind, b.value, b.scope, b.autoApply ? 1 : 0, b.validFrom, b.validUntil, b.appliesDays ? JSON.stringify(b.appliesDays) : null, b.appliesFrom, b.appliesTo, b.minAmount, now, now);
    const pid = Number(r.lastInsertRowid);
    logChange(req.user!, 'promotion', pid, b.name, 'create', null, getPromotion(pid), b.reason);
    logActivity({ user: req.user!, action: 'tariff.promo_create', entityType: 'promotion', entityId: pid, summary: `Promotion « ${b.name} » créée`, ip: clientIp(req) });
    return pid;
  });
  emitChange('tariffs', 'activity');
  res.status(201).json({ id });
});

tariffsRouter.put('/promotions/:id', requirePerm('tariffs.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, promoSchema);
  tx(() => {
    const before = getPromotion(id);
    getDb()
      .prepare(`UPDATE promotions SET name=?, description=?, discount_kind=?, value=?, scope=?, auto_apply=?, valid_from=?, valid_until=?, applies_days=?, applies_from=?, applies_to=?, min_amount=?, updated_at=? WHERE id=?`)
      .run(b.name, b.description ?? null, b.discountKind, b.value, b.scope, b.autoApply ? 1 : 0, b.validFrom, b.validUntil, b.appliesDays ? JSON.stringify(b.appliesDays) : null, b.appliesFrom, b.appliesTo, b.minAmount, Date.now(), id);
    logChange(req.user!, 'promotion', id, b.name, 'update', before, getPromotion(id), b.reason);
    logActivity({ user: req.user!, action: 'tariff.promo_update', entityType: 'promotion', entityId: id, summary: `Promotion « ${b.name} » modifiée`, ip: clientIp(req) });
  });
  emitChange('tariffs', 'activity');
  res.json({ ok: true });
});

tariffsRouter.post('/promotions/:id/active', requirePerm('tariffs.manage'), (req, res) => {
  const id = intParam(req);
  const { active } = body(req, z.object({ active: z.boolean() }));
  tx(() => {
    const p = getPromotion(id);
    getDb().prepare('UPDATE promotions SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, Date.now(), id);
    logChange(req.user!, 'promotion', id, p.name, active ? 'activate' : 'deactivate', { isActive: p.isActive }, { isActive: active });
    logActivity({ user: req.user!, action: 'tariff.promo_toggle', entityType: 'promotion', entityId: id, summary: `Promotion « ${p.name} » ${active ? 'activée' : 'désactivée'}`, ip: clientIp(req) });
  });
  emitChange('tariffs', 'activity');
  res.json({ ok: true });
});

// ───────────── Historique des modifications tarifaires ─────────────
tariffsRouter.get('/history', requirePerm('tariffs.view'), (req, res) => {
  const q = query(req, z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }));
  const db = getDb();
  const total = (db.prepare('SELECT COUNT(*) AS n FROM tariff_changes').get() as { n: number }).n;
  const rows = db.prepare('SELECT * FROM tariff_changes ORDER BY at DESC, id DESC LIMIT ? OFFSET ?').all(q.limit, q.offset) as Record<string, any>[];
  res.json({
    total,
    items: rows.map((r) => ({
      id: r.id, at: r.at, userId: r.user_id, username: r.username, entity: r.entity, entityId: r.entity_id, entityName: r.entity_name, action: r.action,
      before: r.before ? JSON.parse(r.before) : null, after: r.after ? JSON.parse(r.after) : null, reason: r.reason,
    })),
  });
});

export { planConfig };
export type { Plan };
