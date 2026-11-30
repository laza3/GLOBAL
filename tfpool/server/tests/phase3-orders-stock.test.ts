import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestEnv, type Client, type TestEnv } from './helpers';
import { getDb } from '../src/db/connection';

let seq = 0;
const key = () => `p3-key-${Date.now()}-${++seq}`;

describe('Phase 3 — catalogue, stock, commandes (tables clients, billards, encaissement séparé)', () => {
  let env: TestEnv;
  let cashier: Client;
  let employee: Client;
  let coca: number, burger: number, pain: number, steak: number, water: number;
  const admin = () => env.admin;
  const stockOf = (id: number) => (getDb().prepare('SELECT stock_qty FROM products WHERE id = ?').get(id) as { stock_qty: number }).stock_qty;
  const order = (c: Client, body: object) => c.post('/orders', body);

  before(async () => {
    env = await startTestEnv();
    cashier = await env.userClient('caissier1', 'cashier');
    employee = await env.userClient('employe1', 'employee');
    await admin().post('/cash/register/open', { openingFloat: 10000 });
  });
  after(async () => env.close());

  it('catalogue : catégories de départ, création de produits réservée au gérant, prix d’achat masqué aux employés', async () => {
    const cats = (await employee.get('/catalog/categories')).body.categories;
    assert.deepEqual(cats.map((c: any) => [c.name, c.kind]), [['Boissons', 'drink'], ['Restauration', 'food']]);
    const drinks = cats[0].id, food = cats[1].id;
    assert.equal((await employee.post('/catalog/products', { name: 'Coca', categoryId: drinks, salePrice: 2500 })).status, 403);
    assert.equal((await admin().post('/catalog/products', { name: 'X', categoryId: drinks, salePrice: 0 })).status, 400); // prix de vente obligatoire
    const c = await admin().post('/catalog/products', { name: 'Coca 33cl', categoryId: drinks, salePrice: 2500, purchasePrice: 1500, trackStock: true, lowStockThreshold: 5, initialStock: 24 });
    assert.equal(c.status, 201);
    coca = c.body.id;
    assert.equal((await admin().post('/catalog/products', { name: 'coca 33CL', categoryId: drinks, salePrice: 1000 })).status, 409); // nom unique
    const w = await admin().post('/catalog/products', { name: 'Eau 1,5L', categoryId: drinks, salePrice: 2000, purchasePrice: 900 }); // non suivi
    water = w.body.id;

    // ingrédients + recette
    pain = (await admin().post('/catalog/products', { name: 'Pain burger', kind: 'ingredient', unit: 'pièce', purchasePrice: 400, initialStock: 10 })).body.id;
    steak = (await admin().post('/catalog/products', { name: 'Steak haché', kind: 'ingredient', unit: 'pièce', purchasePrice: 2000, initialStock: 6 })).body.id;
    assert.equal((await admin().post('/catalog/products', { name: 'Sandwich', categoryId: food, salePrice: 9000, components: [{ componentId: coca, qty: 1 }] })).status, 400); // un produit vendu n'est pas un ingrédient
    const b = await admin().post('/catalog/products', { name: 'Burger maison', categoryId: food, salePrice: 12000, components: [{ componentId: pain, qty: 1 }, { componentId: steak, qty: 1 }] });
    assert.equal(b.status, 201);
    burger = b.body.id;

    const asEmp = (await employee.get('/catalog/products')).body.products;
    assert.equal(asEmp.find((p: any) => p.id === coca).purchasePrice, null, 'prix d’achat masqué');
    assert.equal(asEmp.find((p: any) => p.id === burger).recipeCost, null);
    assert.equal(asEmp.find((p: any) => p.id === coca).stockQty, 24); // la disponibilité reste visible
    const asAdm = (await admin().get('/catalog/products')).body.products;
    assert.equal(asAdm.find((p: any) => p.id === coca).purchasePrice, 1500);
    assert.equal(asAdm.find((p: any) => p.id === burger).recipeCost, 2400); // 400 + 2000
    assert.equal(asAdm.find((p: any) => p.id === burger).available, 6); // limité par le steak
  });

  it('stock : entrée (met à jour le dernier prix d’achat), pertes, inventaire, jamais négatif, intégrité vérifiable', async () => {
    assert.equal((await employee.post('/stock/movements', { productId: coca, type: 'purchase', qty: 10, unitCost: 1600 })).status, 403);
    assert.equal((await admin().post('/stock/movements', { productId: coca, type: 'purchase', qty: 10 })).status, 400); // prix d'achat requis
    const e = await admin().post('/stock/movements', { productId: coca, type: 'purchase', qty: 10, unitCost: 1600, note: 'Livraison' });
    assert.equal(e.status, 201);
    assert.equal(stockOf(coca), 34);
    assert.equal((getDb().prepare('SELECT purchase_price FROM products WHERE id = ?').get(coca) as any).purchase_price, 1600);
    assert.equal((await admin().post('/stock/movements', { productId: coca, type: 'loss', qty: 1000 })).status, 409); // pas de stock négatif
    assert.equal((await admin().post('/stock/movements', { productId: coca, type: 'damage', qty: 2, note: 'Bouteilles cassées' })).status, 201);
    assert.equal((await admin().post('/stock/movements', { productId: coca, type: 'expired', qty: 1 })).status, 201);
    assert.equal(stockOf(coca), 31);
    assert.equal((await admin().post('/stock/movements', { productId: coca, type: 'adjustment', qty: 30 })).status, 400); // motif obligatoire
    assert.equal((await admin().post('/stock/movements', { productId: coca, type: 'adjustment', qty: 30, note: 'Inventaire du soir' })).status, 201);
    assert.equal(stockOf(coca), 30);
    assert.equal((await admin().post('/stock/movements', { productId: water, type: 'purchase', qty: 5, unitCost: 900 })).status, 400); // produit non suivi

    const hist = (await admin().get(`/stock/movements?productId=${coca}`)).body;
    assert.deepEqual(hist.items.map((m: any) => m.type).reverse(), ['initial', 'purchase', 'damage', 'expired', 'adjustment']);
    assert.equal(hist.items[0].balanceAfter, 30);
    assert.equal((await employee.get('/stock/movements')).status, 403);
    const ov = (await admin().get('/stock/overview')).body;
    assert.ok(ov.valuation > 0);
    assert.ok(ov.lossesThisMonth.some((l: any) => l.type === 'damage'));
    assert.equal((await admin().get('/stock/verify')).body.ok, true);
  });

  it('commande sur une table client : l’addition de la table s’accumule, une seule facture ouverte', async () => {
    const o1 = await order(employee, { loungeTableId: 3, items: [{ productId: coca, qty: 2 }] });
    assert.equal(o1.status, 201);
    assert.equal(o1.body.order.billingMode, 'tab');
    assert.equal(o1.body.order.total, 5000);
    assert.equal(stockOf(coca), 28);
    const o2 = await order(employee, { loungeTableId: 3, items: [{ productId: water, qty: 1 }, { productId: burger, qty: 1 }], note: 'sans oignon' });
    assert.equal(o2.status, 201);
    assert.equal(o2.body.order.invoiceId, o1.body.order.invoiceId);
    assert.equal(stockOf(pain), 9);   // recette : le burger consomme ses ingrédients
    assert.equal(stockOf(steak), 5);

    const t = (await employee.get('/lounge-tables/3')).body;
    assert.equal(t.tab.total, 5000 + 2000 + 12000);
    assert.equal(t.orders.length, 2);
    const salon = (await employee.get('/lounge-tables')).body.tables;
    assert.equal(salon.find((x: any) => x.id === 3).status, 'occupied');
    assert.equal(salon.find((x: any) => x.id === 3).tab.total, 19000);
    assert.equal(salon.find((x: any) => x.id === 4).status, 'free');
    assert.equal((await admin().get('/dashboard')).body.pendingOrders, 2);

    // l'employé ne voit pas la caisse, le caissier encaisse l'addition de la table
    assert.equal((await employee.get(`/invoices/${t.tab.id}`)).status, 403);
    const pay = await cashier.post('/payments', { invoiceId: t.tab.id, methodId: 1, amount: 19000, idempotencyKey: key() });
    assert.equal(pay.status, 201);
    assert.equal(pay.body.invoice.status, 'paid');
    // commandes encore à servir : la table reste occupée ; une fois servies, elle est libre
    assert.equal((await employee.get('/lounge-tables')).body.tables.find((x: any) => x.id === 3).status, 'occupied');
    for (const id of [o1.body.id, o2.body.id]) {
      assert.equal((await employee.post(`/orders/${id}/status`, { status: 'preparing' })).status, 200);
      assert.equal((await employee.post(`/orders/${id}/status`, { status: 'ready' })).status, 200);
      assert.equal((await employee.post(`/orders/${id}/status`, { status: 'served' })).status, 200);
    }
    assert.equal((await employee.get('/lounge-tables')).body.tables.find((x: any) => x.id === 3).status, 'free');
    // nouvelle commande sur la même table après paiement → NOUVELLE addition
    const o3 = await order(employee, { loungeTableId: 3, items: [{ productId: water, qty: 1 }] });
    assert.notEqual(o3.body.order.invoiceId, o1.body.order.invoiceId);
    assert.equal((await admin().post(`/orders/${o3.body.id}/cancel`, { reason: 'Client parti' })).status, 200); // nettoyage
  });

  it('statuts : progression autorisée uniquement vers l’avant ; historique conservé', async () => {
    const o = (await order(employee, { items: [{ productId: water, qty: 1 }], customerName: 'Comptoir' })).body; // commande indépendante
    assert.equal(o.order.billingMode, 'separate');
    assert.equal(o.order.status, 'pending');
    assert.equal((await employee.post(`/orders/${o.id}/status`, { status: 'ready' })).status, 200);
    assert.equal((await employee.post(`/orders/${o.id}/status`, { status: 'preparing' })).status, 409); // pas de retour en arrière
    assert.equal((await employee.post(`/orders/${o.id}/status`, { status: 'served' })).status, 200);
    assert.equal((await employee.post(`/orders/${o.id}/status`, { status: 'ready' })).status, 409);
    const ev = getDb().prepare('SELECT status FROM order_events WHERE order_id = ? ORDER BY id').all(o.id) as { status: string }[];
    assert.deepEqual(ev.map((e) => e.status), ['pending', 'ready', 'served']);
    // encaissement séparé : facture propre, payable en caisse
    const inv = (await cashier.get(`/invoices/${o.order.invoiceId}`)).body.invoice;
    assert.equal(inv.kind, 'order');
    assert.equal(inv.total, 2000);
    assert.equal((await cashier.post('/payments', { invoiceId: inv.id, methodId: 1, amount: 2000, idempotencyKey: key() })).status, 201);
  });

  it('commande liée à une session de billard : ajoutée à la facture de la session, sans doublon', async () => {
    const s = (await employee.post('/sessions/start', { tableId: 1, playersCount: 2, customerName: 'Rado' })).body;
    assert.equal((await order(employee, { tableId: 2, items: [{ productId: water, qty: 1 }], billingMode: 'session' })).status, 409); // pas de session sur le billard 2
    const o = await order(employee, { tableId: 1, items: [{ productId: coca, qty: 3 }] }); // mode par défaut : session
    assert.equal(o.status, 201);
    assert.equal(o.body.order.billingMode, 'session');
    assert.equal(o.body.order.sessionId, s.id);
    assert.equal(o.body.order.customerName, 'Rado');
    const tables = (await employee.get('/tables')).body.tables;
    assert.equal(tables.find((t: any) => t.id === 1).session.consumptions, 7500);
    getDb().prepare('UPDATE sessions SET started_at = started_at - ? WHERE id = ?').run(40 * 60_000, s.id);
    const end = await employee.post(`/sessions/${s.id}/end`);
    assert.equal(end.status, 200);
    assert.equal(end.body.invoice.id, o.body.order.invoiceId, 'une seule facture pour la session et sa consommation');
    assert.equal(end.body.invoice.total, 8000 + 7500);
    const lines = getDb().prepare('SELECT kind, stream, total FROM invoice_lines WHERE invoice_id = ? ORDER BY id').all(end.body.invoice.id) as { kind: string; stream: string; total: number }[];
    assert.deepEqual(lines.map((l) => [l.kind, l.stream, l.total]), [['product', 'drink', 7500], ['billiard', 'billiard', 8000]]);
    // 2e commande « séparée » pour le même client : facture à part
    const sep = await order(employee, { tableId: 1, items: [{ productId: water, qty: 1 }], billingMode: 'separate' });
    assert.notEqual(sep.body.order.invoiceId, end.body.invoice.id);
    await admin().post(`/orders/${sep.body.id}/cancel`, { reason: 'test' });
  });

  it('stock insuffisant : commande refusée (liste claire) ; option pour tolérer un stock mal tenu', async () => {
    const before = stockOf(steak);
    const r = await order(employee, { loungeTableId: 5, items: [{ productId: burger, qty: before + 1 }] });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'insufficient_stock');
    assert.match(r.body.error.message, /Steak haché/);
    assert.equal(stockOf(steak), before, 'rien n’a été consommé');
    assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM orders WHERE lounge_table_id = 5").get() as any).n, 0, 'aucune commande ni addition créées');
    // tolérance activée par le gérant : la vente passe, le stock devient négatif et reste traçable
    const s = (await admin().get('/settings')).body.settings.orders;
    assert.equal((await admin().put('/settings/orders', { ...s, blockOutOfStock: false })).status, 200);
    const ok = await order(employee, { loungeTableId: 5, items: [{ productId: burger, qty: before + 1 }] });
    assert.equal(ok.status, 201);
    assert.equal(stockOf(steak), -1);
    assert.equal((await admin().get('/stock/verify')).body.ok, true);
    assert.equal((await admin().post(`/orders/${ok.body.id}/cancel`, { reason: 'test' })).status, 200);
    assert.equal(stockOf(steak), before); // restitué exactement
    await admin().put('/settings/orders', { ...s, blockOutOfStock: true });
  });

  it('annulation : droit requis, motif, stock restitué à l’identique, ligne conservée (annulée), addition vide supprimée', async () => {
    const stock0 = { coca: stockOf(coca), pain: stockOf(pain), steak: stockOf(steak) };
    const a = (await order(employee, { loungeTableId: 6, items: [{ productId: coca, qty: 2 }] })).body;
    const b = (await order(employee, { loungeTableId: 6, items: [{ productId: burger, qty: 1 }] })).body;
    assert.equal(stockOf(coca), stock0.coca - 2);
    assert.equal((await employee.post(`/orders/${a.id}/cancel`, { reason: 'erreur' })).status, 403);
    assert.equal((await cashier.post(`/orders/${a.id}/cancel`, { reason: 'erreur' })).status, 403);
    assert.equal((await admin().post(`/orders/${a.id}/cancel`, {})).status, 422);
    const c = await admin().post(`/orders/${a.id}/cancel`, { reason: 'Client a changé d’avis' });
    assert.equal(c.status, 200);
    assert.equal(c.body.order.status, 'cancelled');
    assert.equal(stockOf(coca), stock0.coca);
    const tab = (await admin().get('/lounge-tables/6')).body.tab;
    assert.equal(tab.total, 12000);
    const voided = getDb().prepare('SELECT voided, void_reason FROM invoice_lines WHERE order_id = ?').get(a.id) as any;
    assert.equal(voided.voided, 1);
    assert.equal(voided.void_reason, 'Client a changé d’avis');
    assert.equal((await admin().post(`/orders/${a.id}/cancel`, { reason: 'deuxième fois' })).status, 409);
    assert.equal((await admin().post(`/orders/${a.id}/status`, { status: 'served' })).status, 409);
    // retrait d'un article puis annulation de la dernière commande : l'addition vide disparaît, la table est libre
    assert.equal((await admin().post(`/orders/${b.id}/items/${b.order.items[0].id}/remove`, { reason: 'Erreur de saisie' })).status, 409); // dernier article
    assert.equal((await admin().post(`/orders/${b.id}/cancel`, { reason: 'Plus de commande' })).status, 200);
    assert.deepEqual({ pain: stockOf(pain), steak: stockOf(steak) }, { pain: stock0.pain, steak: stock0.steak });
    assert.equal((await employee.get('/lounge-tables')).body.tables.find((x: any) => x.id === 6).status, 'free');
    assert.equal((await admin().get('/lounge-tables/6')).body.tab, null);
    assert.equal((await admin().get('/stock/verify')).body.ok, true);
  });

  it('annulation refusée si la commande est déjà couverte par un paiement (remboursement d’abord)', async () => {
    const o = (await order(employee, { loungeTableId: 7, items: [{ productId: water, qty: 2 }] })).body; // 4 000
    await cashier.post('/payments', { invoiceId: o.order.invoiceId, methodId: 1, amount: 4000, idempotencyKey: key() });
    const r = await admin().post(`/orders/${o.id}/cancel`, { reason: 'Client mécontent' });
    assert.equal(r.status, 409);
    assert.match(r.body.error.message, /remboursez/);
    const inv = (await admin().get(`/invoices/${o.order.invoiceId}`)).body.invoice;
    assert.equal(inv.total, 4000);
  });

  it('ajout d’articles et retrait d’un article : total, facture et stock cohérents', async () => {
    const o = (await order(employee, { loungeTableId: 8, items: [{ productId: coca, qty: 1 }] })).body;
    const add = await employee.post(`/orders/${o.id}/items`, { items: [{ productId: water, qty: 2 }, { productId: coca, qty: 1 }] });
    assert.equal(add.status, 200);
    assert.equal(add.body.order.total, 2500 + 4000 + 2500);
    const rm = await employee.post(`/orders/${o.id}/items/${add.body.order.items[1].id}/remove`, { reason: 'Erreur de saisie' });
    assert.equal(rm.status, 200);
    assert.equal(rm.body.order.total, 2500 + 2500);
    assert.equal((await admin().get('/lounge-tables/8')).body.tab.total, 5000);
    assert.equal((await admin().get('/stock/verify')).body.ok, true);
  });

  it('revenus par flux : boissons et restauration alimentent les statistiques, la marge utilise le coût figé', async () => {
    const d = (await admin().get('/dashboard')).body;
    const drink = getDb().prepare("SELECT COALESCE(SUM(l.total),0) AS n FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.voided = 0 AND i.status <> 'void' AND l.stream = 'drink'").get() as { n: number };
    const food = getDb().prepare("SELECT COALESCE(SUM(l.total),0) AS n FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.voided = 0 AND i.status <> 'void' AND l.stream = 'food'").get() as { n: number };
    assert.equal(d.finance.byStream.today.drink, drink.n);
    assert.equal(d.finance.byStream.today.food, food.n);
    assert.ok(drink.n > 0 && food.n > 0);
    const cost = getDb().prepare("SELECT unit_cost FROM invoice_lines WHERE product_id = ? AND voided = 0 LIMIT 1").get(burger) as { unit_cost: number };
    assert.equal(cost.unit_cost, 2400); // coût de revient figé au moment de la vente
    // changer le prix d'achat d'un ingrédient ne modifie pas l'historique
    await admin().put(`/catalog/products/${steak}`, { name: 'Steak haché', kind: 'ingredient', unit: 'pièce', purchasePrice: 2500, trackStock: true, salePrice: 0, components: [], categoryId: null, supplierId: null, lowStockThreshold: 0 });
    assert.equal((getDb().prepare("SELECT unit_cost FROM invoice_lines WHERE product_id = ? AND voided = 0 LIMIT 1").get(burger) as any).unit_cost, 2400);
    const price = (await admin().get('/activity?action=catalog.')).body.items;
    assert.ok(price.length >= 3);
  });

  it('droits : l’employé gère les commandes, le caissier les consulte, aucun ne gère le catalogue', async () => {
    assert.equal((await cashier.get('/orders')).status, 200);
    assert.equal((await cashier.post('/orders', { loungeTableId: 9, items: [{ productId: water, qty: 1 }] })).status, 403);
    assert.equal((await cashier.post('/catalog/products', { name: 'Z', salePrice: 100 })).status, 403);
    assert.equal((await employee.get('/orders?status=all')).status, 200);
    assert.equal((await employee.put('/catalog/products/' + water, { name: 'Eau', salePrice: 1, categoryId: null })).status, 403);
  });
});
