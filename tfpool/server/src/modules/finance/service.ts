import { getDb } from '../../db/connection';
import { addDays, monthStart, weekStart } from '@shared/time';
import { eachDate } from '../../lib/period';
import { revenueByStream } from '../dashboard/routes';

/**
 * DÉFINITIONS (affichées telles quelles dans l'interface et dans les exports) :
 *  • Chiffre d'affaires (CA)  = lignes de facture non annulées, à la date de la prestation, remises déduites.
 *  • Encaissements           = paiements − remboursements, à la date d'encaissement (par moyen de paiement).
 *  • Reste dû                = factures ouvertes de la période : CA facturé mais pas encore encaissé.
 *  • Coût des marchandises   = coût d'achat figé des produits vendus (recette = somme des ingrédients).
 *  • Dépenses d'exploitation = loyer, électricité, eau, salaires, entretien, autres (hors achats de stock).
 *  • Bénéfice estimé         = CA − coût des marchandises − dépenses d'exploitation.
 *  • Résultat de trésorerie  = encaissements − toutes les dépenses − achats de stock (entrées valorisées).
 */
export interface Range { from: string; to: string }

export function summary(r: Range) {
  const db = getDb();
  const revenue = revenueByStream(r);
  const cogs = (
    db
      .prepare(
        `SELECT COALESCE(SUM(l.unit_cost * l.qty),0) AS n FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
         WHERE l.voided = 0 AND i.status <> 'void' AND l.kind = 'product' AND l.business_date BETWEEN ? AND ?`,
      )
      .get(r.from, r.to) as { n: number }
  ).n;
  const byMethod = db
    .prepare(
      `SELECT m.id AS methodId, m.name, m.kind,
              COALESCE(SUM(CASE WHEN p.kind = 'payment' THEN p.amount ELSE 0 END),0) AS payments,
              COALESCE(SUM(CASE WHEN p.kind = 'refund' THEN p.amount ELSE 0 END),0) AS refunds, COUNT(p.id) AS count
       FROM payment_methods m LEFT JOIN payments p ON p.method_id = m.id AND p.status = 'valid' AND p.business_date BETWEEN ? AND ?
       GROUP BY m.id ORDER BY m.position, m.id`,
    )
    .all(r.from, r.to) as { methodId: number; name: string; kind: string; payments: number; refunds: number; count: number }[];
  const methods = byMethod.filter((m) => m.count > 0).map((m) => ({ ...m, net: m.payments - m.refunds }));
  const collected = methods.reduce((a, m) => a + m.net, 0);
  const outstanding = (
    db
      .prepare(
        `SELECT COALESCE(SUM(total - paid_amount),0) AS n FROM invoices WHERE status = 'open' AND total > paid_amount
           AND id IN (SELECT invoice_id FROM invoice_lines WHERE voided = 0 AND business_date BETWEEN ? AND ?)`,
      )
      .get(r.from, r.to) as { n: number }
  ).n;
  const cats = db
    .prepare(
      `SELECT c.id AS categoryId, c.name, c.kind, COALESCE(SUM(e.amount),0) AS total, COUNT(e.id) AS count
       FROM expense_categories c LEFT JOIN expenses e ON e.category_id = c.id AND e.voided = 0 AND e.expense_date BETWEEN ? AND ?
       GROUP BY c.id ORDER BY c.position, c.id`,
    )
    .all(r.from, r.to) as { categoryId: number; name: string; kind: 'operating' | 'stock'; total: number; count: number }[];
  const expenseCats = cats.filter((c) => c.count > 0);
  const operating = cats.filter((c) => c.kind === 'operating').reduce((a, c) => a + c.total, 0);
  const stockExpenses = cats.filter((c) => c.kind === 'stock').reduce((a, c) => a + c.total, 0);
  const stockPurchases = Math.round(
    (db.prepare("SELECT COALESCE(SUM(qty * COALESCE(unit_cost,0)),0) AS n FROM stock_movements WHERE type = 'purchase' AND business_date BETWEEN ? AND ?").get(r.from, r.to) as { n: number }).n,
  );
  const losses = Math.round(
    (db.prepare("SELECT COALESCE(SUM(-qty * COALESCE(unit_cost,0)),0) AS n FROM stock_movements WHERE type IN ('loss','damage','expired') AND business_date BETWEEN ? AND ?").get(r.from, r.to) as { n: number }).n,
  );
  const sessions = (db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE status = 'ended' AND ended_at >= 0 AND id IN (SELECT session_id FROM invoices WHERE id IN (SELECT invoice_id FROM invoice_lines WHERE kind = 'billiard' AND voided = 0 AND business_date BETWEEN ? AND ?))").get(r.from, r.to) as { n: number }).n;
  const orders = (db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status <> 'cancelled' AND id IN (SELECT order_id FROM invoice_lines WHERE order_id IS NOT NULL AND voided = 0 AND business_date BETWEEN ? AND ?)").get(r.from, r.to) as { n: number }).n;
  const expensesTotal = operating + stockExpenses;
  return {
    period: r,
    revenue, cogs: Math.round(cogs), grossMargin: revenue.net - Math.round(cogs),
    collected: { total: collected, byMethod: methods }, outstanding,
    expenses: { total: expensesTotal, operating, stockExpenses, byCategory: expenseCats },
    stockPurchases, stockLosses: losses,
    estimatedProfit: revenue.net - Math.round(cogs) - operating,
    treasuryResult: collected - expensesTotal - stockPurchases,
    activity: { sessions, orders },
  };
}

export type Granularity = 'day' | 'week' | 'month';

/** Série revenus / encaissements / dépenses / bénéfice estimé par jour, semaine (lundi) ou mois. */
export function series(g: Granularity, from: string, to: string) {
  const db = getDb();
  const lines = db
    .prepare(
      `SELECT l.business_date AS d, COALESCE(SUM(l.total),0) AS rev, COALESCE(SUM(CASE WHEN l.kind = 'product' THEN l.unit_cost * l.qty ELSE 0 END),0) AS cogs
       FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.voided = 0 AND i.status <> 'void' AND l.business_date BETWEEN ? AND ? GROUP BY l.business_date`,
    )
    .all(from, to) as { d: string; rev: number; cogs: number }[];
  const pays = db
    .prepare(`SELECT business_date AS d, COALESCE(SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END),0) AS n FROM payments WHERE status = 'valid' AND business_date BETWEEN ? AND ? GROUP BY business_date`)
    .all(from, to) as { d: string; n: number }[];
  const exps = db
    .prepare(`SELECT e.expense_date AS d, COALESCE(SUM(CASE WHEN c.kind = 'operating' THEN e.amount ELSE 0 END),0) AS op, COALESCE(SUM(e.amount),0) AS tot FROM expenses e JOIN expense_categories c ON c.id = e.category_id WHERE e.voided = 0 AND e.expense_date BETWEEN ? AND ? GROUP BY e.expense_date`)
    .all(from, to) as { d: string; op: number; tot: number }[];
  const key = (d: string) => (g === 'day' ? d : g === 'week' ? weekStart(d) : monthStart(d));
  const b = new Map<string, { revenue: number; collected: number; expenses: number; operating: number; cogs: number }>();
  for (const d of eachDate(from, to)) if (!b.has(key(d))) b.set(key(d), { revenue: 0, collected: 0, expenses: 0, operating: 0, cogs: 0 });
  for (const x of lines) { const o = b.get(key(x.d))!; o.revenue += x.rev; o.cogs += x.cogs; }
  for (const x of pays) b.get(key(x.d))!.collected += x.n;
  for (const x of exps) { const o = b.get(key(x.d))!; o.expenses += x.tot; o.operating += x.op; }
  return [...b.entries()].sort(([a], [c]) => a.localeCompare(c)).map(([k, v]) => ({ key: k, revenue: v.revenue, collected: v.collected, expenses: v.expenses, profit: v.revenue - Math.round(v.cogs) - v.operating }));
}

export const clampRange = (from: string, to: string): Range => {
  if (from > to) [from, to] = [to, from];
  const max = addDays(from, 400);
  return { from, to: to > max ? max : to };
};
