import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestEnv, type Client, type TestEnv } from './helpers';
import { getDb } from '../src/db/connection';

const CASH = 1;
const MVOLA = 2;
let keySeq = 0;
const key = () => `test-key-${Date.now()}-${++keySeq}`;

describe('Phase 2 — tables, sessions, tarifs, caisse, paiements', () => {
  let env: TestEnv;
  let cashier: Client;
  let employee: Client;
  const admin = () => env.admin;
  /** Vieillit une session de N minutes (simule le temps écoulé de façon déterministe). */
  const age = (sessionId: number, minutes: number) => getDb().prepare('UPDATE sessions SET started_at = started_at - ? WHERE id = ?').run(minutes * 60_000, sessionId);
  const start = async (c: Client, tableId: number, extra: object = {}) => c.post('/sessions/start', { tableId, playersCount: 2, ...extra });
  const planOf = async () => (await admin().get('/tariffs/plans')).body.plans.find((p: any) => p.isDefault);

  before(async () => {
    env = await startTestEnv();
    cashier = await env.userClient('caissier1', 'cashier');
    employee = await env.userClient('employe1', 'employee');
  });
  after(async () => env.close());

  it('liste les 5 tables disponibles, visibles par l’employé', async () => {
    const r = await employee.get('/tables');
    assert.equal(r.status, 200);
    assert.equal(r.body.tables.length, 5);
    assert.ok(r.body.tables.every((t: any) => t.status === 'available' && t.session === null));
  });

  it('interdit deux sessions simultanées sur une table (contrôle serveur + index unique en base)', async () => {
    const a = await start(employee, 1, { customerName: 'Rado' });
    assert.equal(a.status, 201);
    const b = await start(employee, 1);
    assert.equal(b.status, 409);
    assert.match(b.body.error.message, /déjà une session/);
    // courses simultanées sur la table 2 : une seule gagne
    const [x, y, z] = await Promise.all([start(employee, 2), start(employee, 2), start(admin(), 2)]);
    assert.deepEqual([x.status, y.status, z.status].sort(), [201, 409, 409]);
    // l'invariant tient aussi au niveau de la base, même si le code applicatif était contourné
    assert.throws(() => getDb().prepare("INSERT INTO sessions (table_id, status, started_at, pricing_snapshot) VALUES (1, 'active', ?, '{}')").run(Date.now()), /UNIQUE/);
    const t = await employee.get('/tables');
    assert.equal(t.body.tables.find((x: any) => x.id === 1).status, 'occupied');
    assert.equal(t.body.tables.find((x: any) => x.id === 1).session.customerName, 'Rado');
    // nettoyage
    for (const id of [a.body.id, [x, y, z].find((r) => r.status === 201)!.body.id]) await admin().post(`/sessions/${id}/cancel`, { reason: 'nettoyage du test' });
  });

  it('pause/reprise : le temps en pause n’est pas facturé', async () => {
    const s = (await start(employee, 3)).body;
    age(s.id, 20);
    assert.equal((await employee.post(`/sessions/${s.id}/pause`)).status, 200);
    assert.equal((await employee.post(`/sessions/${s.id}/pause`)).status, 409);
    getDb().prepare('UPDATE sessions SET paused_at = paused_at - ? WHERE id = ?').run(15 * 60_000, s.id); // 15 min de pause
    const resumed = (await employee.post(`/sessions/${s.id}/resume`)).body.session;
    assert.ok(resumed.pausedTotalMs >= 15 * 60_000 && resumed.pausedTotalMs < 15 * 60_000 + 5000);
    assert.ok(resumed.elapsedMs >= 5 * 60_000 && resumed.elapsedMs < 6 * 60_000, `elapsed ${resumed.elapsedMs}`); // 20 − 15 = 5 min
    assert.equal((await employee.post(`/sessions/${s.id}/resume`)).status, 409);
    await admin().post(`/sessions/${s.id}/cancel`, { reason: 'nettoyage du test' });
  });

  it('terminer une session : montant selon la grille, facture unique, pas de doublon', async () => {
    const s = (await start(employee, 1, { customerName: 'Hery' })).body;
    age(s.id, 29);
    const end = await employee.post(`/sessions/${s.id}/end`);
    assert.equal(end.status, 200);
    assert.equal(end.body.session.finalAmount, 5000); // ≤ 30 min
    const inv = end.body.invoice;
    assert.equal(inv.total, 5000);
    assert.equal(inv.status, 'open');
    assert.equal((await employee.post(`/sessions/${s.id}/end`)).status, 409); // pas de seconde clôture
    const n = getDb().prepare('SELECT COUNT(*) AS n FROM invoices WHERE session_id = ?').get(s.id) as { n: number };
    assert.equal(n.n, 1);
    const lines = getDb().prepare("SELECT COUNT(*) AS n FROM invoice_lines WHERE invoice_id = ? AND kind = 'billiard'").get(inv.id) as { n: number };
    assert.equal(lines.n, 1);
    // garantie au niveau de la base (défense en profondeur) : impossible d'ajouter une 2e ligne « Billard » ni une 2e facture pour la session
    assert.throws(() => getDb().prepare("INSERT INTO invoice_lines (invoice_id, kind, stream, label, qty, unit_price, total, business_date, created_at) VALUES (?, 'billiard', 'billiard', 'doublon', 1, 5000, 5000, '2026-01-01', 1)").run(inv.id), /UNIQUE/);
    assert.throws(() => getDb().prepare("INSERT INTO invoices (number, kind, session_id, issued_at) VALUES ('DOUBLON', 'session', ?, 1)").run(s.id), /UNIQUE/);
    // la table est libérée
    assert.equal((await start(employee, 1)).status, 201);
    const t = await employee.get('/tables');
    const sid = t.body.tables.find((x: any) => x.id === 1).session.id;
    age(sid, 31);
    const end2 = await employee.post(`/sessions/${sid}/end`);
    assert.equal(end2.body.session.finalAmount, 8000); // 31 min → tranche 1 h
  });

  it('une modification de tarif n’est jamais rétroactive et est historisée avec son auteur', async () => {
    const s = (await start(employee, 4)).body; // démarrée avec 5 000 / 8 000
    const plan = await planOf();
    assert.equal((await employee.put(`/tariffs/plans/${plan.id}`, { ...plan, tiers: [{ upTo: 30, price: 6000 }, { upTo: 60, price: 10000 }] })).status, 403);
    assert.equal((await cashier.put(`/tariffs/plans/${plan.id}`, { ...plan, tiers: [{ upTo: 30, price: 6000 }, { upTo: 60, price: 10000 }] })).status, 403);
    const upd = await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, tiers: [{ upTo: 30, price: 6000 }, { upTo: 60, price: 10000 }], reason: 'Hausse des prix' });
    assert.equal(upd.status, 200);
    age(s.id, 20);
    const end = await employee.post(`/sessions/${s.id}/end`);
    assert.equal(end.body.session.finalAmount, 5000, 'la session en cours garde la grille de son démarrage');
    const s2 = (await start(employee, 4)).body;
    age(s2.id, 20);
    assert.equal((await employee.post(`/sessions/${s2.id}/end`)).body.session.finalAmount, 6000, 'une nouvelle session applique le nouveau tarif');
    const hist = (await admin().get('/tariffs/history')).body;
    const h = hist.items.find((i: any) => i.action === 'update');
    assert.equal(h.username, 'gerant');
    assert.equal(h.reason, 'Hausse des prix');
    assert.equal(h.before.tiers[0].price, 5000);
    assert.equal(h.after.tiers[0].price, 6000);
    // retour aux tarifs d'origine pour les tests suivants
    await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, tiers: [{ upTo: 30, price: 5000 }, { upTo: 60, price: 8000 }] });
  });

  it('au-delà de la grille sans règle configurée : montant à valider, paiement bloqué jusqu’à validation par un responsable', async () => {
    await admin().post('/cash/register/open', { openingFloat: 20000 });
    const base = await planOf();
    await admin().put(`/tariffs/plans/${base.id}`, { ...base, repeatGrid: false, openTime: false }); // le tarif d'origine a le mode demi-heure / heure non définie : on le retire pour tester le cas « sans règle »
    const s = (await start(employee, 5)).body;
    age(s.id, 75);
    const end = await employee.post(`/sessions/${s.id}/end`);
    assert.equal(end.status, 200);
    assert.equal(end.body.needsReview, true);
    assert.equal(end.body.session.finalAmount, 8000); // provisoire = dernière tranche, jamais déduit
    const inv = end.body.invoice;
    const pay = await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 8000, idempotencyKey: key() });
    assert.equal(pay.status, 409);
    assert.equal(pay.body.error.code, 'amount_review_required');
    // l'employé ne peut pas valider ; le responsable le peut, avec motif
    assert.equal((await employee.post(`/sessions/${s.id}/validate-amount`, { amount: 12000, reason: 'Durée 1h15' })).status, 403);
    assert.equal((await admin().post(`/sessions/${s.id}/validate-amount`, { amount: 12000 })).status, 422);
    assert.equal((await admin().post(`/sessions/${s.id}/validate-amount`, { amount: 12000, reason: 'Durée 1h15 convenue avec le client' })).status, 200);
    const ok = await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 12000, tendered: 15000, idempotencyKey: key() });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.payment.changeGiven, 3000);
    assert.equal(ok.body.invoice.status, 'paid');

    // avec une règle « minutes supplémentaires » configurée, plus de validation nécessaire
    const plan = await planOf();
    await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, extraStepMinutes: 30, extraStepPrice: 3000 });
    const s2 = (await start(employee, 5)).body;
    age(s2.id, 75);
    const e2 = await employee.post(`/sessions/${s2.id}/end`);
    assert.equal(e2.body.needsReview, false);
    assert.equal(e2.body.session.finalAmount, 8000 + 3000); // 1 h + 1 palier de 30 min entamé
    await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, extraStepMinutes: null, extraStepPrice: null, repeatGrid: false, openTime: true }); // retour au tarif d'origine
  });

  it('paiements : partiel, solde, anti-surpaiement, anti-double paiement (clé d’idempotence)', async () => {
    const reg = await cashier.get('/cash/register');
    if (!reg.body.open) assert.equal((await cashier.post('/cash/register/open', { openingFloat: 10000 })).status, 201);
    const s = (await start(employee, 1)).body;
    age(s.id, 20);
    const inv = (await employee.post(`/sessions/${s.id}/end`)).body.invoice; // 6000? → grille d'origine : 5 000
    assert.equal(inv.total, 5000);

    const partialKey = key();
    const p1 = await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 2000, idempotencyKey: partialKey });
    assert.equal(p1.status, 201);
    assert.equal(p1.body.invoice.remaining, 3000);
    // renvoi identique (double clic / réseau) : aucun nouveau paiement
    const again = await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 2000, idempotencyKey: partialKey });
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.payment.id, p1.body.payment.id);
    assert.equal((await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 999, idempotencyKey: partialKey })).status, 409);
    assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?').get(inv.id) as { n: number }).n, 1);

    assert.equal((await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 3001, idempotencyKey: key() })).status, 409); // > reste dû
    assert.equal((await cashier.post('/payments', { invoiceId: inv.id, methodId: MVOLA, amount: 3000, idempotencyKey: key() })).status, 400); // référence obligatoire
    const p2 = await cashier.post('/payments', { invoiceId: inv.id, methodId: MVOLA, amount: 3000, reference: 'MV240101ABC', idempotencyKey: key() });
    assert.equal(p2.status, 201);
    assert.equal(p2.body.invoice.status, 'paid');
    assert.equal((await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 1, idempotencyKey: key() })).status, 409); // déjà soldée
    // un paiement simultané : un seul passe
    const s3 = (await start(employee, 2)).body;
    age(s3.id, 10);
    const inv3 = (await employee.post(`/sessions/${s3.id}/end`)).body.invoice;
    const k = key();
    const res = await Promise.all([1, 2, 3].map(() => cashier.post('/payments', { invoiceId: inv3.id, methodId: CASH, amount: 5000, idempotencyKey: k })));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 200, 201]);
    assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?').get(inv3.id) as { n: number }).n, 1);
  });

  it('annulation et remboursement : permissions, justification obligatoire, rien n’est supprimé', async () => {
    const s = (await start(employee, 3)).body;
    age(s.id, 10);
    const inv = (await employee.post(`/sessions/${s.id}/end`)).body.invoice;
    const pay = (await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 5000, idempotencyKey: key() })).body.payment;

    assert.equal((await cashier.post(`/payments/${pay.id}/void`, { reason: 'erreur de saisie' })).status, 403); // droit non accordé au caissier par défaut
    assert.equal((await employee.post(`/payments/${pay.id}/void`, { reason: 'erreur de saisie' })).status, 403);
    assert.equal((await admin().post(`/payments/${pay.id}/void`, {})).status, 422); // motif obligatoire
    assert.equal((await admin().post(`/payments/${pay.id}/void`, { reason: 'ok' })).status, 422); // trop court
    const v = await admin().post(`/payments/${pay.id}/void`, { reason: 'Erreur de saisie du caissier' });
    assert.equal(v.status, 200);
    assert.equal(v.body.invoice.status, 'open');
    assert.equal(v.body.invoice.paidAmount, 0);
    const list = (await admin().get(`/payments?q=${inv.number}`)).body.items;
    assert.equal(list.length, 1, 'le paiement annulé reste visible dans l’historique');
    assert.equal(list[0].status, 'voided');
    assert.equal(list[0].voidReason, 'Erreur de saisie du caissier');
    assert.equal(list[0].voidedBy, 'Gérant Test');
    assert.equal((await admin().post(`/payments/${pay.id}/void`, { reason: 'deuxième fois' })).status, 409);

    // repaiement puis remboursement partiel puis total
    const pay2 = (await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 5000, idempotencyKey: key() })).body.payment;
    assert.equal((await cashier.post(`/payments/${pay2.id}/refund`, { amount: 1000, reason: 'Geste commercial' })).status, 403);
    assert.equal((await admin().post(`/payments/${pay2.id}/refund`, { amount: 6000, reason: 'trop' })).status, 409);
    const r1 = await admin().post(`/payments/${pay2.id}/refund`, { amount: 1500, reason: 'Geste commercial' });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.invoice.paidAmount, 3500);
    assert.equal(r1.body.invoice.status, 'open'); // refait apparaître un reste dû
    assert.equal(r1.body.invoice.remaining, 1500);
    assert.equal((await admin().post(`/payments/${pay2.id}/void`, { reason: 'trop tard' })).status, 409); // déjà partiellement remboursé
    const all = (await admin().get(`/payments?q=${inv.number}`)).body.items;
    assert.equal(all.length, 3); // paiement annulé + paiement + remboursement : tout est conservé
    assert.ok(all.some((p: any) => p.kind === 'refund' && p.reason === 'Geste commercial'));
    // accorder le droit au caissier le rend effectif immédiatement après reconnexion
    const roles = (await admin().get('/roles')).body.roles;
    const role = roles.find((r: any) => r.key === 'cashier');
    await admin().patch(`/roles/${role.id}`, { permissions: [...role.permissions, 'payments.void'] });
    const cashier2 = env.newClient();
    await cashier2.login('caissier1', 'Test-Pass-2026');
    assert.equal((await cashier2.post(`/payments/${pay2.id}/void`, { reason: 'refus car remboursement' })).status, 409);
    await admin().patch(`/roles/${role.id}`, { permissions: role.permissions }); // retour à la config d'origine
  });

  it('remise : calculée côté serveur, arrondie, motif obligatoire, visible comme flux « remises »', async () => {
    const s = (await start(employee, 4)).body;
    age(s.id, 40);
    const inv = (await employee.post(`/sessions/${s.id}/end`)).body.invoice; // 8 000
    assert.equal((await cashier.post(`/invoices/${inv.id}/discount`, { kind: 'percent', value: 10, reason: 'Fidèle' })).status, 403);
    assert.equal((await admin().post(`/invoices/${inv.id}/discount`, { kind: 'percent', value: 10 })).status, 400); // motif manquant
    const d = await admin().post(`/invoices/${inv.id}/discount`, { kind: 'percent', value: 10, reason: 'Client fidèle' });
    assert.equal(d.status, 200);
    assert.equal(d.body.invoice.discountTotal, -800);
    assert.equal(d.body.invoice.total, 7200);
    assert.equal((await admin().post(`/invoices/${inv.id}/discount`, { kind: 'fixed', value: 99999, reason: 'trop' })).body.invoice.total, 0); // plafonné au reste, jamais négatif
  });

  it('caisse : fermeture avec solde théorique, écart obligatoirement expliqué, poste clôturé figé', async () => {
    // état propre : on ferme le poste ouvert, puis on en ouvre un nouveau avec un fond connu
    const open = (await admin().get('/cash/register')).body.open;
    if (open) await admin().post('/cash/register/close', { countedCash: open.totals.expectedCash });
    assert.equal((await cashier.post('/cash/register/open', { openingFloat: 10000, note: 'Fond du matin' })).status, 201);
    assert.equal((await cashier.post('/cash/register/open', { openingFloat: 1 })).status, 409); // un seul poste ouvert
    const s = (await start(employee, 1)).body;
    age(s.id, 10);
    const inv = (await employee.post(`/sessions/${s.id}/end`)).body.invoice; // 5 000
    const cashPay = (await cashier.post('/payments', { invoiceId: inv.id, methodId: CASH, amount: 3000, idempotencyKey: key() })).body.payment;
    await cashier.post('/payments', { invoiceId: inv.id, methodId: MVOLA, amount: 2000, reference: 'MV9999', idempotencyKey: key() });
    assert.equal((await cashier.post('/cash/movements', { kind: 'out', amount: 1000, reason: 'Achat de glaçons' })).status, 201);
    assert.equal((await cashier.post('/cash/movements', { kind: 'out', amount: 9_999_999, reason: 'trop' })).status, 409);

    const reg = (await cashier.get('/cash/register')).body.open;
    // théorique espèces = 10 000 + 3 000 − 1 000 = 12 000 (le mobile money ne compte pas dans le tiroir)
    assert.equal(reg.totals.expectedCash, 12000);
    assert.equal(reg.totals.totalCollected, 5000);

    assert.equal((await employee.post('/cash/register/close', { countedCash: 12000 })).status, 403);
    const noNote = await cashier.post('/cash/register/close', { countedCash: 11500 });
    assert.equal(noNote.status, 400); // écart de −500 non expliqué
    const closed = await cashier.post('/cash/register/close', { countedCash: 11500, note: 'Pièce manquante, rendu monnaie' });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.expectedCash, 12000);
    assert.equal(closed.body.difference, -500);

    // caisse fermée : plus d'encaissement
    const s2 = (await start(employee, 2)).body;
    age(s2.id, 10);
    const inv2 = (await employee.post(`/sessions/${s2.id}/end`)).body.invoice;
    const blocked = await cashier.post('/payments', { invoiceId: inv2.id, methodId: CASH, amount: 5000, idempotencyKey: key() });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'register_closed');
    // annuler un paiement d'un poste clôturé est interdit (on rembourse dans le poste courant)
    const v = await admin().post(`/payments/${cashPay.id}/void`, { reason: 'Tentative après clôture' });
    assert.equal(v.status, 409);
    assert.equal(v.body.error.code, 'register_closed_for_void');
    assert.equal((await admin().post('/cash/register/open', { openingFloat: 0 })).status, 201);
    assert.equal((await admin().post(`/payments/${cashPay.id}/refund`, { amount: 3000, reason: 'Remboursement client après clôture' })).status, 200);

    // historique des postes
    const hist = (await admin().get('/cash/registers')).body;
    const last = hist.items.find((r: any) => r.difference === -500);
    assert.equal(last.closingNote, 'Pièce manquante, rendu monnaie');
    assert.equal(last.closedBy, 'caissier1');
    assert.equal((await cashier.get('/cash/registers')).status, 403); // historique réservé (cash.history)
  });

  it('chiffre d’affaires, encaissements et reste dû sont distincts et issus de la base', async () => {
    const d = (await admin().get('/dashboard')).body;
    const sumLines = getDb().prepare("SELECT COALESCE(SUM(l.total),0) AS n FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.voided = 0 AND i.status <> 'void'").get() as { n: number };
    const net = getDb().prepare("SELECT COALESCE(SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END),0) AS n FROM payments WHERE status = 'valid'").get() as { n: number };
    assert.equal(d.finance.revenue.today, sumLines.n);
    assert.equal(d.finance.collected.today, net.n);
    assert.ok(d.finance.revenue.today > d.finance.collected.today, 'CA ≠ encaissements (reste dû)');
    assert.ok(d.finance.outstanding > 0);
    assert.ok(d.finance.byStream.today.billiard > 0);
    const series = (await admin().get('/dashboard/revenue?granularity=day')).body.series;
    assert.equal(series.length, 14);
    assert.equal(series.at(-1).billiard, d.finance.byStream.today.billiard);
    const weekly = (await admin().get('/dashboard/revenue?granularity=week')).body.series;
    assert.ok(weekly.length >= 11);
    // un employé voit l'activité mais PAS les chiffres financiers
    const e = (await employee.get('/dashboard')).body;
    assert.equal(e.finance, undefined);
    assert.equal(e.recentTransactions, undefined);
    assert.equal((await employee.get('/dashboard/revenue')).status, 403);
    assert.equal((await employee.get('/payments')).status, 403);
    assert.equal((await employee.get('/invoices')).status, 403);
  });

  it('droits : l’employé gère les sessions mais pas la caisse ; le caissier encaisse mais ne démarre pas de session', async () => {
    assert.equal((await cashier.post('/sessions/start', { tableId: 5, playersCount: 2 })).status, 403);
    assert.equal((await employee.post('/payments', { invoiceId: 1, methodId: CASH, amount: 100, idempotencyKey: key() })).status, 403);
    assert.equal((await cashier.get('/sessions')).status, 200); // consultation des sessions (historique)
    assert.equal((await employee.get('/sessions')).status, 403);
  });

  it('maintenance et annulation de session', async () => {
    assert.equal((await employee.post('/tables/5/maintenance', { maintenance: true })).status, 403);
    assert.equal((await admin().post('/tables/5/maintenance', { maintenance: true, note: 'Tapis à changer' })).status, 200);
    const blocked = await start(employee, 5);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /maintenance/);
    assert.equal((await employee.get('/tables')).body.tables.find((t: any) => t.id === 5).status, 'maintenance');
    await admin().post('/tables/5/maintenance', { maintenance: false });

    const s = (await start(employee, 5)).body;
    assert.equal((await admin().post('/tables/5/maintenance', { maintenance: true })).status, 409); // session en cours
    assert.equal((await employee.post(`/sessions/${s.id}/cancel`, { reason: 'erreur' })).status, 403);
    assert.equal((await admin().post(`/sessions/${s.id}/cancel`, {})).status, 422);
    assert.equal((await admin().post(`/sessions/${s.id}/cancel`, { reason: 'Démarrée par erreur' })).status, 200);
    assert.equal((await start(employee, 5)).status, 201); // table libérée
    const row = getDb().prepare('SELECT COUNT(*) AS n FROM invoices WHERE session_id = ?').get(s.id) as { n: number };
    assert.equal(row.n, 0, 'une session annulée ne génère aucune facture');
  });

  it('ticket de paiement : données complètes et historique des sessions filtrable', async () => {
    const inv = (await admin().get('/invoices?status=paid')).body.items[0];
    const t = (await cashier.get(`/invoices/${inv.id}/ticket`)).body;
    assert.equal(t.business.name, 'TF POOL');
    assert.equal(t.ticket.paperWidth, 80);
    assert.ok(t.invoice.lines.length >= 1);
    assert.ok(t.invoice.payments.every((p: any) => p.status === 'valid'));
    const hist = (await admin().get('/sessions?status=ended&limit=5')).body;
    assert.ok(hist.total >= 5);
    assert.ok(hist.items[0].invoice);
    const detail = (await admin().get(`/sessions/${hist.items[0].id}`)).body;
    assert.ok(detail.events.some((e: any) => e.type === 'start') && detail.events.some((e: any) => e.type === 'end'));
  });

  it('règle « répéter la grille » : 1 h 15 = 13 000, 1 h 40 = 16 000, 2 h 15 = 21 000 ; exclusive ; non rétroactive', async () => {
    const orig = await planOf();
    assert.equal(orig.openTime, true, 'le tarif d’origine est le mode demi-heure / heure non définie');
    assert.equal(orig.repeatGrid, false);
    assert.equal((await admin().put(`/tariffs/plans/${orig.id}`, { ...orig, openTime: false, repeatGrid: true })).status, 200); // le gérant choisit la grille répétée
    const plan = await planOf();
    const bill = async (minutes: number) => {
      const s = (await start(employee, 3)).body;
      age(s.id, minutes);
      const e = await employee.post(`/sessions/${s.id}/end`);
      assert.equal(e.body.needsReview, false, `${minutes} min : aucune validation nécessaire`);
      return e.body.session.finalAmount as number;
    };
    // (durées volontairement éloignées des bornes : les bornes exactes sont vérifiées dans pricing-repeat.test.ts)
    for (const [m, a] of [[20, 5000], [45, 8000], [75, 13000], [100, 16000], [135, 21000], [160, 24000], [200, 29000]] as const) assert.equal(await bill(m), a, `${m} min`);

    // une seule règle au-delà de la grille
    const both = await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, extraStepMinutes: 30, extraStepPrice: 3000 });
    assert.equal(both.status, 400);
    assert.match(both.body.error.message, /UNE seule règle/);

    // non rétroactif : une session démarrée AVEC la règle la garde, même si le gérant la retire ensuite
    const s = (await start(employee, 3)).body;
    age(s.id, 100);
    assert.equal((await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, repeatGrid: false })).status, 200);
    const kept = await employee.post(`/sessions/${s.id}/end`);
    assert.equal(kept.body.session.finalAmount, 16000);
    assert.equal(kept.body.needsReview, false);
    // une nouvelle session, sans règle, retombe sur « montant à valider »
    const s2 = (await start(employee, 3)).body;
    age(s2.id, 100);
    assert.equal((await employee.post(`/sessions/${s2.id}/end`)).body.needsReview, true);
    // et l'historique garde la trace du changement
    const h = (await admin().get('/tariffs/history')).body.items.find((i: any) => i.action === 'update' && i.after?.repeatGrid === false && i.before?.repeatGrid === true);
    assert.ok(h, 'changement de règle historisé');
    // retour au tarif d'origine (mode demi-heure / heure non définie)
    assert.equal((await admin().put(`/tariffs/plans/${plan.id}`, { ...plan, repeatGrid: false, openTime: true })).status, 200);
  });
});
