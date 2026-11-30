import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { startTestEnv, type Client, type TestEnv } from './helpers';
import { getDb } from '../src/db/connection';
import { bracketOrder, buildRoundRobin, buildSingleElimination, eliminationRank, singleEliminationRounds } from '../../shared/bracket';

let seq = 0;
const key = () => `p5-key-${Date.now()}-${++seq}`;

describe('Tableaux de compétition (algorithmes)', () => {
  it('élimination directe : byes pour les meilleures têtes de série, chaque joueur exactement une fois au 1er tour', () => {
    for (let n = 2; n <= 33; n++) {
      const m = buildSingleElimination(n);
      const size = 2 ** singleEliminationRounds(n);
      const r1 = m.filter((x) => x.round === 1);
      assert.equal(r1.length, size / 2, `n=${n}`);
      assert.equal(r1.filter((x) => x.bye).length, size - n, `byes n=${n}`);
      const seen = r1.flatMap((x) => [x.a, x.b]).filter((x) => x != null) as number[];
      assert.deepEqual([...seen].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i), `joueurs n=${n}`);
      assert.ok(r1.every((x) => !(x.a == null && x.b == null)), 'jamais deux exemptés face à face');
      // les têtes de série 1..byes sont celles qui sont exemptées
      const exempt = r1.filter((x) => x.bye).map((x) => (x.a ?? x.b)!).sort((a, b) => a - b);
      assert.deepEqual(exempt, Array.from({ length: size - n }, (_, i) => i), `exemptés = meilleures têtes de série (n=${n})`);
      assert.equal(m.length, size - 1);
    }
    assert.deepEqual(bracketOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]); // 1 et 2 ne se rencontrent qu'en finale
  });

  it('championnat : chacun rencontre chacun une fois, jamais deux matchs dans la même journée', () => {
    for (let n = 2; n <= 12; n++) {
      const m = buildRoundRobin(n);
      assert.equal(m.length, (n * (n - 1)) / 2, `n=${n}`);
      const pairs = new Set(m.map((x) => [x.a, x.b].sort().join('-')));
      assert.equal(pairs.size, m.length);
      const byRound = new Map<number, number[]>();
      for (const x of m) byRound.set(x.round, [...(byRound.get(x.round) ?? []), x.a, x.b]);
      for (const [, ps] of byRound) assert.equal(new Set(ps).size, ps.length);
    }
    assert.equal(eliminationRank(1, 4), 9); // éliminé au 1er tour d'un tableau à 16
    assert.equal(eliminationRank(4, 4), 2); // perdant de la finale
    assert.equal(eliminationRank(3, 4), 3); // perdant d'une demi-finale
  });
});

describe('Phase 5 — tournois, dépenses, finances, exports', () => {
  let env: TestEnv;
  let cashier: Client;
  let employee: Client;
  const admin = () => env.admin;
  const t0 = Date.now() + 86_400_000;
  const detail = async (id: number) => (await admin().get(`/tournaments/${id}`)).body;
  const play = async (tid: number, scores: (m: any) => [number, number]) => {
    for (let guard = 0; guard < 40; guard++) {
      const d = await detail(tid);
      const next = d.matches.find((m: any) => m.status === 'ready');
      if (!next) return d;
      const [a, b] = scores(next);
      const r = await admin().post(`/tournaments/${tid}/matches/${next.id}/result`, { scoreA: a, scoreB: b });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    throw new Error('boucle');
  };

  before(async () => {
    env = await startTestEnv();
    cashier = await env.userClient('caissier1', 'cashier');
    employee = await env.userClient('employe1', 'employee');
    await admin().post('/cash/register/open', { openingFloat: 50000 });
  });
  after(async () => env.close());

  it('tournoi à élimination : inscriptions facturées, byes, résultats, classement, vainqueur', async () => {
    assert.equal((await employee.post('/tournaments', { name: 'X', startsAt: t0 })).status, 403);
    const t = await admin().post('/tournaments', { name: 'Open TF POOL', startsAt: t0, entryFee: 5000, rules: '8-ball, 3 manches', prizeInfo: '1er : 100 000 Ar', format: 'single_elim' });
    assert.equal(t.status, 201);
    const tid = t.body.id;
    const names = ['Rado', 'Hery', 'Fanja', 'Tsiory', 'Mamy', 'Lova'];
    const ids: number[] = [];
    for (const n of names) ids.push((await admin().post(`/tournaments/${tid}/players`, { name: n })).body.id);
    assert.equal((await employee.post(`/tournaments/${tid}/players`, { name: 'Zoé' })).status, 403); // inscription réservée aux responsables de tournoi
    assert.equal((await admin().post(`/tournaments/${tid}/players`, { name: 'rado' })).status, 409); // doublon (insensible à la casse)
    assert.equal((await admin().post(`/tournaments/${tid}/start`, { draw: 'random' })).status, 200);
    const d0 = await detail(tid);
    assert.equal(d0.tournament.status, 'in_progress');
    assert.equal(d0.rounds, 3);
    const r1 = d0.matches.filter((m: any) => m.round === 1);
    assert.equal(r1.length, 4);
    assert.equal(r1.filter((m: any) => m.status === 'bye').length, 2); // 8 − 6 = 2 exemptés
    // les exemptés sont déjà au tour suivant
    assert.equal(d0.matches.filter((m: any) => m.round === 2).flatMap((m: any) => [m.playerA, m.playerB]).filter(Boolean).length, 2);
    assert.equal((await employee.post(`/tournaments/${tid}/players`, { name: 'Retardataire' })).status, 403);
    assert.equal((await admin().post(`/tournaments/${tid}/players`, { name: 'Retardataire' })).status, 409); // inscriptions closes
    assert.equal((await admin().post(`/tournaments/${tid}/start`, {})).status, 409);
    // scores égaux refusés
    const first = d0.matches.find((m: any) => m.status === 'ready');
    assert.equal((await admin().post(`/tournaments/${tid}/matches/${first.id}/result`, { scoreA: 3, scoreB: 3 })).status, 400);
    // joue tout : le joueur A gagne toujours
    const end = await play(tid, () => [3, 1]);
    assert.equal(end.tournament.status, 'finished');
    assert.ok(end.tournament.winner.name);
    const ranks = end.players.map((p: any) => p.finalRank).sort((a: number, b: number) => a - b);
    assert.deepEqual(ranks, [1, 2, 3, 3, 5, 5]); // vainqueur, finaliste, 2 demi-finalistes, 2 quarts
    const final = end.matches.find((m: any) => m.roundName === 'Finale');
    assert.equal(end.tournament.winner.id, final.winnerId);
    // correction : impossible si le match suivant est déjà joué, possible pour la finale
    const semi = end.matches.find((m: any) => m.roundName === 'Demi-finales');
    assert.equal((await admin().post(`/tournaments/${tid}/matches/${semi.id}/result`, { scoreA: 0, scoreB: 3 })).status, 409);
    const fixed = await admin().post(`/tournaments/${tid}/matches/${final.id}/result`, { scoreA: 1, scoreB: 3 });
    assert.equal(fixed.status, 200);
    assert.notEqual(fixed.body.tournament.winner.id, end.tournament.winner.id, 'le vainqueur change après correction');
    assert.equal(fixed.body.players.filter((p: any) => p.finalRank === 1).length, 1);
    void ids;
  });

  it('frais d’inscription : facture de tournoi encaissable en caisse, retrait protégé, revenus « autres »', async () => {
    const tid = (await admin().post('/tournaments', { name: 'Tournoi du soir', startsAt: t0, entryFee: 8000, format: 'single_elim' })).body.id;
    const a = (await admin().post(`/tournaments/${tid}/players`, { name: 'Alpha' })).body.id;
    const b = (await admin().post(`/tournaments/${tid}/players`, { name: 'Bravo' })).body.id;
    const d = await detail(tid);
    const inv = d.players.find((p: any) => p.id === a).invoice;
    assert.equal(inv.total, 8000);
    const full = (await cashier.get(`/invoices/${inv.id}`)).body.invoice;
    assert.equal(full.kind, 'tournament');
    assert.equal(full.lines[0].stream, 'other');
    assert.equal((await cashier.post('/payments', { invoiceId: inv.id, methodId: 1, amount: 8000, idempotencyKey: key() })).status, 201);
    assert.equal((await admin().del(`/tournaments/${tid}/players/${a}`)).status, 409); // déjà payé : rembourser d'abord
    assert.equal((await admin().del(`/tournaments/${tid}/players/${b}`)).status, 200); // non payé : facture annulée
    const invB = (await admin().get(`/invoices/${(await detail(tid)).players.find((p: any) => p.id === b).invoice.id}`)).body.invoice;
    assert.equal(invB.status, 'void');
    assert.equal((await admin().post(`/tournaments/${tid}/start`, {})).status, 409); // un seul joueur actif
    assert.equal((await admin().post(`/tournaments/${tid}/cancel`, { reason: 'Pas assez de joueurs' })).status, 409); // une inscription encaissée
    const dash = (await admin().get('/dashboard')).body;
    assert.ok(dash.finance.byStream.today.other >= 8000);
  });

  it('championnat : toutes les rencontres, classement par victoires puis différence de points', async () => {
    const tid = (await admin().post('/tournaments', { name: 'Championnat', startsAt: t0, format: 'round_robin' })).body.id;
    for (const n of ['A', 'B', 'C', 'D']) await admin().post(`/tournaments/${tid}/players`, { name: n });
    await admin().post(`/tournaments/${tid}/start`, { draw: 'registration' });
    const d0 = await detail(tid);
    assert.equal(d0.matches.length, 6);
    // « A » bat tout le monde, « B » bat C et D, « C » bat D
    const rank: Record<string, number> = { A: 4, B: 3, C: 2, D: 1 };
    const end = await play(tid, (m) => (rank[m.playerA.name]! > rank[m.playerB.name]! ? [3, 0] : [0, 3]));
    assert.equal(end.tournament.status, 'finished');
    assert.deepEqual(end.standings.map((s: any) => s.name), ['A', 'B', 'C', 'D']);
    assert.deepEqual(end.standings.map((s: any) => s.wins), [3, 2, 1, 0]);
    assert.equal(end.tournament.winner.name, 'A');
    assert.equal(end.players.find((p: any) => p.name === 'D').finalRank, 4);
  });

  it('dépenses : permissions, prélèvement sur la caisse, annulation motivée, poste clôturé protégé', async () => {
    const cats = (await admin().get('/finance/categories')).body.categories;
    assert.deepEqual(cats.map((c: any) => c.name), ['Loyer', 'Électricité', 'Eau', 'Salaires', 'Achats de stock', 'Entretien', 'Autres dépenses']);
    const loyer = cats.find((c: any) => c.name === 'Loyer').id;
    const elec = cats.find((c: any) => c.name === 'Électricité').id;
    assert.equal((await employee.post('/finance/expenses', { categoryId: loyer, label: 'Loyer', amount: 1000 })).status, 403);
    assert.equal((await cashier.get('/finance/expenses')).status, 403);
    assert.equal((await admin().post('/finance/expenses', { categoryId: loyer, label: 'Loyer du mois', amount: 100000 })).status, 201);
    const before = (await admin().get('/cash/register')).body.open.totals.expectedCash;
    const e = await admin().post('/finance/expenses', { categoryId: elec, label: 'Facture JIRAMA', amount: 20000, paidFromRegister: true });
    assert.equal(e.status, 201);
    assert.equal((await admin().get('/cash/register')).body.open.totals.expectedCash, before - 20000, 'la dépense sort du tiroir');
    assert.equal((await admin().post('/finance/expenses', { categoryId: elec, label: 'Trop gros', amount: 9_000_000, paidFromRegister: true })).status, 409);
    assert.equal((await admin().post('/finance/expenses', { categoryId: elec, label: 'Futur', amount: 100, date: '2999-01-01' })).status, 400);
    assert.equal((await admin().put(`/finance/expenses/${e.body.id}`, { categoryId: elec, label: 'JIRAMA', amount: 25000, paidFromRegister: true })).status, 409); // montant figé (mouvement de caisse)
    assert.equal((await admin().post(`/finance/expenses/${e.body.id}/void`, { reason: 'x' })).status, 422);
    assert.equal((await admin().post(`/finance/expenses/${e.body.id}/void`, { reason: 'Saisie en double' })).status, 200);
    assert.equal((await admin().get('/cash/register')).body.open.totals.expectedCash, before, 'annulation : le tiroir retrouve son solde');
    const list = (await admin().get('/finance/expenses')).body;
    assert.equal(list.items.find((x: any) => x.id === e.body.id).voided, true); // visible, jamais supprimée
    assert.equal(list.sum, 100000);
    // dépense prélevée puis caisse clôturée : annulation refusée
    const e2 = (await admin().post('/finance/expenses', { categoryId: elec, label: 'Bougies', amount: 3000, paidFromRegister: true })).body.id;
    const reg = (await admin().get('/cash/register')).body.open;
    await admin().post('/cash/register/close', { countedCash: reg.totals.expectedCash });
    assert.equal((await admin().post(`/finance/expenses/${e2}/void`, { reason: 'Après clôture' })).status, 409);
    await admin().post('/cash/register/open', { openingFloat: 0 });
  });

  it('synthèse financière : CA, encaissements, reste dû, dépenses et bénéfice estimé clairement séparés', async () => {
    // jeu de données connu : 2 Coca (coût 1 500, prix 2 500) + 1 session de 40 min (8 000)
    const base = (await admin().get('/finance/summary')).body;
    const cat = (await admin().get('/catalog/categories')).body.categories[0].id;
    const p = (await admin().post('/catalog/products', { name: 'Coca test', categoryId: cat, salePrice: 2500, purchasePrice: 1500, trackStock: true, initialStock: 20 })).body.id;
    await admin().post('/stock/movements', { productId: p, type: 'purchase', qty: 10, unitCost: 1500 }); // achat valorisé : 15 000
    const o = (await employee.post('/orders', { loungeTableId: 1, items: [{ productId: p, qty: 2 }] })).body;
    const s = (await employee.post('/sessions/start', { tableId: 2 })).body;
    getDb().prepare('UPDATE sessions SET started_at = started_at - ? WHERE id = ?').run(40 * 60_000, s.id);
    const inv = (await employee.post(`/sessions/${s.id}/end`)).body.invoice;
    await cashier.post('/payments', { invoiceId: o.order.invoiceId, methodId: 1, amount: 5000, idempotencyKey: key() });
    await cashier.post('/payments', { invoiceId: inv.id, methodId: 2, amount: 3000, reference: 'MV123', idempotencyKey: key() }); // partiel : 5 000 restent dus
    const f = (await admin().get('/finance/summary')).body;
    assert.equal(f.revenue.net - base.revenue.net, 13000);
    assert.equal(f.revenue.drink - base.revenue.drink, 5000);
    assert.equal(f.revenue.billiard - base.revenue.billiard, 8000);
    assert.equal(f.cogs - base.cogs, 3000);
    assert.equal(f.collected.total - base.collected.total, 8000);
    assert.equal(f.outstanding - base.outstanding, 5000); // CA ≠ encaissements
    assert.equal(f.stockPurchases - base.stockPurchases, 15000);
    assert.equal(f.expenses.operating, 103000); // loyer 100 000 + bougies 3 000 (la dépense annulée n'est pas comptée)
    assert.equal(f.estimatedProfit, f.revenue.net - f.cogs - f.expenses.operating);
    assert.equal(f.treasuryResult, f.collected.total - f.expenses.total - f.stockPurchases);
    assert.notEqual(f.estimatedProfit, f.treasuryResult, 'bénéfice estimé et trésorerie sont deux notions distinctes');
    assert.ok(f.collected.byMethod.some((m: any) => m.name === 'MVola' && m.net === 3000));
    // périodes : une période vide ne renvoie que des zéros
    const empty = (await admin().get('/finance/summary?from=2020-01-01&to=2020-01-31')).body;
    assert.deepEqual([empty.revenue.net, empty.collected.total, empty.expenses.total, empty.estimatedProfit], [0, 0, 0, 0]);
    const ser = (await admin().get('/finance/series?granularity=month')).body.series;
    assert.ok(ser.at(-1).revenue >= 13000);
    // droits
    for (const c of [employee, cashier]) {
      assert.equal((await c.get('/finance/summary')).status, 403);
      assert.equal((await c.get('/finance/export?format=pdf')).status, 403);
    }
  });

  it('exports Excel et PDF : fichiers valides, chiffres cohérents, action journalisée', async () => {
    const get = async (fmt: string) => fetch(`${env.baseUrl}/api/finance/export?format=${fmt}`, { headers: { cookie: env.admin.cookie } });
    const x = await get('xlsx');
    assert.equal(x.status, 200);
    assert.match(x.headers.get('content-type')!, /spreadsheetml/);
    const buf = Buffer.from(await x.arrayBuffer());
    assert.equal(buf.subarray(0, 2).toString(), 'PK');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Synthèse', 'Journalier', 'Ventes', 'Paiements', 'Dépenses']);
    const sum = (await admin().get('/finance/summary')).body;
    const rowsFound: Record<string, unknown> = {};
    wb.getWorksheet('Synthèse')!.eachRow((row) => { rowsFound[String(row.getCell(1).value)] = row.getCell(2).value; });
    assert.equal(rowsFound['BÉNÉFICE ESTIMÉ'], sum.estimatedProfit);
    assert.equal(rowsFound["Chiffre d'affaires (net des remises)"], sum.revenue.net);
    assert.ok(wb.getWorksheet('Ventes')!.rowCount > 2);
    const p = await get('pdf');
    assert.equal(p.status, 200);
    assert.equal(p.headers.get('content-type'), 'application/pdf');
    const pb = Buffer.from(await p.arrayBuffer());
    assert.equal(pb.subarray(0, 4).toString(), '%PDF');
    assert.ok(pb.length > 1500);
    const act = (await admin().get('/activity?action=report.')).body;
    assert.equal(act.total, 2);
  });
});
