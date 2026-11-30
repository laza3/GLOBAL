/**
 * DONNÉES DE DÉMONSTRATION — pour tester et présenter le logiciel. JAMAIS dans la base réelle.
 *
 *   npm run seed:demo            → crée data/demo/tfpool-demo.db (refuse d'écraser une base existante)
 *   npm run seed:demo -- --reset → la recrée
 *   TFPOOL_DB=data/demo/tfpool-demo.db npm run dev:server   → lance le serveur sur la démo
 *
 * Tout ce qui est créé ici est identifiable : clients « [DÉMO] … », comptes demo-*, mot de passe documenté ci-dessous.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { openDatabase, setDb } from './connection';
import { migrate } from './migrate';
import { seedDefaults } from './seed';
import { hashPassword } from '../auth/password';
import { computeSessionPrice } from '@shared/pricing';
import { businessDate, addDays } from '@shared/time';
import { formatDuration } from '@shared/time';
import { addLine, createInvoice, recalcInvoice, registerTotals } from '../modules/cash/service';
import { getDefaultPlan, planConfig } from '../modules/tariffs/service';
import { invalidateSettingsCache } from '../modules/settings/service';
import { seedDemoCatalog, seedDemoOrders, finalizeDemoStock } from './seed-demo-orders';

export const DEMO_PASSWORD = 'Demo-2026-Tfpool';
const file = process.env.TFPOOL_DB ?? path.join(config.dataDir, 'demo', 'tfpool-demo.db');
if (!/demo/i.test(path.basename(file))) {
  console.error(`Refus : « ${file} » ne ressemble pas à une base de démonstration (le nom doit contenir « demo »).`);
  process.exit(1);
}
if (fs.existsSync(file)) {
  if (!process.argv.includes('--reset')) {
    console.error(`La base de démo existe déjà (${file}). Utilisez --reset pour la recréer.`);
    process.exit(1);
  }
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(file + ext, { force: true });
}

let seed = 20260101;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)]!;

async function main() {
  const db = openDatabase(file);
  setDb(db);
  migrate(db);
  seedDefaults(db);
  const now = Date.now();
  const hash = await hashPassword(DEMO_PASSWORD);

  const role = (k: string) => (db.prepare('SELECT id FROM roles WHERE key = ?').get(k) as { id: number }).id;
  const mkUser = (u: string, name: string, r: string) => Number(db.prepare('INSERT INTO users (username, display_name, role_id, password_hash, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(u, name, role(r), hash, now, now).lastInsertRowid);
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('business', ?, ?)").run(JSON.stringify({ name: 'TF POOL — DÉMO', tagline: 'Données fictives' }), now);
  // Démo : fidélité activée (règle fictive 1 point / 1 000 Ar) pour visualiser les points ; désactivée par défaut en production.
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('loyalty', ?, ?)").run(JSON.stringify({ enabled: true, spendPerPoint: 1000 }), now);
  invalidateSettingsCache();
  db.prepare('INSERT INTO loyalty_rewards (name, description, points_cost, discount_kind, value, created_at) VALUES (?,?,?,?,?,?)').run('30 min offertes (démo)', 'Récompense fictive', 40, 'fixed', 5000, now);
  db.prepare('INSERT INTO loyalty_rewards (name, description, points_cost, discount_kind, value, created_at) VALUES (?,?,?,?,?,?)').run('10 % de remise (démo)', 'Récompense fictive', 25, 'percent', 10, now);
  const admin = mkUser('demo-gerant', 'Gérant (démo)', 'admin');
  const cashier = mkUser('demo-caisse', 'Caissier (démo)', 'cashier');
  const staff = mkUser('demo-employe', 'Employé (démo)', 'employee');

  // Démo uniquement : règle « minutes supplémentaires » pour que les sessions longues soient facturables sans validation.
  db.prepare("UPDATE tariff_plans SET extra_step_minutes = 30, extra_step_price = 3000, description = 'DÉMO — supplément fictif de 3 000 Ar / 30 min au-delà d’1 h' WHERE is_default = 1").run();
  const plan = getDefaultPlan();
  const cfg = planConfig(plan);

  const names = ['Rado', 'Hery', 'Fanja', 'Tsiory', 'Mamy', 'Lova', 'Nirina', 'Toky'];
  const customers = names.map((n, i) => Number(db.prepare('INSERT INTO customers (name, phone, created_by, created_at, updated_at) VALUES (?,?,?,?,?)').run(`[DÉMO] ${n}`, `03400000${String(i).padStart(2, '0')}`, admin, now, now).lastInsertRowid));
  const methods = db.prepare('SELECT id, kind FROM payment_methods').all() as { id: number; kind: string }[];
  const cash = methods.find((m) => m.kind === 'cash')!.id;
  const mobile = methods.filter((m) => m.kind === 'mobile').map((m) => m.id);
  const tables = (db.prepare('SELECT id, name FROM billiard_tables ORDER BY position').all() as { id: number; name: string }[]);

  const DAYS = 14;
  const catalog = seedDemoCatalog(db, admin, now, Date.parse(addDays(businessDate(now, 0), -DAYS) + 'T06:00:00Z') - 3 * 3600_000);
  const todayStr = businessDate(now, 0);
  let payKey = 0;
  for (let d = DAYS - 1; d >= 0; d--) {
    const date = addDays(todayStr, -d);
    const dayStart = Date.parse(date + 'T00:00:00Z') - 3 * 3600_000; // minuit local
    const isToday = d === 0;
    const dow = (new Date(Date.parse(date + 'T12:00:00Z')).getUTCDay() + 6) % 7;
    const busy = dow >= 4 ? 1.6 : 1; // week-end plus chargé
    const openAt = dayStart + 9 * 3600_000;
    const regId = Number(db.prepare("INSERT INTO cash_sessions (status, opened_at, opened_by, opening_float) VALUES ('open', ?, ?, 50000)").run(openAt, cashier).lastInsertRowid);
    const nSessions = Math.round((6 + rnd() * 7) * busy);
    let cursor = openAt + 3600_000;
    for (let i = 0; i < nSessions; i++) {
      const start = cursor + Math.floor(rnd() * 40) * 60_000;
      const mins = pick([22, 28, 35, 45, 55, 62, 75, 95, 110]);
      const end = start + mins * 60_000;
      if (isToday && end > now - 20 * 60_000) break;
      if (end > dayStart + 23.5 * 3600_000) break;
      cursor = start + 20 * 60_000;
      const tbl = tables[i % tables.length]!;
      const cust = rnd() < 0.45 ? pick(customers) : null;
      const custName = cust ? (db.prepare('SELECT name FROM customers WHERE id = ?').get(cust) as { name: string }).name : null;
      const price = computeSessionPrice(cfg, mins * 60_000);
      const snap = { planId: plan.id, planName: plan.name, version: plan.version, config: cfg };
      const sid = Number(db.prepare(`INSERT INTO sessions (table_id, customer_id, customer_name, players_count, status, started_at, ended_at, plan_id, plan_name, pricing_snapshot, billed_minutes, computed_amount, final_amount, started_by, ended_by)
        VALUES (?,?,?,?,'ended',?,?,?,?,?,?,?,?,?,?)`).run(tbl.id, cust, custName, 2 + Math.floor(rnd() * 3), start, end, plan.id, plan.name, JSON.stringify(snap), price.billedMinutes, price.amount, price.amount, staff, staff).lastInsertRowid);
      // facture + ligne à la date de fin (comme le serveur) — on force les horodatages pour reproduire un historique
      const invId = createInvoice({ kind: 'session', sessionId: sid, tableId: tbl.id, customerId: cust, customerName: custName, userId: staff });
      db.prepare('UPDATE sessions SET invoice_id = ? WHERE id = ?').run(invId, sid);
      const lid = addLine({ invoiceId: invId, kind: 'billiard', stream: 'billiard', label: `Billard — ${tbl.name} · ${formatDuration(mins * 60_000)}`, unitPrice: price.amount, userId: staff });
      db.prepare('UPDATE invoice_lines SET created_at = ?, business_date = ? WHERE id = ?').run(end, businessDate(end, 0), lid);
      db.prepare('UPDATE invoices SET issued_at = ? WHERE id = ?').run(end, invId);
      recalcInvoice(invId);
      // paiement : la plupart soldées, quelques-unes restent à payer (aujourd'hui surtout)
      const unpaid = isToday ? rnd() < 0.3 : rnd() < 0.02;
      if (!unpaid) {
        const mid = rnd() < 0.62 ? cash : pick(mobile);
        const paidAt = end + 2 * 60_000;
        db.prepare(`INSERT INTO payments (invoice_id, cash_session_id, method_id, kind, amount, reference, idempotency_key, business_date, created_at, created_by) VALUES (?,?,?,'payment',?,?,?,?,?,?)`)
          .run(invId, regId, mid, price.amount, mid === cash ? null : `DEMO${100000 + payKey}`, `demo-${++payKey}`, businessDate(paidAt, 0), paidAt, cashier);
        recalcInvoice(invId);
      }
    }
    seedDemoOrders({ db, date, dayStart, regId, cashier, staff, cash, mobile, isToday, now, rnd, pick, customers, busy, tag: () => `demo-${++payKey}`, catalog, dayIndex: DAYS - d });
    if (!isToday) {
      const t = registerTotals(regId);
      const diff = rnd() < 0.25 ? -Math.floor(rnd() * 3) * 500 : 0;
      db.prepare("UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by = ?, expected_cash = ?, counted_cash = ?, difference = ?, closing_note = ? WHERE id = ?")
        .run(dayStart + 23 * 3600_000, cashier, t.expectedCash, t.expectedCash + diff, diff, diff ? 'Écart de rendu monnaie (démo)' : null, regId);
    }
  }
  // Dépenses (démo) : montants fictifs
  const cat = (n: string) => (db.prepare('SELECT id FROM expense_categories WHERE name = ?').get(n) as { id: number }).id;
  const exp = db.prepare('INSERT INTO expenses (category_id, label, amount, expense_date, note, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)');
  const mStart = businessDate(now, 0).slice(0, 8) + '01';
  const prev = addDays(mStart, -3);
  for (const [c, label, amt, d] of [['Loyer', 'Loyer (démo)', 600000, mStart], ['Salaires', 'Salaires (démo)', 450000, mStart], ['Électricité', 'Facture électricité (démo)', 135000, prev], ['Eau', 'Facture eau (démo)', 28000, prev], ['Entretien', 'Entretien tapis (démo)', 60000, addDays(businessDate(now, 0), -6)]] as [string, string, number, string][])
    exp.run(cat(c), label, amt, d, 'DÉMO — donnée fictive', admin, now, now);
  // Réservations à venir (démo)
  const resv = db.prepare('INSERT INTO reservations (table_id, customer_id, customer_name, phone, start_at, end_at, duration_min, players, comment, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const addR = (table: number, who: number, inH: number, mins: number, players: number, status: string, comment: string | null) => {
    const start = now + inH * 3600_000;
    const nm = (db.prepare('SELECT name FROM customers WHERE id = ?').get(who) as { name: string }).name;
    resv.run(table, who, nm, '0340000000', start, start + mins * 60_000, mins, players, comment, status, staff, now, now);
  };
  addR(2, customers[0]!, 2, 60, 4, 'confirmed', 'Anniversaire (démo)');
  addR(4, customers[1]!, 3, 90, 2, 'pending', null);
  addR(1, customers[2]!, 4, 120, 6, 'confirmed', 'Entraînement (démo)');
  addR(2, customers[3]!, 21, 60, 2, 'confirmed', null);
  addR(3, customers[4]!, 22, 60, 4, 'pending', 'Tournoi amical (démo)');
  finalizeDemoStock(db, catalog);
  db.prepare("INSERT INTO activity_log (at, user_id, username, action, summary) VALUES (?,?,?,?,?)").run(now, admin, 'demo-gerant', 'demo.seed', 'Base de DÉMONSTRATION générée (données fictives)');
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
  console.log(`Base de démonstration créée : ${file}`);
  console.log(`Comptes : demo-gerant / demo-caisse / demo-employe — mot de passe : ${DEMO_PASSWORD}`);
}
void main();
