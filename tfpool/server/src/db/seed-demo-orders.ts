import type { DB } from './connection';
import { businessDate } from '@shared/time';
import { createInvoice, addLine, recalcInvoice } from '../modules/cash/service';

/** Catalogue, stock et commandes de DÉMONSTRATION (base séparée, produits notés « DÉMO »). */
export interface DemoProduct {
  id: number;
  name: string;
  price: number;
  cost: number;
  kind: 'drink' | 'food';
  tracked: boolean;
  recipe?: { id: number; qty: number }[];
}

export interface DemoCtx {
  db: DB;
  date: string;
  dayStart: number;
  regId: number;
  cashier: number;
  staff: number;
  cash: number;
  mobile: number[];
  isToday: boolean;
  now: number;
  rnd: () => number;
  pick: <T>(a: T[]) => T;
  customers: number[];
  busy: number;
  tag: () => string;
  catalog: DemoCatalog;
  dayIndex: number;
}

export interface DemoCatalog {
  products: DemoProduct[];
  balances: Map<number, number>;
  costs: Map<number, number>;
}

function mv(db: DB, c: DemoCatalog, productId: number, type: string, qty: number, at: number, userId: number, note: string | null, refType: string | null = null, refId: number | null = null) {
  const bal = Math.round(((c.balances.get(productId) ?? 0) + qty) * 1000) / 1000;
  c.balances.set(productId, bal);
  db.prepare(`INSERT INTO stock_movements (product_id, type, qty, unit_cost, balance_after, ref_type, ref_id, note, business_date, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(productId, type, qty, c.costs.get(productId) ?? 0, bal, refType, refId, note, businessDate(at, 0), userId, at);
}

export function seedDemoCatalog(db: DB, admin: number, now: number, startAt: number): DemoCatalog {
  const cat = (k: string) => (db.prepare('SELECT id FROM product_categories WHERE kind = ? ORDER BY id LIMIT 1').get(k) as { id: number }).id;
  const drink = cat('drink');
  const food = cat('food');
  const catalog: DemoCatalog = { products: [], balances: new Map(), costs: new Map() };
  const mk = (name: string, price: number, cost: number, kind: 'drink' | 'food', tracked: boolean, thr = 0, initial = 0, ingredient = false): number => {
    const id = Number(db.prepare(`INSERT INTO products (name, category_id, kind, unit, sale_price, purchase_price, track_stock, low_stock_threshold, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(name, ingredient ? null : kind === 'drink' ? drink : food, ingredient ? 'ingredient' : 'item', ingredient ? 'pièce' : 'unité', ingredient ? 0 : price, cost, tracked ? 1 : 0, thr, 'DÉMO — donnée fictive', now, now).lastInsertRowid);
    catalog.costs.set(id, cost);
    if (tracked && initial > 0) mv(db, catalog, id, 'initial', initial, startAt, admin, 'Stock de départ (démo)');
    return id;
  };
  const coca = mk('Coca-Cola 33 cl', 2500, 1500, 'drink', true, 12, 230);
  const eau = mk('Eau minérale 1,5 L', 2000, 900, 'drink', true, 10, 230);
  const biere = mk('Bière locale 33 cl', 4500, 2800, 'drink', true, 12, 150);
  const jus = mk("Jus d'orange", 3000, 1600, 'drink', false);
  const cafe = mk('Café', 1500, 400, 'drink', false);
  const pain = mk('Pain à burger', 0, 400, 'food', true, 10, 160, true);
  const steak = mk('Steak haché', 0, 2000, 'food', true, 10, 160, true);
  const burger = Number(db.prepare(`INSERT INTO products (name, category_id, kind, unit, sale_price, purchase_price, track_stock, notes, created_at, updated_at) VALUES ('Burger maison', ?, 'item', 'unité', 12000, 0, 0, 'DÉMO — donnée fictive', ?, ?)`).run(food, now, now).lastInsertRowid);
  db.prepare('INSERT INTO product_components (product_id, component_id, qty) VALUES (?,?,1), (?,?,1)').run(burger, pain, burger, steak);
  const brochettes = mk('Brochettes de zébu', 8000, 4500, 'food', false);
  const frites = mk('Frites', 4000, 1200, 'food', false);
  catalog.products = [
    { id: coca, name: 'Coca-Cola 33 cl', price: 2500, cost: 1500, kind: 'drink', tracked: true },
    { id: eau, name: 'Eau minérale 1,5 L', price: 2000, cost: 900, kind: 'drink', tracked: true },
    { id: biere, name: 'Bière locale 33 cl', price: 4500, cost: 2800, kind: 'drink', tracked: true },
    { id: jus, name: "Jus d'orange", price: 3000, cost: 1600, kind: 'drink', tracked: false },
    { id: cafe, name: 'Café', price: 1500, cost: 400, kind: 'drink', tracked: false },
    { id: burger, name: 'Burger maison', price: 12000, cost: 2400, kind: 'food', tracked: false, recipe: [{ id: pain, qty: 1 }, { id: steak, qty: 1 }] },
    { id: brochettes, name: 'Brochettes de zébu', price: 8000, cost: 4500, kind: 'food', tracked: false },
    { id: frites, name: 'Frites', price: 4000, cost: 1200, kind: 'food', tracked: false },
  ];
  return catalog;
}

let orderSeq = 0;

export function seedDemoOrders(ctx: DemoCtx) {
  const { db, rnd, pick, catalog, dayStart, isToday, now, staff, cashier, cash, mobile, regId } = ctx;
  const count = isToday ? 0 : Math.round((7 + rnd() * 8) * ctx.busy);
  const supplierless = null;
  void supplierless;
  // réapprovisionnement périodique (sauf la bière : volontairement laissée basse pour la démo des alertes)
  if (ctx.dayIndex > 0 && ctx.dayIndex % 5 === 0) for (const p of catalog.products.filter((x) => x.tracked && x.name !== 'Bière locale 33 cl')) mv(db, catalog, p.id, 'purchase', 36, dayStart + 8 * 3600_000, staff, 'Livraison (démo)');

  for (let i = 0; i < count; i++) {
    const at = dayStart + (12 + rnd() * 10.5) * 3600_000;
    makeOrder(ctx, at, 'served', true);
  }
  if (isToday) {
    // Commandes en cours sur quelques tables clients (addition ouverte, non payée)
    const live: { table: number; age: number; status: 'pending' | 'preparing' | 'ready' | 'served' }[] = [
      { table: 3, age: 22, status: 'ready' }, { table: 5, age: 12, status: 'preparing' }, { table: 8, age: 4, status: 'pending' }, { table: 11, age: 27, status: 'served' },
    ];
    for (const l of live) makeOrder(ctx, Math.max(dayStart + 60_000, now - l.age * 60_000), l.status, false, l.table);
  }
  void cashier; void cash; void mobile; void regId; void pick;
}

function makeOrder(ctx: DemoCtx, at: number, status: 'pending' | 'preparing' | 'ready' | 'served', paid: boolean, forcedTable?: number) {
  const { db, rnd, pick, catalog, staff, cashier, cash, mobile, regId, customers } = ctx;
  const table = forcedTable ?? 1 + Math.floor(rnd() * 12);
  const n = 1 + Math.floor(rnd() * 4);
  const picks: { p: (typeof catalog.products)[number]; qty: number }[] = [];
  for (let k = 0; k < n; k++) {
    const p = pick(catalog.products);
    const qty = 1 + Math.floor(rnd() * 3);
    const need: [number, number][] = p.recipe ? p.recipe.map((r) => [r.id, r.qty * qty]) : p.tracked ? [[p.id, qty]] : [];
    if (need.some(([id, q]) => (catalog.balances.get(id) ?? 0) - q < 0)) continue; // jamais de stock négatif en démo
    picks.push({ p, qty });
  }
  if (!picks.length) return;
  const cust = rnd() < 0.3 ? pick(customers) : null;
  const custName = cust ? (db.prepare('SELECT name FROM customers WHERE id = ?').get(cust) as { name: string }).name : null;
  const invId = createInvoice({ kind: 'order', loungeTableId: table, customerId: cust, customerName: custName, userId: staff });
  db.prepare('UPDATE invoices SET issued_at = ? WHERE id = ?').run(at, invId);
  const number = `C-${businessDate(at, 0).slice(2).replace(/-/g, '')}-D${String(++orderSeq).padStart(3, '0')}`;
  const total = picks.reduce((a, x) => a + x.p.price * x.qty, 0);
  const oid = Number(db.prepare(`INSERT INTO orders (number, status, lounge_table_id, customer_id, customer_name, invoice_id, billing_mode, total, created_by, created_at, updated_at, served_at) VALUES (?,?,?,?,?,?, 'tab', ?,?,?,?,?)`)
    .run(number, status, table, cust, custName, invId, total, staff, at, at + 60_000, status === 'served' ? at + 8 * 60_000 : null).lastInsertRowid);
  db.prepare('INSERT INTO order_events (order_id, status, at, user_id) VALUES (?,?,?,?)').run(oid, 'pending', at, staff);
  for (const { p, qty } of picks) {
    const iid = Number(db.prepare('INSERT INTO order_items (order_id, product_id, name, qty, unit_price, unit_cost, line_total) VALUES (?,?,?,?,?,?,?)').run(oid, p.id, p.name, qty, p.price, p.cost, p.price * qty).lastInsertRowid);
    const lid = addLine({ invoiceId: invId, kind: 'product', stream: p.kind, label: p.name, qty, unitPrice: p.price, unitCost: p.cost, productId: p.id, orderId: oid, orderItemId: iid, userId: staff });
    db.prepare('UPDATE invoice_lines SET created_at = ?, business_date = ? WHERE id = ?').run(at, businessDate(at, 0), lid);
    if (p.recipe) for (const r of p.recipe) mv(db, catalog, r.id, 'sale', -r.qty * qty, at, staff, number, 'order_item', iid);
    else if (p.tracked) mv(db, catalog, p.id, 'sale', -qty, at, staff, number, 'order_item', iid);
  }
  recalcInvoice(invId);
  if (paid) {
    const paidAt = at + 25 * 60_000;
    const mid = rnd() < 0.6 ? cash : pick(mobile);
    db.prepare(`INSERT INTO payments (invoice_id, cash_session_id, method_id, kind, amount, reference, idempotency_key, business_date, created_at, created_by) VALUES (?,?,?,'payment',?,?,?,?,?,?)`)
      .run(invId, regId, mid, total, mid === cash ? null : `DEMOO${orderSeq}`, ctx.tag(), businessDate(paidAt, 0), paidAt, cashier);
    recalcInvoice(invId);
  }
}

/** Applique les soldes calculés au catalogue de démo (cohérents avec la somme des mouvements). */
export function finalizeDemoStock(db: DB, c: DemoCatalog) {
  for (const [id, bal] of c.balances) db.prepare('UPDATE products SET stock_qty = ? WHERE id = ?').run(bal, id);
}
