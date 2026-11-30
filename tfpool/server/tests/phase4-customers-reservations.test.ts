import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestEnv, type Client, type TestEnv } from './helpers';
import { getDb } from '../src/db/connection';

let seq = 0;
const key = () => `p4-key-${Date.now()}-${++seq}`;
const MIN = 60_000;

describe('Phase 4 — fidélité, clients, réservations', () => {
  let env: TestEnv;
  let cashier: Client;
  let employee: Client;
  const admin = () => env.admin;
  const age = (id: number, m: number) => getDb().prepare('UPDATE sessions SET started_at = started_at - ? WHERE id = ?').run(m * MIN, id);
  const points = (cid: number) => (getDb().prepare('SELECT loyalty_points FROM customers WHERE id = ?').get(cid) as { loyalty_points: number }).loyalty_points;
  /** Session de billard d'un client, terminée à 8 000 Ar (40 min) ; renvoie la facture. */
  async function playedInvoice(customerId: number, table: number) {
    const s = (await employee.post('/sessions/start', { tableId: table, customerId })).body;
    age(s.id, 40);
    return (await employee.post(`/sessions/${s.id}/end`)).body.invoice;
  }

  before(async () => {
    env = await startTestEnv();
    cashier = await env.userClient('caissier1', 'cashier');
    employee = await env.userClient('employe1', 'employee');
    await admin().post('/cash/register/open', { openingFloat: 0 });
  });
  after(async () => env.close());

  it('clients : doublon de téléphone refusé, recherche, fiche avec statistiques ; dépenses masquées aux rôles non financiers', async () => {
    const a = await employee.post('/customers', { name: 'Rado', phone: '034 12 345 67' });
    assert.equal(a.status, 201);
    assert.equal((await employee.post('/customers', { name: 'Autre', phone: '0341234567' })).status, 409); // même numéro malgré les espaces
    const rado = a.body.id;
    assert.equal((await employee.get('/customers?q=0341234')).body.items.length, 1);
    const inv = await playedInvoice(rado, 1);
    await cashier.post('/payments', { invoiceId: inv.id, methodId: 1, amount: 8000, idempotencyKey: key() });
    const d = (await cashier.get(`/customers/${rado}`)).body;
    assert.equal(d.stats.sessions, 1);
    assert.equal(d.stats.visits, 1);
    assert.equal(d.stats.spent, 8000);
    assert.equal(d.invoices.length, 1);
    const e = (await employee.get(`/customers/${rado}`)).body;
    assert.equal(e.stats.spent, null, 'l’employé ne voit pas les dépenses');
    assert.equal(e.invoices, undefined);
    assert.equal((await employee.get('/customers/top?by=spent')).status, 403);
    assert.equal((await employee.get('/customers/top?by=visits')).status, 200);
    assert.equal((await cashier.get('/customers/top?by=spent')).body.items[0].name, 'Rado');
    const list = (await admin().get('/customers?stats=true')).body.items[0];
    assert.equal(list.visits, 1);
    assert.equal(list.spent, 8000);
  });

  it('fidélité désactivée par défaut : aucun point sans configuration du gérant', async () => {
    const c = (await employee.post('/customers', { name: 'Hery' })).body.id;
    const inv = await playedInvoice(c, 2);
    await cashier.post('/payments', { invoiceId: inv.id, methodId: 1, amount: 8000, idempotencyKey: key() });
    assert.equal(points(c), 0);
    assert.equal((await admin().get('/loyalty/rewards')).body.settings.enabled, false);
  });

  it('points gagnés à la facture soldée, retirés si le paiement est annulé, sans doublon', async () => {
    assert.equal((await admin().put('/settings/loyalty', { enabled: true, spendPerPoint: 1000 })).status, 200);
    const c = (await employee.post('/customers', { name: 'Fanja' })).body.id;
    const inv = await playedInvoice(c, 3); // 8 000 Ar
    const p1 = (await cashier.post('/payments', { invoiceId: inv.id, methodId: 1, amount: 3000, idempotencyKey: key() })).body.payment;
    assert.equal(points(c), 0, 'pas de points tant que la facture n’est pas soldée');
    const p2 = (await cashier.post('/payments', { invoiceId: inv.id, methodId: 1, amount: 5000, idempotencyKey: key() })).body.payment;
    assert.equal(points(c), 8);
    // annulation du dernier paiement ⇒ facture de nouveau ouverte ⇒ points retirés ; repaiement ⇒ points rendus une seule fois
    assert.equal((await admin().post(`/payments/${p2.id}/void`, { reason: 'Erreur de caisse' })).status, 200);
    assert.equal(points(c), 0);
    assert.equal((await cashier.post('/payments', { invoiceId: inv.id, methodId: 1, amount: 5000, idempotencyKey: key() })).status, 201);
    assert.equal(points(c), 8);
    const ledger = (await admin().get(`/customers/${c}`)).body.ledger;
    assert.deepEqual(ledger.map((l: any) => l.kind).reverse(), ['earn', 'reversal', 'earn']);
    assert.equal(ledger.reduce((a: number, l: any) => a + l.points, 0), 8);
    void p1;
    // un remboursement après coup retire aussi les points
    const pay = (await admin().get(`/payments?q=${inv.number}&status=valid`)).body.items.find((p: any) => p.amount === 5000);
    await admin().post(`/payments/${pay.id}/refund`, { amount: 1000, reason: 'Geste commercial' });
    assert.equal(points(c), 0);
  });

  it('récompenses : droit requis, points suffisants, remise appliquée, points restitués si la remise est retirée', async () => {
    const rw = await admin().post('/loyalty/rewards', { name: '30 min offertes', pointsCost: 5, discountKind: 'fixed', value: 5000 });
    assert.equal(rw.status, 201);
    assert.equal((await employee.post('/loyalty/rewards', { name: 'x', pointsCost: 1, discountKind: 'fixed', value: 1 })).status, 403);
    const c = (await employee.post('/customers', { name: 'Tsiory' })).body.id;
    await admin().post(`/loyalty/customers/${c}/adjust`, { points: 12, note: 'Bonus de bienvenue' });
    assert.equal(points(c), 12);
    assert.equal((await admin().post(`/loyalty/customers/${c}/adjust`, { points: -50, note: 'trop' })).status, 409);
    const inv = await playedInvoice(c, 4); // 8 000
    assert.equal((await cashier.post('/loyalty/redeem', { customerId: c, rewardId: rw.body.id, invoiceId: inv.id })).status, 403); // droit « remise » requis
    const r = await admin().post('/loyalty/redeem', { customerId: c, rewardId: rw.body.id, invoiceId: inv.id });
    assert.equal(r.status, 200);
    assert.equal(points(c), 7);
    const after = (await admin().get(`/invoices/${inv.id}`)).body.invoice;
    assert.equal(after.total, 3000);
    assert.equal(after.discountTotal, -5000);
    assert.equal((await admin().post('/loyalty/redeem', { customerId: c, rewardId: rw.body.id, invoiceId: inv.id })).status, 409); // déjà appliquée
    // retrait de la remise ⇒ points rendus
    const line = after.lines.find((l: any) => l.kind === 'discount');
    const del = await admin().req('DELETE', `/invoices/${inv.id}/lines/${line.id}?reason=Remise%20retir%C3%A9e%20par%20erreur`);
    assert.equal(del.status, 200);
    assert.equal(points(c), 12);
    assert.equal((await admin().get(`/invoices/${inv.id}`)).body.invoice.total, 8000);
    // points insuffisants
    const poor = (await employee.post('/customers', { name: 'Pauvre' })).body.id;
    const inv2 = await playedInvoice(poor, 5);
    assert.equal((await admin().post('/loyalty/redeem', { customerId: poor, rewardId: rw.body.id, invoiceId: inv2.id })).status, 409);
  });

  it('réservations : aucun chevauchement sur une table, créneaux adjacents autorisés, annulation libère le créneau', async () => {
    const t0 = Date.now() + 3 * 60 * MIN;
    const base = { tableId: 2, customerName: 'Mamy', phone: '032 00 000 00', startAt: t0, durationMin: 60, players: 4 };
    const r1 = await employee.post('/reservations', base);
    assert.equal(r1.status, 201);
    const overlap = await employee.post('/reservations', { ...base, customerName: 'Lova', startAt: t0 + 30 * MIN });
    assert.equal(overlap.status, 409);
    assert.equal(overlap.body.error.code, 'reservation_conflict');
    assert.match(overlap.body.error.message, /déjà réservée/);
    assert.equal((await employee.post('/reservations', { ...base, customerName: 'Lova', startAt: t0 - 30 * MIN })).status, 409); // chevauche par l'avant
    assert.equal((await employee.post('/reservations', { ...base, customerName: 'Toky', startAt: t0 + 60 * MIN })).status, 201); // créneau adjacent : OK
    assert.equal((await employee.post('/reservations', { ...base, customerName: 'Autre table', tableId: 3 })).status, 201); // autre table : OK
    assert.equal((await employee.post('/reservations', { ...base, startAt: Date.now() - 3 * 60 * MIN })).status, 400); // passé
    const av = (await employee.get(`/reservations/availability?tableId=2&startAt=${t0 + 10 * MIN}&durationMin=30`)).body;
    assert.equal(av.free, false);
    assert.equal(av.conflicts[0].customerName, 'Mamy');
    // annulation : motif obligatoire, puis le créneau se libère
    assert.equal((await employee.post(`/reservations/${r1.body.id}/status`, { status: 'cancelled' })).status, 400);
    assert.equal((await employee.post(`/reservations/${r1.body.id}/status`, { status: 'cancelled', reason: 'Client absent' })).status, 200);
    assert.equal((await employee.post('/reservations', { ...base, customerName: 'Nirina' })).status, 201);
    assert.equal((await employee.post(`/reservations/${r1.body.id}/status`, { status: 'confirmed' })).status, 409); // annulée = définitive
    // modification : un créneau ne peut pas être déplacé sur un autre
    const list = (await employee.get('/reservations?status=open&tableId=2')).body.items;
    const toky = list.find((r: any) => r.customerName === 'Toky');
    const nir = list.find((r: any) => r.customerName === 'Nirina');
    assert.equal((await employee.put(`/reservations/${toky.id}`, { ...base, customerName: 'Toky', startAt: nir.startAt + 30 * MIN })).status, 409);
    assert.equal((await employee.put(`/reservations/${toky.id}`, { ...base, customerName: 'Toky', startAt: toky.startAt, durationMin: 90 })).status, 200); // se chevauche lui-même : autorisé
    assert.equal((await cashier.post('/reservations', base)).status, 403); // le caissier consulte seulement
    assert.equal((await cashier.get('/reservations')).status, 200);
  });

  it('réservation imminente : la table passe en « Réservée », démarrage lié à la réservation, puis « Terminée »', async () => {
    const soon = Date.now() + 20 * MIN; // dans la fenêtre de rétention (30 min)
    const r = await employee.post('/reservations', { tableId: 4, customerName: 'Joueur VIP', startAt: soon, durationMin: 60, players: 2 });
    assert.equal(r.status, 201);
    const t = (await employee.get('/tables')).body.tables.find((x: any) => x.id === 4);
    assert.equal(t.status, 'reserved');
    assert.equal(t.nextReservation.customerName, 'Joueur VIP');
    assert.equal((await admin().get('/dashboard')).body.tables.reserved, 1);
    const blocked = await employee.post('/sessions/start', { tableId: 4 });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'table_reserved');
    const s = await employee.post('/sessions/start', { tableId: 4, reservationId: r.body.id });
    assert.equal(s.status, 201);
    assert.equal(s.body.session.customerName, 'Joueur VIP');
    assert.equal((await employee.get('/reservations?status=in_progress')).body.items.length, 1);
    age(s.body.id, 10);
    await employee.post(`/sessions/${s.body.id}/end`);
    assert.equal((await employee.get(`/reservations?q=VIP`)).body.items[0].status, 'done');
  });

  it('employés et rôles : un rôle personnalisé donne exactement les droits choisis (appliqués côté serveur)', async () => {
    const perms = (await admin().get('/roles/permissions')).body.permissions;
    assert.ok(perms.length > 30);
    const role = await admin().post('/roles', { name: 'Barman', description: 'Commandes et stock', permissions: ['orders.view', 'orders.manage', 'products.view', 'stock.view'] });
    assert.equal(role.status, 201);
    const u = await admin().post('/users', { username: 'barman1', displayName: 'Barman', roleId: role.body.id, password: 'Barman-Pass-2026', mustChangePassword: false });
    assert.equal(u.status, 201);
    const c = env.newClient();
    assert.equal((await c.login('barman1', 'Barman-Pass-2026')).status, 200);
    assert.equal((await c.get('/orders')).status, 200);
    assert.equal((await c.get('/stock/overview')).status, 200);
    assert.equal((await c.post('/stock/movements', { productId: 1, type: 'loss', qty: 1 })).status, 403);
    assert.equal((await c.get('/tables')).status, 403);
    assert.equal((await c.get('/payments')).status, 403);
    // le gérant ajoute un droit : il s'applique après reconnexion (sessions de ce rôle révoquées)
    await admin().patch(`/roles/${role.body.id}`, { permissions: ['orders.view', 'tables.view'] });
    const c2 = env.newClient();
    await c2.login('barman1', 'Barman-Pass-2026');
    assert.equal((await c2.get('/tables')).status, 200);
    assert.equal((await c2.get('/orders')).status, 200);
    assert.equal((await c2.post('/orders', { items: [{ productId: 1, qty: 1 }] })).status, 403); // orders.manage retiré
    // mot de passe temporaire imposé : tant qu'il n'est pas changé, l'accès est bloqué
    const u2 = await admin().post('/users', { username: 'nouveau1', displayName: 'Nouveau', roleId: role.body.id, password: 'Temporaire-2026', mustChangePassword: true });
    assert.equal(u2.status, 201);
    const c3 = env.newClient();
    await c3.login('nouveau1', 'Temporaire-2026');
    const blocked = await c3.get('/tables');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'password_change_required');
    assert.equal((await c3.post('/auth/change-password', { currentPassword: 'Temporaire-2026', newPassword: 'Definitif-2026-ok' })).status, 200);
    const c4 = env.newClient();
    await c4.login('nouveau1', 'Definitif-2026-ok');
    assert.equal((await c4.get('/tables')).status, 200);
  });
});
