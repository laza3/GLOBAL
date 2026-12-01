import { getDb } from '../../db/connection';
import { computeSessionPrice, type PricingConfig, type PriceResult } from '@shared/pricing';

export interface SessionRow {
  id: number;
  table_id: number;
  customer_id: number | null;
  customer_name: string | null;
  players_count: number;
  status: 'active' | 'paused' | 'ended' | 'cancelled';
  started_at: number;
  ended_at: number | null;
  paused_at: number | null;
  paused_total_ms: number;
  plan_id: number | null;
  plan_name: string | null;
  pricing_snapshot: string;
  reservation_id: number | null;
  billed_minutes: number | null;
  computed_amount: number | null;
  final_amount: number | null;
  price_overridden: number;
  override_reason: string | null;
  needs_review: number;
  invoice_id: number | null;
  note: string | null;
  started_by: number | null;
  ended_by: number | null;
  cancel_reason: string | null;
}

export interface Snapshot {
  planId: number;
  planName: string;
  version: number;
  config: PricingConfig;
}

export const snapshotOf = (s: Pick<SessionRow, 'pricing_snapshot'>): Snapshot => JSON.parse(s.pricing_snapshot) as Snapshot;

/** Temps de jeu effectif : exclut les pauses. Pour une session en pause, le temps est figé à l'instant de la pause. */
export function elapsedMs(s: Pick<SessionRow, 'status' | 'started_at' | 'ended_at' | 'paused_at' | 'paused_total_ms'>, now = Date.now()): number {
  const end = s.status === 'paused' && s.paused_at ? s.paused_at : (s.ended_at ?? now);
  return Math.max(0, end - s.started_at - s.paused_total_ms);
}

export function livePrice(s: SessionRow, now = Date.now()): PriceResult {
  return computeSessionPrice(snapshotOf(s).config, elapsedMs(s, now));
}

export function getSessionRow(id: number): SessionRow | undefined {
  return getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
}

export interface SessionDto {
  id: number;
  tableId: number;
  tableName?: string;
  status: SessionRow['status'];
  customerId: number | null;
  customerName: string | null;
  playersCount: number;
  players: { id: number; customerId: number | null; name: string }[];
  startedAt: number;
  endedAt: number | null;
  pausedAt: number | null;
  pausedTotalMs: number;
  elapsedMs: number;
  planId: number | null;
  planName: string | null;
  pricing: PricingConfig;
  /** Mode de facturation (tarif demi-heure / heure non définie) ; null si le tarif n'a pas ce mode. */
  billingMode: 'block' | 'hourly' | null;
  /** Montant du billard calculé par le serveur à l'instant `now` (ou montant final si terminée). */
  amount: number;
  priceLabel: string;
  needsReview: boolean;
  priceOverridden: boolean;
  billedMinutes: number | null;
  finalAmount: number | null;
  computedAmount: number | null;
  reservationId: number | null;
  invoiceId: number | null;
  /** Consommations (commandes) facturées sur la facture de cette session. */
  consumptions: number;
  note: string | null;
  startedBy: string | null;
  endedBy: string | null;
}

export function sessionDtos(rows: SessionRow[], now = Date.now()): SessionDto[] {
  if (!rows.length) return [];
  const db = getDb();
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const players = db.prepare(`SELECT id, session_id, customer_id, name FROM session_players WHERE session_id IN (${ph}) ORDER BY id`).all(...ids) as { id: number; session_id: number; customer_id: number | null; name: string }[];
  const cons = db
    .prepare(
      `SELECT i.session_id AS sid, COALESCE(SUM(l.total),0) AS total FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id
       WHERE i.session_id IN (${ph}) AND l.voided = 0 AND l.kind = 'product' GROUP BY i.session_id`,
    )
    .all(...ids) as { sid: number; total: number }[];
  const users = db.prepare('SELECT id, display_name FROM users').all() as { id: number; display_name: string }[];
  const uname = new Map(users.map((u) => [u.id, u.display_name]));
  const tnames = new Map((db.prepare('SELECT id, name FROM billiard_tables').all() as { id: number; name: string }[]).map((t) => [t.id, t.name]));

  return rows.map((s) => {
    const snap = snapshotOf(s);
    const price = livePrice(s, now);
    const ended = s.status === 'ended';
    return {
      id: s.id,
      tableId: s.table_id,
      tableName: tnames.get(s.table_id),
      status: s.status,
      customerId: s.customer_id,
      customerName: s.customer_name,
      playersCount: s.players_count,
      players: players.filter((p) => p.session_id === s.id).map((p) => ({ id: p.id, customerId: p.customer_id, name: p.name })),
      startedAt: s.started_at,
      endedAt: s.ended_at,
      pausedAt: s.paused_at,
      pausedTotalMs: s.paused_total_ms,
      elapsedMs: elapsedMs(s, now),
      planId: s.plan_id,
      planName: s.plan_name,
      pricing: snap.config,
      billingMode: snap.config.openTime ? (snap.config.sessionMode ?? 'hourly') : null,
      amount: ended && s.final_amount != null ? s.final_amount : price.amount,
      priceLabel: price.label,
      needsReview: !!s.needs_review || (!ended && price.needsReview),
      priceOverridden: !!s.price_overridden,
      billedMinutes: s.billed_minutes,
      finalAmount: s.final_amount,
      computedAmount: s.computed_amount,
      reservationId: s.reservation_id,
      invoiceId: s.invoice_id,
      consumptions: cons.find((c) => c.sid === s.id)?.total ?? 0,
      note: s.note,
      startedBy: s.started_by ? (uname.get(s.started_by) ?? null) : null,
      endedBy: s.ended_by ? (uname.get(s.ended_by) ?? null) : null,
    };
  });
}
