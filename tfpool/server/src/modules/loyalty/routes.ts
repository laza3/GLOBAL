import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, z, zOpt, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { formatAr, roundTo } from '@shared/money';
import { addLine, getInvoice, recalcInvoice } from '../cash/service';
import { getSetting } from '../settings/service';
import { addLedger } from './service';

export const loyaltyRouter = Router(); // /api/loyalty

const rewardDto = (r: Record<string, any>) => ({ id: r.id, name: r.name, description: r.description, pointsCost: r.points_cost, discountKind: r.discount_kind as 'fixed' | 'percent', value: r.value, isActive: !!r.is_active });

loyaltyRouter.get('/rewards', requirePerm('customers.view', 'discounts.apply', 'loyalty.manage'), (_req, res) => {
  res.json({ rewards: (getDb().prepare('SELECT * FROM loyalty_rewards ORDER BY is_active DESC, points_cost, id').all() as Record<string, any>[]).map(rewardDto), settings: getSetting('loyalty') });
});

const rewardSchema = z.object({
  name: zReq(80),
  description: zOpt(200),
  pointsCost: z.number().int().min(1).max(1_000_000),
  discountKind: z.enum(['fixed', 'percent']),
  value: z.number().int().min(1).max(1_000_000_000),
}).refine((r) => r.discountKind !== 'percent' || r.value <= 100, { message: 'Un pourcentage ne peut pas dépasser 100.', path: ['value'] });

loyaltyRouter.post('/rewards', requirePerm('loyalty.manage'), (req, res) => {
  const b = body(req, rewardSchema);
  const id = tx(() => {
    const r = getDb().prepare('INSERT INTO loyalty_rewards (name, description, points_cost, discount_kind, value, created_at) VALUES (?,?,?,?,?,?)').run(b.name, b.description || null, b.pointsCost, b.discountKind, b.value, Date.now());
    logActivity({ user: req.user!, action: 'loyalty.reward_create', entityType: 'reward', entityId: Number(r.lastInsertRowid), summary: `Récompense « ${b.name} » créée (${b.pointsCost} points)`, ip: clientIp(req) });
    return Number(r.lastInsertRowid);
  });
  emitChange('loyalty', 'activity');
  res.status(201).json({ id });
});

loyaltyRouter.put('/rewards/:id', requirePerm('loyalty.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, rewardSchema.and(z.object({ isActive: z.boolean().default(true) })));
  tx(() => {
    if (!getDb().prepare('SELECT 1 FROM loyalty_rewards WHERE id = ?').get(id)) throw notFound('Récompense introuvable.');
    getDb().prepare('UPDATE loyalty_rewards SET name=?, description=?, points_cost=?, discount_kind=?, value=?, is_active=? WHERE id=?').run(b.name, b.description || null, b.pointsCost, b.discountKind, b.value, b.isActive ? 1 : 0, id);
    logActivity({ user: req.user!, action: 'loyalty.reward_update', entityType: 'reward', entityId: id, summary: `Récompense « ${b.name} » modifiée`, ip: clientIp(req) });
  });
  emitChange('loyalty', 'activity');
  res.json({ ok: true });
});

/** Utiliser des points : crée une remise sur la facture (ligne « remise » rattachée à la récompense) et débite les points. */
loyaltyRouter.post('/redeem', requirePerm('discounts.apply', 'loyalty.manage'), (req, res) => {
  const b = body(req, z.object({ customerId: z.number().int().positive(), rewardId: z.number().int().positive(), invoiceId: z.number().int().positive() }));
  tx(() => {
    const db = getDb();
    if (!getSetting('loyalty').enabled) throw conflict("Le programme de fidélité n'est pas activé.");
    const c = db.prepare('SELECT * FROM customers WHERE id = ? AND is_active = 1').get(b.customerId) as { id: number; name: string; loyalty_points: number } | undefined;
    if (!c) throw notFound('Client introuvable.');
    const r = db.prepare('SELECT * FROM loyalty_rewards WHERE id = ?').get(b.rewardId) as Record<string, any> | undefined;
    if (!r || !r.is_active) throw notFound('Récompense indisponible.');
    if (c.loyalty_points < r.points_cost) throw conflict(`Points insuffisants : ${c.loyalty_points} disponibles, ${r.points_cost} nécessaires.`);
    const inv = getInvoice(b.invoiceId);
    if (inv.status !== 'open') throw conflict('La récompense ne peut être appliquée que sur une facture ouverte.');
    if (inv.customer_id && inv.customer_id !== c.id) throw conflict('Cette facture appartient à un autre client.');
    if (db.prepare('SELECT 1 FROM invoice_lines WHERE invoice_id = ? AND reward_id = ? AND voided = 0').get(inv.id, r.id)) throw conflict('Cette récompense est déjà appliquée sur la facture.');
    const room = Math.max(0, inv.subtotal + inv.discount_total);
    let amount = r.discount_kind === 'percent' ? roundTo((inv.subtotal * r.value) / 100, getSetting('cash').discountRounding) : r.value;
    amount = Math.min(amount, room);
    if (amount <= 0) throw badRequest("Cette récompense ne s'applique à aucun montant de la facture.");
    if (inv.paid_amount > inv.total - amount) throw conflict('Des paiements dépassent déjà le nouveau total : remboursez d’abord.');
    if (!inv.customer_id) db.prepare('UPDATE invoices SET customer_id = ?, customer_name = ? WHERE id = ?').run(c.id, c.name, inv.id);
    addLine({ invoiceId: inv.id, kind: 'discount', stream: 'discount', label: `Fidélité — ${r.name}`, unitPrice: -amount, rewardId: r.id, userId: req.user!.id });
    addLedger(c.id, -r.points_cost, 'redeem', { invoiceId: inv.id, rewardId: r.id, note: r.name, userId: req.user!.id });
    recalcInvoice(inv.id);
    logActivity({ user: req.user!, action: 'loyalty.redeem', entityType: 'customer', entityId: c.id, summary: `${c.name} utilise « ${r.name} » (−${r.points_cost} pts) : remise de ${formatAr(amount)} sur ${inv.number}`, ip: clientIp(req) });
  });
  emitChange('loyalty', 'customers', 'invoices', 'cash', 'dashboard', 'activity');
  res.json({ ok: true });
});

loyaltyRouter.post('/customers/:id/adjust', requirePerm('loyalty.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ points: z.number().int().min(-1_000_000).max(1_000_000).refine((n) => n !== 0, 'Indiquez un nombre de points non nul.'), note: z.string().trim().min(3, 'Un motif est obligatoire.').max(200) }));
  tx(() => {
    const c = getDb().prepare('SELECT name, loyalty_points FROM customers WHERE id = ?').get(id) as { name: string; loyalty_points: number } | undefined;
    if (!c) throw notFound('Client introuvable.');
    if (c.loyalty_points + b.points < 0) throw conflict('Le solde de points ne peut pas devenir négatif.');
    addLedger(id, b.points, 'adjust', { note: b.note, userId: req.user!.id });
    logActivity({ user: req.user!, action: 'loyalty.adjust', entityType: 'customer', entityId: id, summary: `Points de ${c.name} : ${b.points > 0 ? '+' : ''}${b.points} (${b.note})`, ip: clientIp(req) });
  });
  emitChange('loyalty', 'customers', 'activity');
  res.json({ ok: true });
});
