import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { startTestEnv, type TestEnv, type Client } from './helpers';
import { config } from '../src/config';
import { getDb } from '../src/db/connection';
import { isBackupName, listBackups, verifyBackup } from '../src/modules/backup/service';

describe('Phase 6 — sauvegardes, temps réel, sécurité HTTP, intégrité', () => {
  let env: TestEnv;
  let employee: Client;
  let cashier: Client;
  const admin = () => env.admin;

  before(async () => {
    fs.rmSync(config.backupDir, { recursive: true, force: true });
    env = await startTestEnv();
    employee = await env.userClient('employe1', 'employee');
    cashier = await env.userClient('caissier1', 'cashier');
    await admin().post('/cash/register/open', { openingFloat: 10000 });
  });
  after(async () => env.close());

  it('sauvegarde manuelle : copie cohérente, vérifiée, listée et téléchargeable ; droits réservés', async () => {
    assert.equal((await employee.post('/backups/run')).status, 403);
    assert.equal((await cashier.get('/backups')).status, 403);
    // données à protéger
    const s = (await employee.post('/sessions/start', { tableId: 1, customerName: 'Test' })).body;
    getDb().prepare('UPDATE sessions SET started_at = started_at - ? WHERE id = ?').run(40 * 60_000, s.id);
    const inv = (await employee.post(`/sessions/${s.id}/end`)).body.invoice;
    await cashier.post('/payments', { invoiceId: inv.id, methodId: 1, amount: 8000, idempotencyKey: 'bk-key-0001' });

    const r = await admin().post('/backups/run');
    assert.equal(r.status, 201);
    assert.equal(r.body.status.ok, true);
    const name = r.body.status.file as string;
    assert.ok(isBackupName(name));
    const file = path.join(config.backupDir, name);
    assert.ok(fs.statSync(file).size > 50_000);
    assert.equal(verifyBackup(file).ok, true);
    assert.deepEqual(fs.readdirSync(config.backupDir).filter((f) => /-(wal|shm)$/.test(f)), [], 'sauvegarde autonome : aucun fichier annexe');
    // la copie contient bien les données (paiement inclus) et reste lisible indépendamment du serveur
    const copy = new Database(file, { readonly: true });
    assert.equal((copy.prepare('SELECT COUNT(*) AS n FROM payments').get() as { n: number }).n, 1);
    assert.equal((copy.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 3);
    copy.close();
    const list = (await admin().get('/backups')).body;
    assert.equal(list.files[0].name, name);
    assert.equal(list.status.ok, true);
    const dl = await fetch(`${env.baseUrl}/api/backups/${name}/download`, { headers: { cookie: admin().cookie } });
    assert.equal(dl.status, 200);
    assert.equal(Buffer.from(await dl.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3');
    // pas de traversée de répertoire
    assert.equal((await admin().get('/backups/..%2F..%2Fetc%2Fpasswd/download')).status, 400);
    assert.equal((await admin().get('/backups/tfpool-20200101-000000-manual.db/download')).status, 404);
    const act = (await admin().get('/activity?action=backup.')).body;
    assert.ok(act.items.some((i: any) => i.action === 'backup.done') && act.items.some((i: any) => i.action === 'backup.download'));
  });

  it('une sauvegarde corrompue est détectée ; la rotation garde les copies les plus récentes', async () => {
    fs.mkdirSync(config.backupDir, { recursive: true });
    const bad = path.join(config.backupDir, 'tfpool-20200101-000000-manual.db');
    fs.writeFileSync(bad, 'ceci n\'est pas une base de données');
    assert.equal(verifyBackup(bad).ok, false);
    fs.rmSync(bad);
    const s = (await admin().get('/settings')).body.settings.backup;
    await admin().put('/settings/backup', { ...s, keep: 3 });
    for (let i = 0; i < 5; i++) {
      await admin().post('/backups/run');
      await new Promise((r) => setTimeout(r, 1100)); // noms horodatés à la seconde
    }
    assert.equal(listBackups().length, 3);
    // dossier supplémentaire (disque externe) : copie vérifiée
    const extra = path.join(config.dataDir, 'copie-externe');
    fs.rmSync(extra, { recursive: true, force: true });
    await admin().put('/settings/backup', { ...s, keep: 5, extraDirectory: extra });
    const r = await admin().post('/backups/run');
    assert.equal(r.body.status.extraOk, true);
    assert.equal(listBackups(extra).length, 1);
    assert.match(r.body.status.message, /copie externe OK/);
    // chemin relatif refusé dès la saisie des paramètres
    assert.equal((await admin().put('/settings/backup', { ...s, keep: 5, extraDirectory: 'dossier/relatif' })).status, 422);
    // dossier externe inutilisable (le serveur ne doit JAMAIS se bloquer) : la sauvegarde locale réussit mais l'alerte est claire
    const t0 = Date.now();
    await admin().put('/settings/backup', { ...s, keep: 5, extraDirectory: '/proc/interdit/tfpool' });
    const r2 = await admin().post('/backups/run');
    assert.equal(r2.body.status.ok, false);
    assert.match(r2.body.status.message, /copie externe impossible/);
    assert.ok(Date.now() - t0 < 3000, 'aucun blocage');
    await admin().put('/settings/backup', { ...s, keep: 5, extraDirectory: '/inexistant-parent/sauvegardes' });
    assert.match((await admin().post('/backups/run')).body.status.message, /dossier parent introuvable/);
  });

  it('temps réel (SSE) : un changement est notifié aux postes connectés, sans fuite de données', async () => {
    const res = await fetch(`${env.baseUrl}/api/stream`, { headers: { cookie: employee.cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type')!, /text\/event-stream/);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    void (async () => { for (;;) { const r = await reader.read().catch(() => ({ done: true, value: undefined })); if (r.done) break; buf += dec.decode(r.value); } })();
    const read = async (until: RegExp, ms = 4000) => { const t0 = Date.now(); while (!until.test(buf) && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 40)); return until.test(buf); };
    assert.ok(await read(/event: hello/));
    await admin().post('/tables/5/maintenance', { maintenance: true, note: 'test temps réel' });
    assert.ok(await read(/event: change[\s\S]*"tables"/), 'événement « tables » reçu');
    assert.ok(!/test temps réel/.test(buf), 'seuls des noms de rubriques circulent, jamais les données');
    await reader.cancel();
    // sans connexion : refusé
    assert.equal((await fetch(`${env.baseUrl}/api/stream`)).status, 401);
  });

  it('en-têtes de sécurité, erreurs JSON propres, entrées invalides refusées', async () => {
    const r = await fetch(`${env.baseUrl}/api/health`);
    assert.match(r.headers.get('content-security-policy')!, /default-src 'self'/);
    assert.match(r.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-powered-by'), null);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    const bad = await fetch(`${env.baseUrl}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tf-client': '1' }, body: '{pas du json' });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as any).error.code, "bad_json");
    assert.equal((await admin().get('/inexistant')).status, 404);
    assert.equal((await admin().get('/sessions/abc')).status, 400);
    assert.equal((await admin().post('/payments', { invoiceId: 'x', methodId: 1, amount: -5, idempotencyKey: 'k' })).status, 422);
    // un montant décimal n'entre jamais dans la caisse (Ariary entiers)
    assert.equal((await cashier.post('/payments', { invoiceId: 1, methodId: 1, amount: 100.5, idempotencyKey: 'dec-key-0001' })).status, 422);
    // anti-CSRF : un X-Forwarded-Host forgé n'est pas cru hors tunnel déclaré (TFPOOL_TRUST_PROXY) ; l'hôte réel fait foi
    const csrf = (headers: Record<string, string>) => fetch(`${env.baseUrl}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tf-client': '1', ...headers }, body: JSON.stringify({ username: 'nobody', password: 'x' }) });
    assert.equal((await csrf({ origin: 'https://evil.example', 'x-forwarded-host': 'evil.example' })).status, 403);
    assert.notEqual((await csrf({ origin: env.baseUrl })).status, 403, 'même origine : jamais bloquée par la garde CSRF');
    // jeton de session falsifié
    const forged = env.newClient();
    forged.cookie = 'tfpool_sid=' + 'A'.repeat(43);
    assert.equal((await forged.get('/auth/me')).status, 401);
  });

  it('intégrité globale : contraintes étrangères, intégrité SQLite, stock et factures cohérents', async () => {
    const db = getDb();
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.equal((await admin().get('/stock/verify')).body.ok, true);
    // toute facture « soldée » est bien couverte par ses paiements nets ; aucune facture ouverte n'est sur-payée
    const bad = db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE (status = 'paid' AND paid_amount < total) OR paid_amount > total").get() as { n: number };
    assert.equal(bad.n, 0);
    // le total d'une facture = somme de ses lignes actives
    const drift = db.prepare(`SELECT COUNT(*) AS n FROM invoices i WHERE i.status <> 'void' AND i.total <> MAX(0, COALESCE((SELECT SUM(total) FROM invoice_lines l WHERE l.invoice_id = i.id AND l.voided = 0),0))`).get() as { n: number };
    assert.equal(drift.n, 0);
  });
});
