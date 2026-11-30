import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestEnv, type Client, type TestEnv } from './helpers';
import { getDb, tx } from '../src/db/connection';
import { getOrCreateTab } from '../src/modules/lounge/service';

describe('Tables clients (salon) — 12 tables pour rattacher les commandes', () => {
  let env: TestEnv;
  let employee: Client;
  before(async () => {
    env = await startTestEnv();
    employee = await env.userClient('employe1', 'employee');
  });
  after(async () => env.close());

  it('12 tables clients libres par défaut, distinctes des 5 billards', async () => {
    const r = await employee.get('/lounge-tables');
    assert.equal(r.status, 200);
    assert.equal(r.body.tables.length, 12);
    assert.ok(r.body.tables.every((t: any) => t.status === 'free' && t.tab === null));
    assert.deepEqual([r.body.tables[0].name, r.body.tables[11].name], ['Table 1', 'Table 12']);
    assert.equal((await employee.get('/tables')).body.tables.length, 5);
    const dash = (await env.admin.get('/dashboard')).body;
    assert.deepEqual(dash.loungeTables, { total: 12, occupied: 0 });
  });

  it('une table client a au plus une addition ouverte : réutilisée, jamais dupliquée', async () => {
    const admin = (await env.admin.get('/users')).body.users[0];
    const a = tx(() => getOrCreateTab(3, admin.id));
    const b = tx(() => getOrCreateTab(3, admin.id));
    assert.equal(a, b);
    assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM invoices WHERE lounge_table_id = 3 AND status = 'open'").get() as { n: number }).n, 1);
    const t = (await employee.get('/lounge-tables')).body.tables.find((x: any) => x.id === 3);
    assert.equal(t.status, 'occupied');
    assert.equal(t.tab.invoiceId, a);
  });

  it('configuration réservée au gérant ; ajout, renommage, désactivation protégée', async () => {
    assert.equal((await employee.post('/lounge-tables', { name: 'Terrasse 1' })).status, 403);
    assert.equal((await employee.get('/lounge-tables/config')).status, 403);
    const add = await env.admin.post('/lounge-tables', { name: 'Terrasse 1', seats: 6 });
    assert.equal(add.status, 201);
    assert.equal((await env.admin.post('/lounge-tables', { name: 'terrasse 1' })).status, 409); // nom unique (insensible à la casse)
    assert.equal((await env.admin.patch(`/lounge-tables/${add.body.id}`, { name: 'Terrasse A', seats: 8 })).status, 200);
    assert.equal((await env.admin.post('/lounge-tables/3/active', { active: false })).status, 409); // addition ouverte
    assert.equal((await env.admin.post(`/lounge-tables/${add.body.id}/active`, { active: false })).status, 200);
    assert.equal((await env.admin.get('/lounge-tables')).body.tables.length, 12); // la table retirée n'est plus au plan
    const act = (await env.admin.get('/activity?action=lounge.')).body;
    assert.ok(act.total >= 3);
  });
});
