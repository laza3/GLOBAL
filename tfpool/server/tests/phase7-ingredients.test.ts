import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { startTestEnv, type Client, type TestEnv } from './helpers';
import { getDb } from '../src/db/connection';

/** Classeur de test : même structure que le fichier Excel de la salle (feuilles Menu, Recettes, Achats ingrédients, Achats Produit). */
async function workbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const menu = wb.addWorksheet('Menu');
  menu.getRow(1).values = [, , 'Liste des Produits et Ménus', 'Catégories', 'Prix de vente', 'Prix de revient', 'Marge'];
  [['Pizza Test', 'Restaurant', 20000], ['Burger Test', 'Restaurant', 10000], ['Plat sans recette', 'Restaurant', 5000], ['Plat négatif', 'Restaurant', 1000],
    ['Coca Test', 'Boisson', 2500], ['Jus inconnu', 'Boisson', 2000], ['Table X', 'Billard', 8000]].forEach((r, i) => { menu.getRow(i + 2).values = [, , r[0], r[1], r[2]]; });
  const rec = wb.addWorksheet('Recettes');
  rec.getRow(1).values = [, , 'Menu', 'Ingrédients', 'Qté utilisée', 'Prix unitaire', 'Total Partiel'];
  const lines: (string | number | null)[][] = [
    ['Pizza Test', 'Farine', 0.125, 3500], ['Pizza Test', 'levure boulangere', 0.00375, 1000], ['Pizza Test', 'Sel', 0.01, 0], ['Pizza Test', 'Origan', null, 7000],
    ['Burger Test', 'Pain', 1, 400], ['Burger Test', 'Steak', 0.1, 12000], ['Burger Test', 'Sauce maison', 0.05, 2000],
    ['Plat négatif', 'Viande', 1, 5000], ['Ghost', 'Farine', 1, 3500],
  ];
  lines.forEach((r, i) => { rec.getRow(i + 2).values = [, , r[0], r[1], r[2], r[3]]; });
  const ing = wb.addWorksheet('Achats ingredients');
  ing.getRow(2).values = [, 'Liste des ingrédients', 'unités', 'Pu', 'Fournisseurs'];
  [['Farine', 'Kg', 3500, null], ['Levure boulangère', 'pcs', 1000, null], ['Pain', 'pce', 400, 'Boulangerie X'], ['Steak', 'kg', 12000, null], ['Viande', 'kg', 5000, null], ['Sel', 'kg', null, null]]
    .forEach((r, i) => { ing.getRow(i + 3).values = [, r[0], r[1], r[2], r[3]]; });
  const prod = wb.addWorksheet('Achats Produit');
  prod.getRow(2).values = [, 'Liste des Produits', 'unités', 'Pu', 'Fournisseurs'];
  prod.getRow(3).values = [, 'COCA TEST', 'U', 1500, 'vic'];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('Phase 7 — ingrédients, recettes, achats, inventaire, bilan et import Excel', () => {
  let env: TestEnv;
  let employee: Client;
  let cashier: Client;
  const admin = () => env.admin;
  const id: Record<string, number> = {};
  const stock = (name: string) => (getDb().prepare('SELECT stock_qty FROM products WHERE name = ? COLLATE NOCASE').get(name) as { stock_qty: number }).stock_qty;
  const upload = (path: string, buf: Buffer, who: Client = admin()) =>
    fetch(`${env.baseUrl}/api${path}`, { method: 'POST', headers: { cookie: who.cookie, 'x-tf-client': '1', 'content-type': 'application/octet-stream' }, body: buf });

  before(async () => {
    env = await startTestEnv();
    employee = await env.userClient('employe1', 'employee');
    cashier = await env.userClient('caissier1', 'cashier');
    await admin().post('/cash/register/open', { openingFloat: 10000 });
  });
  after(async () => env.close());

  it('import Excel : aperçu sans rien écrire, points à vérifier signalés, réservé au gérant', async () => {
    const buf = await workbook();
    assert.equal((await upload('/catalog/import/preview', buf, employee)).status, 403);
    const before = (getDb().prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }).n;
    const r = await upload('/catalog/import/preview', buf);
    assert.equal(r.status, 200);
    const { plan, existing } = (await r.json()) as any;
    assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }).n, before, 'l’aperçu n’écrit rien');
    assert.deepEqual([plan.ingredients.length, plan.drinks.length, plan.dishes.length], [7, 2, 4]);
    assert.deepEqual(existing, { ingredients: 0, drinks: 0, dishes: 0 });
    // « levure boulangere » (recette) et « Levure boulangère » (liste) sont le même ingrédient : accents et majuscules ignorés
    assert.equal(plan.ingredients.filter((i: any) => /levure/i.test(i.name)).length, 1);
    const farine = plan.ingredients.find((i: any) => i.name === 'Farine');
    assert.deepEqual([farine.unit, farine.price], ['kg', 3500]);
    assert.equal(plan.ingredients.find((i: any) => i.name === 'Pain').unit, 'pièce');
    const pizza = plan.dishes.find((d: any) => d.name === 'Pizza Test');
    assert.equal(pizza.cost, 441); // 0,125 × 3 500 + 0,00375 × 1 000 + 0
    const txt = plan.issues.map((i: any) => i.text).join('\n');
    assert.match(txt, /Ghost/);                    // recette d'un plat absent du Menu
    assert.match(txt, /Plat sans recette/);        // plat sans recette
    assert.match(txt, /Plat négatif.*marge/);      // coût > prix
    assert.match(txt, /Jus inconnu/);              // boisson absente de « Achats Produit »
    assert.match(txt, /Pizza Test.*Origan/);       // ligne sans quantité
    assert.match(txt, /Sel/);                      // ingrédient sans prix
    assert.equal(plan.dishes.some((d: any) => d.name === 'Table X'), false, 'le billard n’est pas un plat');
  });

  it('un fichier qui n’est pas un classeur est refusé proprement', async () => {
    const r = await upload('/catalog/import/preview', Buffer.from('ceci n\'est pas un classeur'));
    assert.equal(r.status, 400);
    assert.match(((await r.json()) as any).error.message, /classeur Excel/);
    assert.equal((await upload('/catalog/import/preview', Buffer.alloc(0))).status, 400);
  });

  it('import Excel : enregistrement complet, recettes à quantités décimales exactes, relançable sans doublon', async () => {
    const buf = await workbook();
    const r = await upload('/catalog/import/apply', buf);
    assert.equal(r.status, 201);
    const out = (await r.json()) as any;
    assert.deepEqual([out.result.ingredients, out.result.drinks, out.result.dishes, out.result.recipeLines, out.result.suppliers], [7, 2, 4, 7, 2]);
    const prods = (await admin().get('/catalog/products')).body.products as any[];
    for (const p of prods) id[p.name] = p.id;
    const pizza = prods.find((p) => p.name === 'Pizza Test');
    assert.equal(pizza.categoryKind, 'food');
    assert.equal(pizza.salePrice, 20000);
    assert.equal(pizza.trackStock, false);
    assert.deepEqual(pizza.components.map((c: any) => [c.name, c.qty]).sort(), [['Farine', 0.125], ['Levure boulangère', 0.00375], ['Sel', 0.01]]);
    assert.equal(pizza.recipeCost, 441);
    assert.equal(pizza.missingPrice, true, 'le sel n’a pas de prix : le coût est incomplet');
    const coca = prods.find((p) => p.name === 'Coca Test');
    assert.deepEqual([coca.categoryKind, coca.salePrice, coca.purchasePrice, coca.trackStock, coca.lowStockThreshold, coca.supplierName], ['drink', 2500, 1500, true, 5, 'vic']);
    assert.equal(prods.find((p) => p.name === 'Pain').supplierName, 'Boulangerie X');
    assert.equal(prods.find((p) => p.name === 'Pain').kind, 'ingredient');
    // relancer l'import : rien n'est dupliqué ni écrasé
    const again = (await (await upload('/catalog/import/apply', buf)).json()) as any;
    assert.deepEqual([again.result.ingredients, again.result.drinks, again.result.dishes, again.result.recipeLines], [0, 0, 0, 0]);
    assert.equal(again.result.alreadyThere.length, 13);
    assert.equal(((await admin().get('/catalog/products')).body.products as any[]).length, prods.length);
    const act = (await admin().get('/activity?action=catalog.import')).body.items;
    assert.equal(act.length, 2);
  });

  it('achat en une saisie : toutes les lignes ou aucune ; le dernier prix alimente le coût des recettes', async () => {
    assert.equal((await employee.post('/stock/purchases', { lines: [{ productId: id['Farine'], qty: 1, unitCost: 3500 }] })).status, 403);
    // une ligne invalide (un plat n'est pas suivi en stock) : RIEN n'est enregistré
    const bad = await admin().post('/stock/purchases', { lines: [{ productId: id['Farine'], qty: 5, unitCost: 3500 }, { productId: id['Pizza Test'], qty: 1, unitCost: 100 }] });
    assert.equal(bad.status, 400);
    assert.equal(stock('Farine'), 0);
    const ok = await admin().post('/stock/purchases', {
      note: 'Livraison du matin',
      lines: [
        { productId: id['Farine'], qty: 10, unitCost: 3500 }, { productId: id['Levure boulangère'], qty: 5, unitCost: 1000 }, { productId: id['Pain'], qty: 20, unitCost: 400 },
        { productId: id['Steak'], qty: 5, unitCost: 12000 }, { productId: id['Sel'], qty: 3, unitCost: 500 }, { productId: id['Sauce maison'], qty: 2, unitCost: 2000 },
        { productId: id['Viande'], qty: 3, unitCost: 5000 }, { productId: id['Coca Test'], qty: 24, unitCost: 1500 },
      ],
    });
    assert.equal(ok.status, 201);
    assert.deepEqual([ok.body.lines, ok.body.total], [8, 35000 + 5000 + 8000 + 60000 + 1500 + 4000 + 15000 + 36000]);
    assert.equal(stock('Farine'), 10);
    const pizza = ((await admin().get('/catalog/products')).body.products as any[]).find((p) => p.name === 'Pizza Test');
    assert.equal(pizza.recipeCost, 446); // le sel est maintenant à 500 Ar : 437,5 + 3,75 + 5
    assert.equal(pizza.missingPrice, false);
    const mv = (await admin().get(`/stock/movements?productId=${id['Farine']}&type=purchase`)).body.items;
    assert.equal(mv[0].note, 'Livraison du matin');
  });

  it('vente : les ingrédients sortent au gramme près (0,125 kg de farine par pizza), restitués à l’identique si annulée', async () => {
    const o = await admin().post('/orders', { loungeTableId: 1, items: [{ productId: id['Pizza Test'], qty: 3 }] });
    assert.equal(o.status, 201);
    assert.equal(stock('Farine'), 9.625);
    assert.equal(stock('Levure boulangère'), 4.98875); // 5 − 3 × 0,00375
    assert.equal(stock('Sel'), 2.97);
    const o2 = await admin().post('/orders', { loungeTableId: 2, items: [{ productId: id['Pizza Test'], qty: 2 }] });
    assert.equal(stock('Farine'), 9.375);
    assert.equal((await admin().post(`/orders/${o2.body.order.id}/cancel`, { reason: 'erreur de saisie' })).status, 200);
    assert.equal(stock('Farine'), 9.625);
    assert.equal(stock('Levure boulangère'), 4.98875);
    // stock insuffisant : refusé avec le nom de l'ingrédient manquant
    const big = await admin().post('/orders', { loungeTableId: 3, items: [{ productId: id['Pizza Test'], qty: 99 }] });
    assert.equal(big.status, 409);
    assert.match(big.body.error.message, /Farine|Levure/);
    assert.equal((await admin().get('/stock/verify')).body.ok, true);
  });

  it('inventaire : on tape ce qu’on a compté, le logiciel corrige seulement ce qui diffère', async () => {
    assert.equal((await employee.post('/stock/inventory', { counts: [{ productId: id['Farine'], counted: 1 }] })).status, 403);
    assert.equal((await admin().post('/stock/inventory', { counts: [] })).status, 422);
    const r = await admin().post('/stock/inventory', { note: 'Inventaire du dimanche', counts: [
      { productId: id['Farine'], counted: 9.5 }, { productId: id['Levure boulangère'], counted: 4.98875 }, { productId: id['Pain'], counted: 20 }, { productId: id['Coca Test'], counted: 22 },
    ] });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body, { adjusted: 2, unchanged: 2 });
    assert.equal(stock('Farine'), 9.5);
    assert.equal(stock('Coca Test'), 22);
    const adj = (await admin().get(`/stock/movements?productId=${id['Farine']}&type=adjustment`)).body.items[0];
    assert.deepEqual([adj.qty, adj.note], [-0.125, 'Inventaire du dimanche']);
    assert.equal((await admin().get('/stock/verify')).body.ok, true);
  });

  it('bilan : entrées, consommation, ajustements et stock final concordent avec les mouvements', async () => {
    const r = (await admin().get('/stock/report?from=2020-01-01&to=2099-12-31')).body;
    const farine = r.items.find((i: any) => i.name === 'Farine');
    assert.deepEqual([farine.opening, farine.entries, farine.consumed, farine.adjustments, farine.closing, farine.stockNow], [0, 10, 0.375, -0.125, 9.5, 9.5]);
    assert.equal(farine.purchaseValue, 35000);
    const coca = r.items.find((i: any) => i.name === 'Coca Test');
    assert.deepEqual([coca.entries, coca.adjustments, coca.closing], [24, -2, 22]);
    for (const i of r.items) assert.equal(i.closing, i.stockNow, `${i.name} : bilan = stock réel`);
    // la commande annulée n'apparaît pas ; seules les 3 pizzas vendues comptent (coût d'un plat : 446 Ar)
    const pizza = r.dishes.find((d: any) => d.name === 'Pizza Test');
    assert.deepEqual([pizza.qty, pizza.revenue, pizza.cost, pizza.margin], [3, 60000, 1338, 58662]);
    // période future : plus de mouvement, mais le stock de départ est reporté
    const f = (await admin().get('/stock/report?from=2099-01-01&to=2099-01-31')).body;
    const f1 = f.items.find((i: any) => i.name === 'Farine');
    assert.deepEqual([f1.opening, f1.entries, f1.consumed, f1.closing], [9.5, 0, 0, 9.5]);
    assert.equal((await admin().get('/stock/report?from=2099-02-01&to=2099-01-01')).status, 400);
    // droits : le caissier voit les quantités mais pas les coûts ; l'employé n'a pas accès au bilan
    const c = (await cashier.get('/stock/report?from=2020-01-01&to=2099-12-31')).body;
    assert.equal(c.items[0].purchaseValue, null);
    assert.equal(c.totals, null);
    assert.equal((await employee.get('/stock/report?from=2020-01-01&to=2099-12-31')).status, 403);
  });

  it('bilan exporté en Excel (stock + plats vendus)', async () => {
    const r = await fetch(`${env.baseUrl}/api/stock/report/export?from=2020-01-01&to=2099-12-31`, { headers: { cookie: admin().cookie } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type')!, /spreadsheetml/);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(buf.subarray(0, 2).toString(), 'PK');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Stock', 'Plats vendus']);
    assert.ok(wb.getWorksheet('Plats vendus')!.getRow(2).getCell(1).value === 'Pizza Test');
  });
});
