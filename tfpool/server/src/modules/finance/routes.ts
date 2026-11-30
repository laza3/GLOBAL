import { Router } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { getDb, tx } from '../../db/connection';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zDate, zOpt, zPosAmount, zReason, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { formatAr } from '@shared/money';
import { addDays, monthStart, weekStart } from '@shared/time';
import { todayBusinessDate } from '../../lib/period';
import { getAllSettings } from '../settings/service';
import { getOpenRegister, registerTotals } from '../cash/service';
import { clampRange, series, summary } from './service';

export const financeRouter = Router(); // /api/finance

const rangeQuery = z.object({ from: zDate.optional(), to: zDate.optional() });
const range = (q: { from?: string; to?: string }) => {
  const today = todayBusinessDate();
  return clampRange(q.from ?? monthStart(today), q.to ?? today);
};

financeRouter.get('/summary', requirePerm('finance.view'), (req, res) => {
  res.json(summary(range(query(req, rangeQuery))));
});

financeRouter.get('/series', requirePerm('finance.view'), (req, res) => {
  const q = query(req, rangeQuery.extend({ granularity: z.enum(['day', 'week', 'month']).default('day') }));
  const today = todayBusinessDate();
  const to = q.to ?? today;
  let from = q.from ?? addDays(to, q.granularity === 'day' ? 29 * -1 : q.granularity === 'week' ? -7 * 11 : -365);
  if (!q.from) from = q.granularity === 'week' ? weekStart(from) : q.granularity === 'month' ? monthStart(from) : from;
  const r = clampRange(from, to);
  res.json({ granularity: q.granularity, ...r, series: series(q.granularity, r.from, r.to) });
});

// ═══════════════ Catégories de dépenses ═══════════════
const catDto = (c: Record<string, any>) => ({ id: c.id, name: c.name, kind: c.kind as 'operating' | 'stock', isActive: !!c.is_active });

financeRouter.get('/categories', requirePerm('finance.view', 'expenses.manage'), (_req, res) => {
  res.json({ categories: (getDb().prepare('SELECT * FROM expense_categories ORDER BY is_active DESC, position, id').all() as Record<string, any>[]).map(catDto) });
});

financeRouter.post('/categories', requirePerm('expenses.manage'), (req, res) => {
  const b = body(req, z.object({ name: zReq(40), kind: z.enum(['operating', 'stock']).default('operating') }));
  const id = tx(() => {
    const db = getDb();
    if (db.prepare('SELECT 1 FROM expense_categories WHERE name = ? COLLATE NOCASE AND is_active = 1').get(b.name)) throw conflict('Une catégorie porte déjà ce nom.');
    const pos = ((db.prepare('SELECT COALESCE(MAX(position),0) AS m FROM expense_categories').get() as { m: number }).m ?? 0) + 1;
    const r = db.prepare('INSERT INTO expense_categories (name, kind, position, created_at) VALUES (?,?,?,?)').run(b.name, b.kind, pos, Date.now());
    logActivity({ user: req.user!, action: 'expense.category_create', entityType: 'expense_category', entityId: Number(r.lastInsertRowid), summary: `Catégorie de dépense « ${b.name} » créée`, ip: clientIp(req) });
    return Number(r.lastInsertRowid);
  });
  emitChange('finance', 'activity');
  res.status(201).json({ id });
});

financeRouter.patch('/categories/:id', requirePerm('expenses.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ name: zReq(40).optional(), isActive: z.boolean().optional() }));
  tx(() => {
    const db = getDb();
    const c = db.prepare('SELECT * FROM expense_categories WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!c) throw notFound('Catégorie introuvable.');
    db.prepare('UPDATE expense_categories SET name = ?, is_active = ? WHERE id = ?').run(b.name ?? c.name, b.isActive === undefined ? c.is_active : b.isActive ? 1 : 0, id);
    logActivity({ user: req.user!, action: 'expense.category_update', entityType: 'expense_category', entityId: id, summary: `Catégorie de dépense « ${b.name ?? c.name} » modifiée`, ip: clientIp(req) });
  });
  emitChange('finance', 'activity');
  res.json({ ok: true });
});

// ═══════════════ Dépenses ═══════════════
const expDto = (e: Record<string, any>) => ({
  id: e.id, categoryId: e.category_id, categoryName: e.category_name, categoryKind: e.category_kind, label: e.label, amount: e.amount, methodId: e.method_id, methodName: e.method_name, paidFromRegister: !!e.paid_from_register,
  supplierId: e.supplier_id, supplierName: e.supplier_name, date: e.expense_date, note: e.note, voided: !!e.voided, voidReason: e.void_reason, createdBy: e.user_name, createdAt: e.created_at,
});
const ESEL = `SELECT e.*, c.name AS category_name, c.kind AS category_kind, m.name AS method_name, s.name AS supplier_name, u.display_name AS user_name FROM expenses e
  JOIN expense_categories c ON c.id = e.category_id LEFT JOIN payment_methods m ON m.id = e.method_id LEFT JOIN suppliers s ON s.id = e.supplier_id LEFT JOIN users u ON u.id = e.created_by`;

financeRouter.get('/expenses', requirePerm('finance.view', 'expenses.manage'), (req, res) => {
  const q = query(req, rangeQuery.extend({ categoryId: z.coerce.number().int().optional(), q: z.string().trim().max(80).optional(), limit: z.coerce.number().int().min(1).max(500).default(50), offset: z.coerce.number().int().min(0).default(0) }));
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.from) { where.push('e.expense_date >= ?'); args.push(q.from); }
  if (q.to) { where.push('e.expense_date <= ?'); args.push(q.to); }
  if (q.categoryId) { where.push('e.category_id = ?'); args.push(q.categoryId); }
  if (q.q) { where.push('(e.label LIKE ? OR e.note LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM expenses e ${w}`).get(...args) as { n: number }).n;
  const sum = (db.prepare(`SELECT COALESCE(SUM(e.amount),0) AS n FROM expenses e ${w ? w + ' AND' : 'WHERE'} e.voided = 0`).get(...args) as { n: number }).n;
  const rows = db.prepare(`${ESEL} ${w} ORDER BY e.expense_date DESC, e.id DESC LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as Record<string, any>[];
  res.json({ total, sum, items: rows.map(expDto) });
});

const expSchema = z.object({
  categoryId: z.number().int().positive(),
  label: zReq(120),
  amount: zPosAmount,
  methodId: z.number().int().positive().nullable().optional(),
  paidFromRegister: z.boolean().default(false),
  supplierId: z.number().int().positive().nullable().optional(),
  date: zDate.optional(),
  note: zOpt(300),
});

function checkExpense(b: z.infer<typeof expSchema>) {
  const db = getDb();
  const c = db.prepare('SELECT is_active FROM expense_categories WHERE id = ?').get(b.categoryId) as { is_active: number } | undefined;
  if (!c || !c.is_active) throw badRequest('Catégorie de dépense inconnue.');
  if (b.methodId && !db.prepare('SELECT 1 FROM payment_methods WHERE id = ?').get(b.methodId)) throw badRequest('Moyen de paiement inconnu.');
  if (b.supplierId && !db.prepare('SELECT 1 FROM suppliers WHERE id = ?').get(b.supplierId)) throw badRequest('Fournisseur inconnu.');
}

financeRouter.post('/expenses', requirePerm('expenses.manage'), (req, res) => {
  const b = body(req, expSchema);
  const id = tx(() => {
    const db = getDb();
    checkExpense(b);
    const date = b.date ?? todayBusinessDate();
    if (date > addDays(todayBusinessDate(), 1)) throw badRequest('La date d’une dépense ne peut pas être dans le futur.');
    let methodId = b.methodId ?? null;
    let reg = null as ReturnType<typeof getOpenRegister> | null;
    if (b.paidFromRegister) {
      reg = getOpenRegister() ?? null;
      if (!reg) throw conflict('Ouvrez la caisse pour enregistrer une dépense payée avec le tiroir-caisse.');
      const cashM = db.prepare("SELECT id FROM payment_methods WHERE kind = 'cash' AND is_active = 1 ORDER BY position LIMIT 1").get() as { id: number } | undefined;
      methodId = cashM?.id ?? methodId;
      const exp = registerTotals(reg.id).expectedCash;
      if (b.amount > exp) throw conflict(`Le tiroir ne contient que ${formatAr(exp)} en théorie.`);
    }
    const now = Date.now();
    const r = db.prepare('INSERT INTO expenses (category_id, label, amount, method_id, paid_from_register, supplier_id, expense_date, note, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(b.categoryId, b.label, b.amount, methodId, b.paidFromRegister ? 1 : 0, b.supplierId ?? null, date, b.note || null, req.user!.id, now, now);
    const eid = Number(r.lastInsertRowid);
    if (reg) {
      const mv = db.prepare("INSERT INTO cash_movements (cash_session_id, kind, amount, reason, expense_id, created_by, created_at) VALUES (?, 'out', ?, ?, ?, ?, ?)").run(reg.id, b.amount, `Dépense : ${b.label}`, eid, req.user!.id, now);
      db.prepare('UPDATE expenses SET cash_movement_id = ? WHERE id = ?').run(Number(mv.lastInsertRowid), eid);
    }
    logActivity({ user: req.user!, action: 'expense.create', entityType: 'expense', entityId: eid, summary: `Dépense « ${b.label} » : ${formatAr(b.amount)}${b.paidFromRegister ? ' (prélevée dans la caisse)' : ''}`, ip: clientIp(req) });
    return eid;
  });
  emitChange('finance', 'cash', 'activity');
  res.status(201).json({ id });
});

financeRouter.put('/expenses/:id', requirePerm('expenses.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, expSchema);
  tx(() => {
    const db = getDb();
    const e = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!e) throw notFound('Dépense introuvable.');
    if (e.voided) throw conflict('Cette dépense est annulée.');
    checkExpense(b);
    if (e.cash_movement_id && (b.amount !== e.amount || !b.paidFromRegister)) throw conflict('Cette dépense a été prélevée dans la caisse : annulez-la puis ressaisissez-la pour changer le montant.');
    db.prepare('UPDATE expenses SET category_id=?, label=?, amount=?, method_id=?, supplier_id=?, expense_date=?, note=?, updated_at=? WHERE id=?').run(b.categoryId, b.label, b.amount, b.methodId ?? e.method_id, b.supplierId ?? null, b.date ?? e.expense_date, b.note || null, Date.now(), id);
    logActivity({ user: req.user!, action: 'expense.update', entityType: 'expense', entityId: id, summary: `Dépense « ${b.label} » modifiée (${formatAr(e.amount)} → ${formatAr(b.amount)})`, ip: clientIp(req) });
  });
  emitChange('finance', 'activity');
  res.json({ ok: true });
});

financeRouter.post('/expenses/:id/void', requirePerm('expenses.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ reason: zReason }));
  tx(() => {
    const db = getDb();
    const e = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!e) throw notFound('Dépense introuvable.');
    if (e.voided) throw conflict('Cette dépense est déjà annulée.');
    if (e.cash_movement_id) {
      const mv = db.prepare('SELECT cash_session_id FROM cash_movements WHERE id = ?').get(e.cash_movement_id) as { cash_session_id: number };
      const open = getOpenRegister();
      if (!open || open.id !== mv.cash_session_id) throw conflict('Le poste de caisse de cette dépense est clôturé : elle ne peut plus être annulée (saisissez une écriture de correction).');
      db.prepare("INSERT INTO cash_movements (cash_session_id, kind, amount, reason, expense_id, created_by, created_at) VALUES (?, 'in', ?, ?, ?, ?, ?)").run(open.id, e.amount, `Annulation de la dépense : ${e.label}`, id, req.user!.id, Date.now());
    }
    db.prepare('UPDATE expenses SET voided = 1, void_reason = ?, voided_by = ?, updated_at = ? WHERE id = ?').run(b.reason, req.user!.id, Date.now(), id);
    logActivity({ user: req.user!, action: 'expense.void', entityType: 'expense', entityId: id, summary: `Dépense « ${e.label} » (${formatAr(e.amount)}) annulée : ${b.reason}`, ip: clientIp(req) });
  });
  emitChange('finance', 'cash', 'activity');
  res.json({ ok: true });
});

// ═══════════════ Exports Excel / PDF ═══════════════
const plain = (n: number) => formatAr(n).replace(/[  ]/g, ' ');
const STREAM = { billiard: 'Billard', drink: 'Boissons', food: 'Restauration', other: 'Autres', discount: 'Remises' } as const;

financeRouter.get('/export', requirePerm('reports.export'), async (req, res) => {
  const q = query(req, rangeQuery.extend({ format: z.enum(['xlsx', 'pdf']) }));
  const r = range(q);
  const s = summary(r);
  const biz = getAllSettings().business;
  const db = getDb();
  const file = `tfpool-rapport-${r.from}_${r.to}.${q.format}`;
  logActivity({ user: req.user!, action: 'report.export', entityType: 'report', entityId: file, summary: `Rapport ${q.format.toUpperCase()} exporté (${r.from} → ${r.to})`, ip: clientIp(req) });

  const daily = series('day', r.from, r.to);
  if (q.format === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    wb.creator = `${biz.name} — logiciel de gestion`;
    wb.created = new Date();
    const head = (ws: ExcelJS.Worksheet) => { ws.getRow(1).font = { bold: true }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFBE64F' } }; ws.views = [{ state: 'frozen', ySplit: 1 }]; };
    const ar = '#,##0 "Ar"';
    const w1 = wb.addWorksheet('Synthèse');
    w1.columns = [{ header: 'Indicateur', width: 46 }, { header: 'Montant (Ar)', width: 20, style: { numFmt: ar } }, { header: 'Définition', width: 80 }];
    head(w1);
    const rows: [string, number | string, string][] = [
      [`Période`, `${r.from} au ${r.to}`, ''],
      ["Chiffre d'affaires (net des remises)", s.revenue.net, 'Lignes de facture non annulées, à la date de la prestation'],
      ...(['billiard', 'drink', 'food', 'other', 'discount'] as const).map((k): [string, number, string] => [`   dont ${STREAM[k]}`, s.revenue[k], '']),
      ['Encaissements nets', s.collected.total, 'Paiements − remboursements, à la date d’encaissement'],
      ['Reste dû (factures ouvertes de la période)', s.outstanding, 'CA facturé non encore encaissé'],
      ['Coût des marchandises vendues', s.cogs, 'Coût d’achat figé des produits vendus'],
      ['Dépenses d’exploitation', s.expenses.operating, 'Hors achats de stock'],
      ['BÉNÉFICE ESTIMÉ', s.estimatedProfit, 'CA − coût des marchandises − dépenses d’exploitation'],
      ['Achats de stock (entrées valorisées)', s.stockPurchases, 'Information : déjà reflété par le coût des marchandises vendues'],
      ['Dépenses « achats de stock » saisies', s.expenses.stockExpenses, ''],
      ['Pertes de stock (perdu / endommagé / périmé)', s.stockLosses, ''],
      ['RÉSULTAT DE TRÉSORERIE', s.treasuryResult, 'Encaissements − toutes les dépenses − achats de stock'],
    ];
    rows.forEach((x) => w1.addRow(x));
    w1.addRow([]);
    w1.addRow(['Encaissements par moyen de paiement']).font = { bold: true };
    s.collected.byMethod.forEach((m) => w1.addRow([m.name, m.net, `${m.count} opération(s)`]));
    w1.addRow([]);
    w1.addRow(['Dépenses par catégorie']).font = { bold: true };
    s.expenses.byCategory.forEach((c) => w1.addRow([c.name, c.total, c.kind === 'stock' ? 'achats de stock' : 'exploitation']));

    const w2 = wb.addWorksheet('Journalier');
    w2.columns = [{ header: 'Date', width: 14 }, { header: 'Chiffre d’affaires', width: 20, style: { numFmt: ar } }, { header: 'Encaissements', width: 18, style: { numFmt: ar } }, { header: 'Dépenses', width: 16, style: { numFmt: ar } }, { header: 'Bénéfice estimé', width: 18, style: { numFmt: ar } }];
    head(w2);
    daily.forEach((d) => w2.addRow([d.key, d.revenue, d.collected, d.expenses, d.profit]));

    const w3 = wb.addWorksheet('Ventes');
    w3.columns = [{ header: 'Date', width: 12 }, { header: 'Facture', width: 18 }, { header: 'Activité', width: 14 }, { header: 'Désignation', width: 40 }, { header: 'Qté', width: 8 }, { header: 'Prix unitaire', width: 14, style: { numFmt: ar } }, { header: 'Total', width: 14, style: { numFmt: ar } }, { header: 'Coût', width: 14, style: { numFmt: ar } }];
    head(w3);
    (db.prepare(`SELECT l.business_date, i.number, l.stream, l.label, l.qty, l.unit_price, l.total, l.unit_cost * l.qty AS cost FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.voided = 0 AND i.status <> 'void' AND l.business_date BETWEEN ? AND ? ORDER BY l.business_date, l.id`).all(r.from, r.to) as Record<string, any>[])
      .forEach((l) => w3.addRow([l.business_date, l.number, STREAM[l.stream as keyof typeof STREAM] ?? l.stream, l.label, l.qty, l.unit_price, l.total, l.cost]));

    const w4 = wb.addWorksheet('Paiements');
    w4.columns = [{ header: 'Date', width: 12 }, { header: 'Heure', width: 10 }, { header: 'Facture', width: 18 }, { header: 'Type', width: 14 }, { header: 'Moyen', width: 16 }, { header: 'Montant', width: 14, style: { numFmt: ar } }, { header: 'Statut', width: 10 }, { header: 'Employé', width: 18 }, { header: 'Référence / motif', width: 34 }];
    head(w4);
    (db.prepare(`SELECT p.business_date, p.created_at, i.number, p.kind, m.name AS method, p.amount, p.status, u.display_name AS user, COALESCE(p.reference, p.reason, p.void_reason, '') AS note FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN payment_methods m ON m.id = p.method_id JOIN users u ON u.id = p.created_by WHERE p.business_date BETWEEN ? AND ? ORDER BY p.created_at`).all(r.from, r.to) as Record<string, any>[])
      .forEach((p) => w4.addRow([p.business_date, new Date(p.created_at + 3 * 3600_000).toISOString().slice(11, 16), p.number, p.kind === 'refund' ? 'Remboursement' : 'Paiement', p.method, p.kind === 'refund' ? -p.amount : p.amount, p.status === 'voided' ? 'Annulé' : 'Valide', p.user, p.note]));

    const w5 = wb.addWorksheet('Dépenses');
    w5.columns = [{ header: 'Date', width: 12 }, { header: 'Catégorie', width: 22 }, { header: 'Libellé', width: 40 }, { header: 'Montant', width: 16, style: { numFmt: ar } }, { header: 'Moyen', width: 16 }, { header: 'Statut', width: 10 }, { header: 'Saisi par', width: 18 }];
    head(w5);
    (db.prepare(`${ESEL} WHERE e.expense_date BETWEEN ? AND ? ORDER BY e.expense_date, e.id`).all(r.from, r.to) as Record<string, any>[]).forEach((e) => w5.addRow([e.expense_date, e.category_name, e.label, e.amount, e.method_name ?? '', e.voided ? 'Annulée' : 'Valide', e.user_name]));

    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${file}"`, 'Cache-Control': 'no-store' });
    await wb.xlsx.write(res);
    res.end();
    return;
  }

  // ── PDF ──
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${file}"`, 'Cache-Control': 'no-store' });
  const doc = new PDFDocument({ size: 'A4', margin: 42, info: { Title: `Rapport ${biz.name} ${r.from} - ${r.to}`, Author: biz.name } });
  doc.pipe(res);
  const W = doc.page.width - 84;
  const line = (label: string, value: string, o: { bold?: boolean; indent?: number; color?: string } = {}) => {
    const y = doc.y;
    doc.font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(o.color ?? '#111');
    doc.text(label, 42 + (o.indent ?? 0), y, { width: W * 0.62 });
    doc.text(value, 42 + W * 0.62, y, { width: W * 0.38, align: 'right' });
    doc.moveDown(0.35);
  };
  const h2 = (t: string) => { doc.moveDown(0.8); doc.font('Helvetica-Bold').fontSize(12).fillColor('#111').text(t); doc.moveTo(42, doc.y + 2).lineTo(42 + W, doc.y + 2).strokeColor('#e0c800').lineWidth(1.2).stroke(); doc.moveDown(0.6); };
  doc.rect(42, 36, W, 50).fill('#101826');
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#FBE64F').text(biz.name, 56, 46);
  doc.font('Helvetica').fontSize(10).fillColor('#cfd6e0').text(`Rapport financier du ${r.from} au ${r.to}`, 56, 68);
  doc.y = 104;
  h2('Synthèse');
  line("Chiffre d'affaires (net des remises)", plain(s.revenue.net), { bold: true });
  (['billiard', 'drink', 'food', 'other', 'discount'] as const).filter((k) => s.revenue[k] !== 0).forEach((k) => line(STREAM[k], plain(s.revenue[k]), { indent: 14, color: '#444' }));
  line('Encaissements nets (paiements - remboursements)', plain(s.collected.total));
  line('Reste dû sur les factures de la période', plain(s.outstanding));
  line('Coût des marchandises vendues', plain(s.cogs));
  line("Dépenses d'exploitation", plain(s.expenses.operating));
  line('BENEFICE ESTIME', plain(s.estimatedProfit), { bold: true });
  doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#666').text("Bénéfice estimé = chiffre d'affaires - coût des marchandises vendues - dépenses d'exploitation.", { width: W });
  doc.moveDown(0.4);
  line('Achats de stock (entrées valorisées)', plain(s.stockPurchases), { color: '#444' });
  line('Pertes de stock', plain(s.stockLosses), { color: '#444' });
  line('RESULTAT DE TRESORERIE', plain(s.treasuryResult), { bold: true });
  doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#666').text('Résultat de trésorerie = encaissements - toutes les dépenses - achats de stock.', { width: W });
  h2('Encaissements par moyen de paiement');
  if (!s.collected.byMethod.length) line('Aucun encaissement', '-');
  s.collected.byMethod.forEach((m) => line(`${m.name} (${m.count})`, plain(m.net)));
  h2('Dépenses par catégorie');
  if (!s.expenses.byCategory.length) line('Aucune dépense', '-');
  s.expenses.byCategory.forEach((c) => line(`${c.name}${c.kind === 'stock' ? ' (achats de stock)' : ''}`, plain(c.total)));
  h2('Évolution journalière');
  const cols = [0, 0.2, 0.42, 0.62, 0.82];
  const row = (cells: string[], bold = false) => { const y = doc.y; doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor('#111'); cells.forEach((c, i) => doc.text(c, 42 + W * cols[i]!, y, { width: W * 0.2, align: i ? 'right' : 'left' })); doc.moveDown(0.25); };
  row(['Date', 'CA', 'Encaissé', 'Dépenses', 'Bénéfice est.'], true);
  daily.slice(0, 200).forEach((d) => { if (doc.y > doc.page.height - 60) { doc.addPage(); doc.y = 50; } row([d.key, plain(d.revenue), plain(d.collected), plain(d.expenses), plain(d.profit)]); });
  doc.font('Helvetica').fontSize(8).fillColor('#888').text(`Document généré le ${new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')} par ${req.user!.displayName}`, 42, doc.page.height - 50, { width: W, align: 'center' });
  doc.end();
});
