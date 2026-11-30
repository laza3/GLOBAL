import { Router } from 'express';
import { getDb } from '../../db/connection';
import { requirePerm, hasPerm } from '../../auth/middleware';
import { query, z } from '../../lib/validate';
import { addDays, monthStart, weekStart } from '@shared/time';
import { currentPeriods, eachDate, todayBusinessDate, type Range } from '../../lib/period';
import { computeTables } from '../tables/status';
import { realtimeStats } from '../../lib/realtime';
import { loungeSummary } from '../lounge/service';

export const dashboardRouter = Router();

export type Streams = { billiard: number; drink: number; food: number; other: number; discount: number; net: number };
const emptyStreams = (): Streams => ({ billiard: 0, drink: 0, food: 0, other: 0, discount: 0, net: 0 });

/** Chiffre d'affaires par flux : lignes de facture non annulées, à la date de la prestation. */
export function revenueByStream(r: Range): Streams {
  const rows = getDb()
    .prepare(
      `SELECT l.stream, COALESCE(SUM(l.total),0) AS amount FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
       WHERE l.voided = 0 AND i.status <> 'void' AND l.business_date BETWEEN ? AND ? GROUP BY l.stream`,
    )
    .all(r.from, r.to) as { stream: keyof Streams; amount: number }[];
  const out = emptyStreams();
  for (const x of rows) out[x.stream] = x.amount;
  out.net = out.billiard + out.drink + out.food + out.other + out.discount;
  return out;
}

/** Encaissements nets (paiements − remboursements), à la date d'encaissement. Les paiements annulés sont exclus. */
export function collectedNet(r: Range): number {
  return (
    getDb()
      .prepare(
        `SELECT COALESCE(SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END),0) AS n FROM payments
         WHERE status = 'valid' AND business_date BETWEEN ? AND ?`,
      )
      .get(r.from, r.to) as { n: number }
  ).n;
}

dashboardRouter.get('/', requirePerm('dashboard.view'), (req, res) => {
  const db = getDb();
  const now = Date.now();
  const p = currentPeriods(now);
  const tables = computeTables(now);
  const count = (s: string) => tables.filter((t) => t.status === s).length;
  const open = db.prepare("SELECT table_id, status FROM sessions WHERE status IN ('active','paused')").all() as { table_id: number; status: string }[];
  const sessionsActive = open.length;
  const pausedTables = new Set(open.filter((o) => o.status === 'paused').map((o) => o.table_id));
  const pendingOrders = (db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status IN ('pending','preparing','ready')").get() as { n: number }).n;
  const upcoming = (
    db
      .prepare("SELECT COUNT(*) AS n FROM reservations WHERE status IN ('pending','confirmed') AND start_at >= ? AND start_at < ?")
      .get(now, now + 24 * 3_600_000) as { n: number }
  ).n;
  const online = (
    db
      .prepare('SELECT COUNT(DISTINCT user_id) AS n FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > ? AND last_seen_at > ?')
      .get(now, now - 5 * 60_000) as { n: number }
  ).n;
  const rt = realtimeStats();

  const out: Record<string, unknown> = {
    now,
    businessDate: p.today,
    tables: {
      total: tables.length,
      occupied: count('occupied'),
      available: count('available'),
      reserved: count('reserved'),
      maintenance: count('maintenance'),
    },
    tablesList: tables.map((t) => ({ id: t.id, name: t.name, status: t.status, paused: pausedTables.has(t.id) })),
    loungeTables: loungeSummary(),
    sessionsActive,
    upcomingReservations: upcoming,
    pendingOrders,
    live: { staffOnline: online, connections: rt.connections, lastEventAt: rt.lastEventAt },
  };

  if (hasPerm(req, 'dashboard.finance')) {
    const day = revenueByStream(p.day);
    const week = revenueByStream(p.week);
    const month = revenueByStream(p.month);
    const outstanding = (
      db.prepare("SELECT COALESCE(SUM(total - paid_amount),0) AS n FROM invoices WHERE status = 'open' AND total > paid_amount").get() as { n: number }
    ).n;
    out.finance = {
      revenue: { today: day.net, week: week.net, month: month.net },
      byStream: { today: day, week, month },
      collected: { today: collectedNet(p.day), week: collectedNet(p.week), month: collectedNet(p.month) },
      outstanding,
    };
  }
  if (hasPerm(req, 'cash.view') || hasPerm(req, 'dashboard.finance')) {
    const rows = db
      .prepare(
        `SELECT p.id, p.kind, p.amount, p.status, p.created_at, p.reference, i.number AS invoice_number, i.customer_name, m.name AS method_name, u.display_name AS user_name
         FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN payment_methods m ON m.id = p.method_id JOIN users u ON u.id = p.created_by
         ORDER BY p.created_at DESC, p.id DESC LIMIT 8`,
      )
      .all() as Record<string, unknown>[];
    out.recentTransactions = rows.map((r) => ({
      id: r.id, kind: r.kind, amount: r.amount, status: r.status, at: r.created_at, invoiceNumber: r.invoice_number,
      customerName: r.customer_name, method: r.method_name, user: r.user_name,
    }));
  }
  res.json(out);
});

const seriesQuery = z.object({
  granularity: z.enum(['day', 'week', 'month']).default('day'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** Série de revenus (CA) par flux, agrégée par jour / semaine (lundi) / mois. */
export function revenueSeries(granularity: 'day' | 'week' | 'month', from: string, to: string) {
  const rows = getDb()
    .prepare(
      `SELECT l.business_date AS d, l.stream, COALESCE(SUM(l.total),0) AS amount FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
       WHERE l.voided = 0 AND i.status <> 'void' AND l.business_date BETWEEN ? AND ? GROUP BY l.business_date, l.stream`,
    )
    .all(from, to) as { d: string; stream: keyof Streams; amount: number }[];
  const keyOf = (d: string) => (granularity === 'day' ? d : granularity === 'week' ? weekStart(d) : monthStart(d));
  const buckets = new Map<string, Streams>();
  for (const d of eachDate(from, to)) {
    const k = keyOf(d);
    if (!buckets.has(k)) buckets.set(k, emptyStreams());
  }
  for (const r of rows) {
    const b = buckets.get(keyOf(r.d)) ?? emptyStreams();
    b[r.stream] += r.amount;
    buckets.set(keyOf(r.d), b);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, s]) => ({ key, ...s, net: s.billiard + s.drink + s.food + s.other + s.discount }));
}

dashboardRouter.get('/revenue', requirePerm('dashboard.finance', 'finance.view'), (req, res) => {
  const q = query(req, seriesQuery);
  const today = todayBusinessDate();
  const span = q.granularity === 'day' ? 13 : q.granularity === 'week' ? 7 * 11 : 365;
  const to = q.to ?? today;
  let from = q.from ?? addDays(to, -span);
  if (!q.from) {
    if (q.granularity === 'week') from = weekStart(from);
    if (q.granularity === 'month') from = monthStart(from);
  }
  res.json({ granularity: q.granularity, from, to, series: revenueSeries(q.granularity, from, to) });
});
