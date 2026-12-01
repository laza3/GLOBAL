import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestEnv, type Client, type TestEnv } from './helpers';
import { getDb } from '../src/db/connection';

describe('Phase 8 — facturation demi-heure / heure non définie, réservations sans heure de fin, ticket cuisine', () => {
  let env: TestEnv;
  let employee: Client;
  let cashier: Client;
  const admin = () => env.admin;
  const age = (sessionId: number, minutes: number) => getDb().prepare('UPDATE sessions SET started_at = started_at - ? WHERE id = ?').run(minutes * 60_000, sessionId);
  const start = (c: Client, tableId: number, extra: object = {}) => c.post('/sessions/start', { tableId, playersCount: 2, ...extra });
  const finish = async (c: Client, id: number) => (await c.post(`/sessions/${id}/end`)).body.session.finalAmount as number;
  const planOf = async () => (await admin().get('/tariffs/plans')).body.plans.find((p: any) => p.isDefault);
  const liveAmount = async (tableId: number) => (await admin().get('/tables')).body.tables.find((t: any) => t.id === tableId).session.amount as number;
  const DAY = 24 * 3600_000;

  before(async () => {
    env = await startTestEnv();
    employee = await env.userClient('employe1', 'employee');
    cashier = await env.userClient('caissier1', 'cashier');
    await admin().post('/cash/register/open', { openingFloat: 10000 });
  });
  after(async () => env.close());

  it('tarif d’origine : mode demi-heure / heure non définie actif ; heure non définie par défaut', async () => {
    const plan = await planOf();
    assert.deepEqual([plan.openTime, plan.repeatGrid, plan.extraStepMinutes], [true, false, null]);
    const s = (await start(employee, 1)).body;
    assert.equal(s.session.billingMode, 'hourly');
    assert.equal(s.session.pricing.sessionMode, 'hourly');
    await finish(employee, s.id); // libère la table 1 pour les tests suivants
  });

  it('heure non définie : 30 min = 5 000 ; 1 h = 8 000 ; 1 h 30 = 12 000 ; 2 h = 16 000 ; 2 h 30 = 20 000', async () => {
    const table = [[20, 5000], [45, 8000], [75, 12000], [100, 16000], [140, 20000], [200, 28000]] as const;
    for (const [m, a] of table) {
      const s = (await start(employee, 2)).body;
      age(s.id, m);
      assert.equal(await finish(employee, s.id), a, `${m} min`);
    }
  });

  it('30 minutes annoncées : chaque demi-heure entamée coûte 5 000 (30 + 30 = 10 000)', async () => {
    for (const [m, a] of [[25, 5000], [40, 10000], [75, 15000]] as const) {
      const s = (await start(employee, 2, { billingMode: 'block' })).body;
      assert.equal(s.session.billingMode, 'block');
      age(s.id, m);
      assert.equal(await finish(employee, s.id), a, `${m} min annoncées 30`);
    }
  });

  it('changer de mode pendant la partie (30 min annoncées, puis le client reste) ; tracé ; réservé aux opérateurs', async () => {
    const s = (await start(employee, 3, { billingMode: 'block' })).body;
    age(s.id, 50);
    assert.equal(await liveAmount(3), 10000);
    assert.equal((await cashier.patch(`/sessions/${s.id}`, { billingMode: 'hourly' })).status, 403);
    const r = await employee.patch(`/sessions/${s.id}`, { billingMode: 'hourly' });
    assert.equal(r.status, 200);
    assert.equal(r.body.session.billingMode, 'hourly');
    assert.equal(await liveAmount(3), 8000);
    const ev = getDb().prepare("SELECT detail FROM session_events WHERE session_id = ? AND type = 'mode'").all(s.id) as { detail: string }[];
    assert.equal(ev.length, 1);
    assert.deepEqual(JSON.parse(ev[0]!.detail), { from: 'block', to: 'hourly' });
    // changer vers le même mode : aucun événement en plus
    await employee.patch(`/sessions/${s.id}`, { billingMode: 'hourly' });
    assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM session_events WHERE session_id = ? AND type = 'mode'").get(s.id) as { n: number }).n, 1);
    assert.equal(await finish(employee, s.id), 8000);
    assert.ok((await admin().get('/activity?action=session.billing_mode')).body.items.length >= 1);
  });

  it('une session démarrée garde son mode, même si le tarif est modifié ensuite (non rétroactif)', async () => {
    const s = (await start(employee, 4, { billingMode: 'block' })).body;
    age(s.id, 40);
    const plan = await planOf();
    assert.equal((await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, tiers: [{ upTo: 30, price: 6000 }, { upTo: 60, price: 9000 }] })).status, 200);
    assert.equal(await finish(employee, s.id), 10000, 'ancien prix de la demi-heure (5 000 × 2)');
    const s2 = (await start(employee, 4, { billingMode: 'block' })).body;
    age(s2.id, 40);
    assert.equal(await finish(employee, s2.id), 12000, 'nouveau prix (6 000 × 2) pour une nouvelle session');
    assert.equal((await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, tiers: [{ upTo: 30, price: 5000 }, { upTo: 60, price: 8000 }] })).status, 200);
  });

  it('mode refusé quand le tarif ne le propose pas ; le mode est exclusif des autres règles', async () => {
    const plan = await planOf();
    assert.equal((await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, extraStepMinutes: 30, extraStepPrice: 3000 })).status, 400); // openTime + minutes supplémentaires
    assert.equal((await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, repeatGrid: true })).status, 400); // openTime + répéter la grille
    assert.equal((await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, tiers: [{ upTo: 60, price: 8000 }] })).status, 400); // deux tranches nécessaires
    // sans le mode : la session n'a pas de mode de facturation
    assert.equal((await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, openTime: false })).status, 200);
    const s = (await start(employee, 5, { billingMode: 'block' })).body;
    assert.equal(s.session.billingMode, null);
    assert.equal((await employee.patch(`/sessions/${s.id}`, { billingMode: 'hourly' })).status, 400);
    age(s.id, 20);
    assert.equal(await finish(employee, s.id), 5000);
    assert.equal((await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, openTime: true })).status, 200);
  });

  it('réservation « heure non définie » : pas d’heure de fin, table bloquée 2 h pour les autres, mode de facturation déduit au démarrage', async () => {
    const t0 = Date.now() + DAY;
    const open = await admin().post('/reservations', { tableId: 3, customerName: 'Alice', startAt: t0, durationMin: 30, openEnded: true, players: 2 });
    assert.equal(open.status, 201);
    const list = (await admin().get('/reservations')).body.items as any[];
    const r = list.find((x) => x.id === open.body.id);
    assert.deepEqual([r.openEnded, r.durationMin, r.endAt - r.startAt], [true, 120, 120 * 60_000]);
    // une autre réservation dans les 2 h est refusée, avec un message clair ; après 2 h, elle passe
    const clash = await admin().post('/reservations', { tableId: 3, customerName: 'Bob', startAt: t0 + 90 * 60_000, durationMin: 30 });
    assert.equal(clash.status, 409);
    assert.match(clash.body.error.message, /heure non définie/);
    assert.equal((await admin().post('/reservations', { tableId: 3, customerName: 'Bob', startAt: t0 + 120 * 60_000, durationMin: 30 })).status, 201);
    // modification : repasser à une durée fixe
    const up = await admin().put(`/reservations/${open.body.id}`, { tableId: 3, customerName: 'Alice', startAt: t0, durationMin: 60, openEnded: false, players: 2 });
    assert.equal(up.status, 200);
    assert.deepEqual((await admin().get('/reservations')).body.items.filter((x: any) => x.id === open.body.id).map((x: any) => [x.openEnded, x.durationMin]), [[false, 60]]);

    // démarrage depuis une réservation : 30 min → demi-heure ; 1 h ou heure non définie → tarif horaire
    const now = Date.now();
    const mk = async (tableId: number, body: object) => (await admin().post('/reservations', { tableId, customerName: 'Client', startAt: now + 5 * 60_000, players: 2, ...body })).body.id as number;
    const r30 = await mk(1, { durationMin: 30 });
    const r60 = await mk(2, { durationMin: 60 });
    const rOpen = await mk(4, { durationMin: 30, openEnded: true });
    for (const [tableId, resId, mode] of [[1, r30, 'block'], [2, r60, 'hourly'], [4, rOpen, 'hourly']] as const) {
      const s = await employee.post('/sessions/start', { tableId, reservationId: resId, playersCount: 2 });
      assert.equal(s.status, 201, `table ${tableId}`);
      assert.equal(s.body.session.billingMode, mode, `réservation de la table ${tableId}`);
      await employee.post(`/sessions/${s.body.id}/end`);
    }
    // les tables exposent l'heure non définie de la prochaine réservation
    const tables = (await admin().get('/tables')).body.tables as any[];
    assert.equal(tables.find((t) => t.id === 3).nextReservation.openEnded, false);
  });

  describe('ticket cuisine et ticket client', () => {
    let food: number, drink: number;
    before(async () => {
      const cats = (await admin().get('/catalog/categories')).body.categories as any[];
      food = (await admin().post('/catalog/products', { name: 'Burger T', categoryId: cats.find((c) => c.kind === 'food').id, salePrice: 10000 })).body.id;
      drink = (await admin().post('/catalog/products', { name: 'Coca T', categoryId: cats.find((c) => c.kind === 'drink').id, salePrice: 3000 })).body.id;
    });

    it('seulement les plats, sans prix, avec le lieu, l’heure et les remarques', async () => {
      const o = await employee.post('/orders', { loungeTableId: 4, customerName: 'Mme Rakoto', items: [{ productId: food, qty: 2, note: 'sans oignon' }, { productId: drink, qty: 3 }] });
      assert.equal(o.status, 201);
      const item = o.body.order.items.find((i: any) => i.name === 'Burger T');
      assert.equal(item.stream, 'food');
      assert.equal(o.body.order.items.find((i: any) => i.name === 'Coca T').stream, 'drink');
      const t = await employee.get(`/orders/${o.body.order.id}/kitchen-ticket`);
      assert.equal(t.status, 200);
      assert.deepEqual(t.body.items, [{ name: 'Burger T', qty: 2, note: 'sans oignon' }]);
      assert.equal(t.body.order.place, 'Table 4');
      assert.equal(t.body.order.customerName, 'Mme Rakoto');
      assert.equal(t.body.ticket.paperWidth, 80);
      assert.ok(!JSON.stringify(t.body).includes('10000'), 'aucun prix sur le ticket cuisine');
      assert.ok((await admin().get('/activity?action=order.kitchen_ticket')).body.items.length >= 1);
    });

    it('commande complétée : le ticket cuisine peut se limiter aux articles ajoutés', async () => {
      const o = await employee.post('/orders', { loungeTableId: 8, items: [{ productId: food, qty: 1 }] });
      const more = await employee.post(`/orders/${o.body.order.id}/items`, { items: [{ productId: food, qty: 2 }] });
      assert.equal(more.status, 200);
      const ids = (more.body.order.items as any[]).map((i) => i.id);
      assert.equal(ids.length, 2);
      const all = await employee.get(`/orders/${o.body.order.id}/kitchen-ticket`);
      assert.deepEqual(all.body.items.map((i: any) => i.qty), [1, 2]);
      const onlyNew = await employee.get(`/orders/${o.body.order.id}/kitchen-ticket?items=${ids[1]}`);
      assert.deepEqual(onlyNew.body.items.map((i: any) => i.qty), [2]);
      assert.equal((await employee.get(`/orders/${o.body.order.id}/kitchen-ticket?items=99999`)).status, 409);
    });

    it('commande sans plat ou annulée : refusée avec un message clair', async () => {
      const d = await employee.post('/orders', { loungeTableId: 5, items: [{ productId: drink, qty: 1 }] });
      const r = await employee.get(`/orders/${d.body.order.id}/kitchen-ticket`);
      assert.equal(r.status, 409);
      assert.equal(r.body.error.code, 'no_food');
      const f = await employee.post('/orders', { loungeTableId: 6, items: [{ productId: food, qty: 1 }] });
      await admin().post(`/orders/${f.body.order.id}/cancel`, { reason: 'erreur de saisie' });
      assert.equal((await employee.get(`/orders/${f.body.order.id}/kitchen-ticket`)).status, 409);
      assert.equal((await employee.get('/orders/99999/kitchen-ticket')).status, 404);
    });

    it('ticket client : celui qui prend la commande peut l’imprimer (avec le total), sans accès à la caisse', async () => {
      const o = await employee.post('/orders', { loungeTableId: 7, items: [{ productId: food, qty: 1 }, { productId: drink, qty: 1 }] });
      const inv = await employee.get(`/invoices/${o.body.order.invoiceId}/ticket`);
      assert.equal(inv.status, 200);
      assert.equal(inv.body.invoice.total, 13000);
      assert.equal((await employee.get('/cash/register')).status, 403);
      assert.equal((await cashier.get(`/invoices/${o.body.order.invoiceId}/ticket`)).status, 200);
    });
  });
});
