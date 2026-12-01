import { getDb } from '../../db/connection';
import { localMinutesOfDay, localWeekday, parseHHMM } from '@shared/time';
import { normalizeTiers, type PricingConfig, type PricingTier, type RoundingMode } from '@shared/pricing';
import { AppError, notFound } from '../../lib/errors';

export interface Plan {
  id: number;
  name: string;
  description: string | null;
  kind: 'standard' | 'special';
  isDefault: boolean;
  isActive: boolean;
  priority: number;
  tiers: PricingTier[];
  extraStepMinutes: number | null;
  extraStepPrice: number | null;
  repeatGrid: boolean;
  openTime: boolean;
  roundingMode: RoundingMode;
  roundingStepMinutes: number;
  graceMinutes: number;
  appliesTableIds: number[] | null;
  appliesDays: number[] | null;
  appliesFrom: string | null;
  appliesTo: string | null;
  validFrom: number | null;
  validUntil: number | null;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export function rowToPlan(r: Record<string, any>): Plan {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    kind: r.kind,
    isDefault: !!r.is_default,
    isActive: !!r.is_active,
    priority: r.priority,
    tiers: normalizeTiers(JSON.parse(r.tiers)),
    extraStepMinutes: r.extra_step_minutes,
    extraStepPrice: r.extra_step_price,
    repeatGrid: !!r.repeat_grid,
    openTime: !!r.open_time,
    roundingMode: r.rounding_mode,
    roundingStepMinutes: r.rounding_step_minutes,
    graceMinutes: r.grace_minutes,
    appliesTableIds: r.applies_table_ids ? JSON.parse(r.applies_table_ids) : null,
    appliesDays: r.applies_days ? JSON.parse(r.applies_days) : null,
    appliesFrom: r.applies_from,
    appliesTo: r.applies_to,
    validFrom: r.valid_from,
    validUntil: r.valid_until,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const planConfig = (p: Plan): PricingConfig => ({
  tiers: p.tiers,
  extraStepMinutes: p.extraStepMinutes,
  extraStepPrice: p.extraStepPrice,
  repeatGrid: p.repeatGrid,
  openTime: p.openTime,
  roundingMode: p.roundingMode,
  roundingStepMinutes: p.roundingStepMinutes,
  graceMinutes: p.graceMinutes,
});

export function listPlans(includeInactive = true): Plan[] {
  const rows = getDb()
    .prepare(`SELECT * FROM tariff_plans ${includeInactive ? '' : 'WHERE is_active = 1'} ORDER BY is_default DESC, is_active DESC, priority DESC, id`)
    .all() as Record<string, any>[];
  return rows.map(rowToPlan);
}

export function getPlan(id: number): Plan {
  const r = getDb().prepare('SELECT * FROM tariff_plans WHERE id = ?').get(id) as Record<string, any> | undefined;
  if (!r) throw notFound('Tarif introuvable.');
  return rowToPlan(r);
}

export function getDefaultPlan(): Plan {
  const r = getDb().prepare('SELECT * FROM tariff_plans WHERE is_default = 1 AND is_active = 1').get() as Record<string, any> | undefined;
  if (!r) throw new AppError(409, 'no_default_plan', "Aucun tarif par défaut : définissez-en un dans Paramètres → Tarifs.");
  return rowToPlan(r);
}

/** Les conditions d'un tarif particulier (tables, jours, plage horaire, validité) correspondent-elles à cet instant ? */
export function planMatches(p: Plan, tableId: number, at: number): boolean {
  if (!p.isActive) return false;
  if (p.validFrom && at < p.validFrom) return false;
  if (p.validUntil && at > p.validUntil) return false;
  if (p.appliesTableIds && !p.appliesTableIds.includes(tableId)) return false;
  if (p.appliesDays && !p.appliesDays.includes(localWeekday(at))) return false;
  const from = parseHHMM(p.appliesFrom);
  const to = parseHHMM(p.appliesTo);
  if (from != null && to != null) {
    const m = localMinutesOfDay(at);
    const inside = from <= to ? m >= from && m < to : m >= from || m < to; // plage de nuit (ex. 22:00 → 02:00)
    if (!inside) return false;
  }
  return true;
}

/**
 * Choix du tarif au démarrage d'une session :
 * 1) tarif choisi explicitement par l'employé ; 2) tarif particulier dont les conditions correspondent (priorité la plus haute) ;
 * 3) tarif attribué à la table ; 4) tarif par défaut. Le résultat est ensuite FIGÉ dans la session (non rétroactif).
 */
export function resolvePlan(tableId: number, at: number, explicitPlanId?: number | null): Plan {
  if (explicitPlanId) {
    const p = getPlan(explicitPlanId);
    if (!p.isActive) throw new AppError(409, 'plan_inactive', 'Ce tarif est désactivé.');
    return p;
  }
  const specials = listPlans(false).filter((p) => p.kind === 'special' && planMatches(p, tableId, at));
  if (specials.length) return specials[0]!; // déjà trié par priorité décroissante
  const t = getDb().prepare('SELECT default_plan_id FROM billiard_tables WHERE id = ?').get(tableId) as { default_plan_id: number | null } | undefined;
  if (t?.default_plan_id) {
    const p = getPlan(t.default_plan_id);
    if (p.isActive) return p;
  }
  return getDefaultPlan();
}
