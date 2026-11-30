import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestEnv, TEST_PASSWORD, type TestEnv } from './helpers';
import { getDb } from '../src/db/connection';

describe('Phase 1 — authentification, rôles, permissions, journal', () => {
  let env: TestEnv;
  before(async () => {
    env = await startTestEnv();
  });
  after(async () => env.close());

  it('le premier lancement ne crée aucun mot de passe par défaut et ne peut être rejoué', async () => {
    const c = env.newClient();
    const info = await c.get('/auth/public-info');
    assert.equal(info.body.needsSetup, false); // déjà fait par startTestEnv
    const again = await c.post('/auth/setup', { username: 'hacker', displayName: 'X', password: 'Whatever-123' });
    assert.equal(again.status, 409);
    const defaults = await c.login('admin', 'admin');
    assert.equal(defaults.status, 401);
  });

  it('refuse les mots de passe faibles et valide les entrées (zod, en français)', async () => {
    const r = await env.admin.post('/users', { username: 'a', displayName: '', roleId: 1, password: 'x' });
    assert.equal(r.status, 422);
    assert.match(r.body.error.message, /Identifiant|obligatoire/);
    const roles = (await env.admin.get('/roles')).body.roles as { id: number; key: string }[];
    const emp = roles.find((x) => x.key === 'employee')!;
    const weak = await env.admin.post('/users', { username: 'marie', displayName: 'Marie', roleId: emp.id, password: 'password' });
    assert.equal(weak.status, 400);
  });

  it('connexion / me / déconnexion, avec historique et journal', async () => {
    const c = env.newClient();
    assert.equal((await c.get('/auth/me')).status, 401);
    assert.equal((await c.login('GERANT', TEST_PASSWORD)).status, 200); // insensible à la casse
    const me = await c.get('/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.roleKey, 'admin');
    assert.equal(me.body.business.name, 'TF POOL');
    assert.equal((await c.post('/auth/logout')).status, 200);
    assert.equal((await c.get('/auth/me')).status, 401);

    const logins = await env.admin.get('/activity/logins');
    assert.ok(logins.body.items.some((i: any) => i.event === 'login' && i.success));
    assert.ok(logins.body.items.some((i: any) => i.event === 'logout'));
    const act = await env.admin.get('/activity?action=auth.');
    assert.ok(act.body.total >= 2);
  });

  it('verrouille le compte après 5 échecs puis refuse même le bon mot de passe', async () => {
    await env.userClient('lock.test', 'employee');
    const c = env.newClient();
    for (let i = 0; i < 5; i++) assert.equal((await c.login('lock.test', 'mauvais-mdp-' + i)).status, 401);
    const locked = await c.login('lock.test', TEST_PASSWORD);
    assert.equal(locked.status, 429);
    const failed = getDb().prepare("SELECT COUNT(*) AS n FROM login_history WHERE username = 'lock.test' AND success = 0").get() as { n: number };
    assert.ok(failed.n >= 6);
  });

  it('contrôle les permissions CÔTÉ SERVEUR (un employé ne voit ni les comptes, ni le journal, ni les paramètres)', async () => {
    const emp = await env.userClient('employe1', 'employee');
    assert.equal((await emp.get('/users')).status, 403);
    assert.equal((await emp.get('/activity')).status, 403);
    assert.equal((await emp.get('/settings')).status, 403);
    assert.equal((await emp.put('/settings/business', { name: 'PIRATE' })).status, 403);
    assert.equal((await emp.post('/users', { username: 'x1', displayName: 'x', roleId: 1, password: 'Abcdefg-123' })).status, 403);
    // le fil d'activité du tableau de bord reste accessible mais masque les opérations de caisse
    assert.equal((await emp.get('/activity/recent')).status, 200);
  });

  it('protège contre le CSRF : écriture refusée sans en-tête de sécurité ou avec une autre origine', async () => {
    const noHeader = await fetch(env.baseUrl + '/api/auth/logout', { method: 'POST', headers: { cookie: env.admin.cookie } });
    assert.equal(noHeader.status, 403);
    const badOrigin = await env.admin.req('POST', '/auth/change-password', { currentPassword: 'x', newPassword: 'y' }, { origin: 'https://evil.example' });
    assert.equal(badOrigin.status, 403);
  });

  it('gère les rôles : permissions configurables, rôle admin verrouillé, dernier admin protégé', async () => {
    const roles = (await env.admin.get('/roles')).body.roles as { id: number; key: string; permissions: string[] }[];
    const cashier = roles.find((r) => r.key === 'cashier')!;
    assert.ok(!cashier.permissions.includes('payments.refund'));
    const upd = await env.admin.patch(`/roles/${cashier.id}`, { permissions: [...cashier.permissions, 'payments.refund'] });
    assert.equal(upd.status, 200);
    const admin = roles.find((r) => r.key === 'admin')!;
    assert.equal((await env.admin.patch(`/roles/${admin.id}`, { permissions: [] })).status, 409);
    assert.equal((await env.admin.patch('/roles/' + cashier.id, { permissions: ['inexistante.perm'] })).status, 422);

    const users = (await env.admin.get('/users')).body.users as { id: number; username: string }[];
    const me = users.find((u) => u.username === 'gerant')!;
    assert.equal((await env.admin.patch(`/users/${me.id}`, { isActive: false })).status, 409);
    const emp = roles.find((r) => r.key === 'employee')!;
    assert.equal((await env.admin.patch(`/users/${me.id}`, { roleId: emp.id })).status, 409); // dernier admin
  });

  it('désactiver un compte révoque immédiatement ses sessions', async () => {
    const c = await env.userClient('temp.user', 'employee');
    assert.equal((await c.get('/auth/me')).status, 200);
    const users = (await env.admin.get('/users')).body.users as { id: number; username: string }[];
    const u = users.find((x) => x.username === 'temp.user')!;
    assert.equal((await env.admin.patch(`/users/${u.id}`, { isActive: false })).status, 200);
    assert.equal((await c.get('/auth/me')).status, 401);
    assert.equal((await env.newClient().login('temp.user', TEST_PASSWORD)).status, 403);
  });

  it('paramètres : valeurs par défaut sûres, modification journalisée avec avant/après', async () => {
    const s = (await env.admin.get('/settings')).body.settings;
    assert.equal(s.business.name, 'TF POOL');
    assert.equal(s.business.currency, 'Ar');
    assert.equal(s.loyalty.enabled, false);
    assert.deepEqual(s.hours.days[0], { closed: false, open: '', close: '' }); // aucun horaire inventé
    const bad = await env.admin.put('/settings/cash', { allowPartialPayment: 'oui' });
    assert.equal(bad.status, 422);
    const ok = await env.admin.put('/settings/business', { ...s.business, address: 'Antananarivo' });
    assert.equal(ok.status, 200);
    const act = await env.admin.get('/activity?action=settings.');
    assert.equal(act.body.items[0].detail.address.to, 'Antananarivo');
  });

  it('la base contient la configuration initiale attendue : 5 billards, 12 tables clients, tarifs 30 min / 1 h, moyens de paiement', () => {
    const db = getDb();
    const tables = db.prepare('SELECT name FROM billiard_tables ORDER BY position').all() as { name: string }[];
    assert.deepEqual(tables.map((t) => t.name), ['Billard 1', 'Billard 2', 'Billard 3', 'Billard 4', 'Billard 5']);
    const lounge = db.prepare('SELECT name FROM lounge_tables ORDER BY position').all() as { name: string }[];
    assert.equal(lounge.length, 12); // 12 tables clients (salon) pour les commandes
    assert.deepEqual([lounge[0]!.name, lounge[11]!.name], ['Table 1', 'Table 12']);
    const plan = db.prepare('SELECT tiers, extra_step_price FROM tariff_plans WHERE is_default = 1').get() as { tiers: string; extra_step_price: number | null };
    assert.deepEqual(JSON.parse(plan.tiers), [{ upTo: 30, price: 5000 }, { upTo: 60, price: 8000 }]);
    assert.equal(plan.extra_step_price, null); // aucun tarif au-delà d'1 h inventé
    const clients = db.prepare('SELECT COUNT(*) AS n FROM customers').get() as { n: number };
    assert.equal(clients.n, 0); // aucune donnée factice
    const methods = db.prepare('SELECT key FROM payment_methods ORDER BY position').all() as { key: string }[];
    assert.deepEqual(methods.map((m) => m.key), ['cash', 'mvola', 'orange_money', 'airtel_money']);
  });
});
