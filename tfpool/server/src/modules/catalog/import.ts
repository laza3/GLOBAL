import ExcelJS from 'exceljs';
import { getDb } from '../../db/connection';

/**
 * Import du classeur Excel de la salle (feuilles « Menu », « Recettes », « Achats ingrédients », « Achats Produit »).
 * L'analyse ne touche JAMAIS à la base : elle produit un plan + une liste de points à vérifier, montrés avant tout enregistrement.
 * Le classeur est lu sans exécuter la moindre macro (seules les valeurs des cellules sont lues).
 */
export interface ImportIngredient { name: string; unit: string; price: number; supplier: string | null }
export interface ImportDrink { name: string; unit: string; salePrice: number; purchasePrice: number; supplier: string | null }
export interface ImportDish { name: string; salePrice: number; recipe: { ingredient: string; qty: number; unit: string; price: number }[]; cost: number }
export interface ImportIssue { level: 'warn' | 'info'; text: string }
export interface ImportPlan { ingredients: ImportIngredient[]; drinks: ImportDrink[]; dishes: ImportDish[]; issues: ImportIssue[]; sheets: string[] }

/** Nom « comparable » : sans accents ni majuscules ni espaces multiples. */
export const norm = (s: unknown) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

const UNITS: Record<string, string> = { kg: 'kg', l: 'L', pcs: 'pièce', pce: 'pièce', pc: 'pièce', unites: 'unité', unite: 'unité', u: 'unité', btle: 'bouteille', bte: 'boîte', scht: 'sachet', pqt: 'paquet' };
const unitOf = (raw: unknown) => {
  const t = String(raw ?? '').trim();
  return !t ? 'unité' : (UNITS[norm(t)] ?? t.toLowerCase());
};

function text(v: ExcelJS.CellValue): string {
  if (v == null) return '';
  if (typeof v === 'object') {
    if ('result' in v) return text((v as { result?: ExcelJS.CellValue }).result as ExcelJS.CellValue);
    if ('richText' in v) return (v as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join('');
    if ('text' in v) return String((v as { text: unknown }).text ?? '');
    if (v instanceof Date) return v.toISOString();
    return '';
  }
  return String(v);
}
function num(v: ExcelJS.CellValue): number | null {
  const t = typeof v === 'object' && v && 'result' in v ? (v as { result?: unknown }).result : v;
  if (typeof t === 'number') return Number.isFinite(t) ? t : null;
  const s = String(t ?? '').replace(/\s/g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

interface Row { n: number; cells: ExcelJS.CellValue[] }
function rowsOf(ws: ExcelJS.Worksheet): Row[] {
  const out: Row[] = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const cells: ExcelJS.CellValue[] = [];
    row.eachCell({ includeEmpty: false }, (c, col) => { cells[col] = c.value; });
    if (cells.some((c) => text(c).trim() !== '')) out.push({ n, cells });
  });
  return out;
}
const findSheet = (wb: ExcelJS.Workbook, test: (n: string) => boolean) => wb.worksheets.find((w) => test(norm(w.name)));
/** Ligne d'en-tête : la première où une cellule commence par `lead`. Retourne les colonnes dont l'en-tête commence par chaque mot-clé. */
function header(rows: Row[], lead: string, keys: Record<string, string>) {
  const h = rows.find((r) => r.cells.some((c) => norm(text(c)).startsWith(lead)));
  if (!h) return null;
  const cols: Record<string, number> = {};
  h.cells.forEach((c, i) => {
    const t = norm(text(c));
    for (const [k, kw] of Object.entries(keys)) if (cols[k] === undefined && t.startsWith(kw)) cols[k] = i;
  });
  return { row: h.n, cols };
}

export async function parseWorkbook(buf: Buffer): Promise<ImportPlan> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  } catch {
    throw new Error("Ce fichier n'est pas un classeur Excel lisible (.xlsx ou .xlsm).");
  }
  const issues: ImportIssue[] = [];
  const warn = (text: string) => issues.push({ level: 'warn', text });
  const info = (text: string) => issues.push({ level: 'info', text });

  const sMenu = findSheet(wb, (n) => n === 'menu');
  const sRec = findSheet(wb, (n) => n.startsWith('recette'));
  const sIng = findSheet(wb, (n) => n.startsWith('achats ingredient'));
  const sProd = findSheet(wb, (n) => n.startsWith('achats produit'));
  if (!sMenu) throw new Error('Feuille « Menu » introuvable : ce classeur ne ressemble pas au fichier de gestion de la salle.');
  if (!sRec) warn('Feuille « Recettes » introuvable : aucun plat ne recevra de recette.');
  if (!sIng) warn('Feuille « Achats ingrédients » introuvable : la liste des ingrédients vient seulement des recettes.');

  // ── Ingrédients (liste de la feuille « Achats ingrédients », colonnes : nom, unité, prix, fournisseur)
  const ingMap = new Map<string, ImportIngredient>();
  const addIng = (name: string, unit: string, price: number, supplier: string | null) => {
    const k = norm(name);
    if (!k || k === 'none') return;
    const cur = ingMap.get(k);
    if (!cur) ingMap.set(k, { name: name.trim(), unit, price, supplier });
    else {
      if (!cur.price && price) cur.price = price;
      if (cur.unit === 'unité' && unit !== 'unité') cur.unit = unit;
      if (!cur.supplier && supplier) cur.supplier = supplier;
    }
  };
  if (sIng) {
    const rows = rowsOf(sIng);
    const h = header(rows, 'liste des ingredients', { name: 'liste des ingredients', unit: 'unite', price: 'pu', supplier: 'fournisseur' });
    if (h && h.cols.name !== undefined) {
      for (const r of rows) {
        if (r.n <= h.row) continue;
        const name = text(r.cells[h.cols.name]!).trim();
        if (!name) continue;
        addIng(name, unitOf(h.cols.unit !== undefined ? text(r.cells[h.cols.unit]!) : ''), Math.max(0, Math.round(num(r.cells[h.cols.price ?? -1]!) ?? 0)), (h.cols.supplier !== undefined ? text(r.cells[h.cols.supplier]!).trim() : '') || null);
      }
    } else warn('Liste des ingrédients introuvable dans « Achats ingrédients » (en-tête « Liste des ingrédients » absent).');
  }

  // ── Boissons / produits revendus (feuille « Achats Produit »)
  const prodMap = new Map<string, { name: string; unit: string; price: number; supplier: string | null }>();
  if (sProd) {
    const rows = rowsOf(sProd);
    const h = header(rows, 'liste des produits', { name: 'liste des produits', unit: 'unite', price: 'pu', supplier: 'fournisseur' });
    if (h && h.cols.name !== undefined) {
      for (const r of rows) {
        if (r.n <= h.row) continue;
        const name = text(r.cells[h.cols.name]!).trim();
        if (!name) continue;
        prodMap.set(norm(name), { name, unit: unitOf(h.cols.unit !== undefined ? text(r.cells[h.cols.unit]!) : ''), price: Math.max(0, Math.round(num(r.cells[h.cols.price ?? -1]!) ?? 0)), supplier: (h.cols.supplier !== undefined ? text(r.cells[h.cols.supplier]!).trim() : '') || null });
      }
    }
  }

  // ── Recettes : plat → lignes (ingrédient, quantité, prix)
  const recipes = new Map<string, { name: string; lines: { ingredient: string; qty: number; price: number }[] }>();
  let missingQty = new Map<string, string[]>();
  if (sRec) {
    const rows = rowsOf(sRec);
    const h = header(rows, 'menu', { dish: 'menu', ing: 'ingredient', qty: 'qte', price: 'prix unitaire' });
    if (h && h.cols.dish !== undefined && h.cols.ing !== undefined && h.cols.qty !== undefined) {
      const noQty = new Map<string, string[]>();
      for (const r of rows) {
        if (r.n <= h.row) continue;
        const dish = text(r.cells[h.cols.dish]!).trim();
        const ing = text(r.cells[h.cols.ing]!).trim();
        if (!dish || !ing || norm(ing) === 'none') continue;
        const qty = num(r.cells[h.cols.qty]!);
        if (qty == null || qty <= 0) { const a = noQty.get(norm(dish)) ?? []; a.push(ing); noQty.set(norm(dish), a); continue; }
        const price = Math.max(0, Math.round(num(r.cells[h.cols.price ?? -1]!) ?? 0));
        const k = norm(dish);
        const rec = recipes.get(k) ?? { name: dish, lines: [] };
        const dup = rec.lines.find((l) => norm(l.ingredient) === norm(ing));
        if (dup) dup.qty += qty;
        else rec.lines.push({ ingredient: ing, qty, price });
        recipes.set(k, rec);
        addIng(ing, 'unité', price, null); // ingrédient cité dans une recette mais absent de la liste
      }
      missingQty = noQty;
    } else warn('Colonnes de la feuille « Recettes » introuvables (Menu, Ingrédients, Qté utilisée).');
  }

  // ── Menu : plats et boissons vendus
  const dishes: ImportDish[] = [];
  const drinks: ImportDrink[] = [];
  {
    const rows = rowsOf(sMenu);
    const h = header(rows, 'liste des produits', { name: 'liste des produits', cat: 'categor', price: 'prix de vente' });
    if (!h || h.cols.name === undefined || h.cols.price === undefined) throw new Error('Feuille « Menu » : colonnes « Liste des Produits » et « Prix de vente » introuvables.');
    const seen = new Set<string>();
    const usedRecipes = new Set<string>();
    for (const r of rows) {
      if (r.n <= h.row) continue;
      const name = text(r.cells[h.cols.name]!).trim();
      if (!name) continue;
      const cat = norm(h.cols.cat !== undefined ? text(r.cells[h.cols.cat]!) : '');
      const price = Math.round(num(r.cells[h.cols.price]!) ?? 0);
      const k = norm(name);
      if (!cat) continue; // ligne de légende (ex. « Liste des catégories »)
      if (seen.has(k)) { warn(`« ${name} » apparaît deux fois dans le Menu : seule la première ligne est gardée.`); continue; }
      seen.add(k);
      if (cat === 'billard') continue; // le billard est facturé à la durée, pas au menu
      if (price <= 0) { warn(`« ${name} » n'a pas de prix de vente : non importé.`); continue; }
      if (cat === 'boisson') {
        const src = prodMap.get(k);
        if (!src) warn(`Boisson « ${name} » : absente de la liste « Achats Produit » (prix d'achat et fournisseur à renseigner).`);
        drinks.push({ name, unit: src?.unit ?? 'unité', salePrice: price, purchasePrice: src?.price ?? 0, supplier: src?.supplier ?? null });
      } else {
        const rec = recipes.get(k);
        if (rec) usedRecipes.add(k);
        const lines = (rec?.lines ?? []).map((l) => {
          const ing = ingMap.get(norm(l.ingredient));
          return { ingredient: ing?.name ?? l.ingredient, qty: l.qty, unit: ing?.unit ?? 'unité', price: ing?.price || l.price };
        });
        dishes.push({ name, salePrice: price, recipe: lines, cost: Math.round(lines.reduce((a, l) => a + l.qty * l.price, 0)) });
      }
    }
    for (const [k, rec] of recipes) if (!usedRecipes.has(k)) warn(`Recette « ${rec.name} » : ce plat n'est pas dans le Menu (pas de prix de vente) : non importée.`);
  }
  for (const d of dishes) {
    const skipped = missingQty.get(norm(d.name));
    if (skipped?.length) warn(`« ${d.name} » : ${skipped.length} ingrédient(s) sans quantité dans l'Excel, non repris (${skipped.slice(0, 6).join(', ')}${skipped.length > 6 ? '…' : ''}) : à compléter dans la recette.`);
    if (!d.recipe.length) warn(`« ${d.name} » n'a pas de recette : le stock des ingrédients ne diminuera pas pour ce plat.`);
    else if (d.cost >= d.salePrice) warn(`« ${d.name} » : coût des ingrédients ${d.cost} Ar pour un prix de vente de ${d.salePrice} Ar (marge négative ou nulle) : vérifiez les quantités ou les prix.`);
  }
  const free = [...ingMap.values()].filter((i) => !i.price);
  if (free.length) info(`${free.length} ingrédient(s) sans prix (ex. ${free.slice(0, 5).map((i) => i.name).join(', ')}) : leur coût vaut 0 tant que vous ne saisissez pas un prix d'achat.`);

  return { ingredients: [...ingMap.values()], drinks, dishes, issues, sheets: wb.worksheets.map((w) => w.name) };
}

// ───────────────────────── Enregistrement ─────────────────────────
export interface ImportResult { ingredients: number; drinks: number; dishes: number; recipeLines: number; suppliers: number; alreadyThere: string[] }

/** Noms (normalisés) déjà présents au catalogue : l'import n'écrase JAMAIS un produit existant. */
export function existingNames(): Set<string> {
  return new Set((getDb().prepare('SELECT name FROM products').all() as { name: string }[]).map((r) => norm(r.name)));
}

/** À appeler dans une transaction. Crée ce qui manque ; ce qui existe déjà est laissé tel quel (on peut donc relancer l'import sans doublon). */
export function applyPlan(plan: ImportPlan): ImportResult {
  const db = getDb();
  const now = Date.now();
  const have = existingNames();
  const alreadyThere: string[] = [];
  const catId = (kind: 'food' | 'drink'): number => {
    const r = db.prepare('SELECT id FROM product_categories WHERE kind = ? AND is_active = 1 ORDER BY position, id LIMIT 1').get(kind) as { id: number } | undefined;
    if (r) return r.id;
    return Number(db.prepare('INSERT INTO product_categories (name, kind, position, created_at) VALUES (?,?,?,?)').run(kind === 'food' ? 'Restauration' : 'Boissons', kind, kind === 'food' ? 2 : 1, now).lastInsertRowid);
  };
  const sups = new Map((db.prepare('SELECT id, name FROM suppliers').all() as { id: number; name: string }[]).map((s) => [norm(s.name), s.id]));
  let newSuppliers = 0;
  const supplierId = (name: string | null): number | null => {
    if (!name) return null;
    const k = norm(name);
    if (!k) return null;
    if (!sups.has(k)) { sups.set(k, Number(db.prepare('INSERT INTO suppliers (name, created_at) VALUES (?,?)').run(name.trim(), now).lastInsertRowid)); newSuppliers++; }
    return sups.get(k)!;
  };
  const ins = db.prepare(
    `INSERT INTO products (name, category_id, kind, unit, sale_price, purchase_price, track_stock, low_stock_threshold, supplier_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const ids = new Map((db.prepare('SELECT id, name FROM products').all() as { id: number; name: string }[]).map((p) => [norm(p.name), p.id]));
  let ingredients = 0, drinks = 0, dishes = 0, recipeLines = 0;

  for (const i of plan.ingredients) {
    if (have.has(norm(i.name))) { alreadyThere.push(i.name); continue; }
    ids.set(norm(i.name), Number(ins.run(i.name, null, 'ingredient', i.unit, 0, i.price, 1, 0, supplierId(i.supplier), now, now).lastInsertRowid));
    ingredients++;
  }
  const drinkCat = catId('drink');
  for (const d of plan.drinks) {
    if (have.has(norm(d.name))) { alreadyThere.push(d.name); continue; }
    ids.set(norm(d.name), Number(ins.run(d.name, drinkCat, 'item', d.unit, d.salePrice, d.purchasePrice, 1, 5, supplierId(d.supplier), now, now).lastInsertRowid));
    drinks++;
  }
  const foodCat = catId('food');
  const insComp = db.prepare('INSERT INTO product_components (product_id, component_id, qty) VALUES (?,?,?)');
  for (const d of plan.dishes) {
    if (have.has(norm(d.name))) { alreadyThere.push(d.name); continue; }
    const pid = Number(ins.run(d.name, foodCat, 'item', 'portion', d.salePrice, 0, 0, 0, null, now, now).lastInsertRowid);
    dishes++;
    for (const l of d.recipe) {
      const cid = ids.get(norm(l.ingredient));
      if (!cid) continue;
      insComp.run(pid, cid, l.qty);
      recipeLines++;
    }
  }
  return { ingredients, drinks, dishes, recipeLines, suppliers: newSuppliers, alreadyThere };
}
