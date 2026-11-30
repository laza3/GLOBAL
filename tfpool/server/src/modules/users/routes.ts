import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zReq, zOpt } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp, revokeUserSessions } from '../../auth/sessions';
import { hashPassword, validatePasswordStrength } from '../../auth/password';
import { requirePerm } from '../../auth/middleware';
import { PERMISSION_DEFS, isPermissionKey } from '@shared/permissions';
import { emitChange } from '../../lib/realtime';

export const usersRouter = Router();
export const rolesRouter = Router();
export const activityRouter = Router();

interface UserRow {
  id: number; username: string; display_name: string; phone: string | null; role_id: number; role_key: string; role_name: string;
  is_active: number; must_change_password: number; last_login_at: number | null; created_at: number; online_at: number | null;
}

const listUsers = () =>
  (getDb()
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.phone, u.role_id, r.key AS role_key, r.name AS role_name, u.is_active,
              u.must_change_password, u.last_login_at, u.created_at,
              (SELECT MAX(last_seen_at) FROM auth_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > ?) AS online_at
       FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.is_active DESC, u.display_name COLLATE NOCASE`,
    )
    .all(Date.now()) as UserRow[]).map((u) => ({
    id: u.id, username: u.username, displayName: u.display_name, phone: u.phone, roleId: u.role_id, roleKey: u.role_key, roleName: u.role_name,
    isActive: !!u.is_active, mustChangePassword: !!u.must_change_password, lastLoginAt: u.last_login_at, createdAt: u.created_at,
    onlineAt: u.online_at && Date.now() - u.online_at < 5 * 60_000 ? u.online_at : null,
  }));

usersRouter.get('/', requirePerm('users.view'), (_req, res) => {
  res.json({ users: listUsers() });
});

const usernameSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/, 'Identifiant : 3 à 30 caractères (lettres, chiffres, . _ -).');

const createSchema = z.object({
  username: usernameSchema,
  displayName: zReq(80),
  roleId: z.number().int().positive(),
  phone: zOpt(40),
  password: z.string().min(1),
  mustChangePassword: z.boolean().default(true),
});

const activeAdminCount = (excludeUserId?: number) =>
  (getDb()
    .prepare("SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'admin' AND u.is_active = 1 AND u.id <> ?")
    .get(excludeUserId ?? 0) as { n: number }).n;

usersRouter.post('/', requirePerm('users.manage'), async (req, res) => {
  const b = body(req, createSchema);
  const weak = validatePasswordStrength(b.password, b.username);
  if (weak) throw badRequest(weak);
  const hash = await hashPassword(b.password);
  const id = tx(() => {
    const db = getDb();
    if (!db.prepare('SELECT 1 FROM roles WHERE id = ?').get(b.roleId)) throw badRequest('Rôle inconnu.');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(b.username)) throw conflict('Cet identifiant est déjà utilisé.');
    const now = Date.now();
    const r = db
      .prepare('INSERT INTO users (username, display_name, role_id, password_hash, phone, must_change_password, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(b.username, b.displayName, b.roleId, hash, b.phone || null, b.mustChangePassword ? 1 : 0, now, now);
    const uid = Number(r.lastInsertRowid);
    logActivity({ user: req.user!, action: 'user.create', entityType: 'user', entityId: uid, summary: `Compte « ${b.username} » créé`, detail: { roleId: b.roleId }, ip: clientIp(req) });
    return uid;
  });
  emitChange('users', 'activity');
  res.status(201).json({ id });
});

const updateSchema = z.object({
  displayName: zReq(80).optional(),
  roleId: z.number().int().positive().optional(),
  phone: zOpt(40),
  isActive: z.boolean().optional(),
});

usersRouter.patch('/:id', requirePerm('users.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, updateSchema);
  tx(() => {
    const db = getDb();
    const cur = db.prepare('SELECT u.*, r.key AS role_key FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?').get(id) as
      | { id: number; username: string; role_id: number; role_key: string; is_active: number }
      | undefined;
    if (!cur) throw notFound('Compte introuvable.');
    let newRoleKey = cur.role_key;
    if (b.roleId !== undefined) {
      const role = db.prepare('SELECT key FROM roles WHERE id = ?').get(b.roleId) as { key: string } | undefined;
      if (!role) throw badRequest('Rôle inconnu.');
      newRoleKey = role.key;
    }
    const nextActive = b.isActive ?? !!cur.is_active;
    // Garde-fous : on ne peut jamais retirer le dernier administrateur actif, ni se désactiver soi-même.
    const stillAdmin = newRoleKey === 'admin' && nextActive;
    if (cur.role_key === 'admin' && cur.is_active && !stillAdmin && activeAdminCount(id) === 0)
      throw conflict('Impossible : il doit rester au moins un administrateur actif.');
    if (id === req.user!.id && b.isActive === false) throw conflict('Vous ne pouvez pas désactiver votre propre compte.');

    const sets: string[] = [];
    const vals: unknown[] = [];
    if (b.displayName !== undefined) { sets.push('display_name = ?'); vals.push(b.displayName); }
    if (b.roleId !== undefined) { sets.push('role_id = ?'); vals.push(b.roleId); }
    if (b.phone !== undefined) { sets.push('phone = ?'); vals.push(b.phone || null); }
    if (b.isActive !== undefined) { sets.push('is_active = ?'); vals.push(b.isActive ? 1 : 0); }
    if (!sets.length) return;
    sets.push('updated_at = ?'); vals.push(Date.now());
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    if (b.isActive === false || b.roleId !== undefined) revokeUserSessions(id); // droits modifiés ⇒ reconnexion
    const action = b.isActive === false ? 'user.deactivate' : b.isActive === true && !cur.is_active ? 'user.activate' : 'user.update';
    logActivity({ user: req.user!, action, entityType: 'user', entityId: id, summary: `Compte « ${cur.username} » : ${action === 'user.deactivate' ? 'désactivé' : action === 'user.activate' ? 'réactivé' : 'modifié'}`, detail: b, ip: clientIp(req) });
  });
  emitChange('users', 'activity');
  res.json({ ok: true });
});

usersRouter.post('/:id/reset-password', requirePerm('users.manage'), async (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ password: z.string().min(1) }));
  const u = getDb().prepare('SELECT username FROM users WHERE id = ?').get(id) as { username: string } | undefined;
  if (!u) throw notFound('Compte introuvable.');
  const weak = validatePasswordStrength(b.password, u.username);
  if (weak) throw badRequest(weak);
  const hash = await hashPassword(b.password);
  tx(() => {
    getDb().prepare('UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?').run(hash, Date.now(), id);
    revokeUserSessions(id);
    logActivity({ user: req.user!, action: 'user.password_reset', entityType: 'user', entityId: id, summary: `Mot de passe de « ${u.username} » réinitialisé`, ip: clientIp(req) });
  });
  res.json({ ok: true });
});

// ───────────── Rôles & permissions ─────────────
rolesRouter.get('/permissions', requirePerm('users.view', 'roles.manage'), (_req, res) => {
  res.json({ permissions: PERMISSION_DEFS });
});

rolesRouter.get('/', requirePerm('users.view', 'roles.manage'), (_req, res) => {
  const rows = getDb()
    .prepare('SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS user_count FROM roles r ORDER BY r.is_system DESC, r.id')
    .all() as { id: number; key: string; name: string; description: string; is_system: number; permissions: string; user_count: number }[];
  res.json({
    roles: rows.map((r) => ({
      id: r.id, key: r.key, name: r.name, description: r.description, isSystem: !!r.is_system,
      permissions: JSON.parse(r.permissions) as string[], userCount: r.user_count,
    })),
  });
});

const permsSchema = z.array(z.string()).transform((a) => [...new Set(a)]).refine((a) => a.every(isPermissionKey), 'Permission inconnue.');
const roleSchema = z.object({ name: zReq(60), description: z.string().trim().max(200).default(''), permissions: permsSchema });

rolesRouter.post('/', requirePerm('roles.manage'), (req, res) => {
  const b = body(req, roleSchema);
  const id = tx(() => {
    const db = getDb();
    const key = 'custom_' + Date.now().toString(36);
    const now = Date.now();
    const r = db.prepare('INSERT INTO roles (key, name, description, is_system, permissions, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(key, b.name, b.description, 0, JSON.stringify(b.permissions), now, now);
    const rid = Number(r.lastInsertRowid);
    logActivity({ user: req.user!, action: 'role.create', entityType: 'role', entityId: rid, summary: `Rôle « ${b.name} » créé`, detail: { permissions: b.permissions }, ip: clientIp(req) });
    return rid;
  });
  emitChange('users');
  res.status(201).json({ id });
});

rolesRouter.patch('/:id', requirePerm('roles.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, roleSchema.partial());
  tx(() => {
    const db = getDb();
    const cur = db.prepare('SELECT * FROM roles WHERE id = ?').get(id) as { name: string; key: string; permissions: string; is_system: number } | undefined;
    if (!cur) throw notFound('Rôle introuvable.');
    if (cur.key === 'admin') throw conflict("Le rôle Administrateur est verrouillé : il possède toujours toutes les permissions.");
    const name = b.name ?? cur.name;
    const perms = b.permissions ?? (JSON.parse(cur.permissions) as string[]);
    db.prepare('UPDATE roles SET name = ?, description = COALESCE(?, description), permissions = ?, updated_at = ? WHERE id = ?').run(name, b.description ?? null, JSON.stringify(perms), Date.now(), id);
    // Les utilisateurs de ce rôle doivent se reconnecter pour que les nouveaux droits s'appliquent à l'interface.
    const before = JSON.parse(cur.permissions) as string[];
    logActivity({
      user: req.user!, action: 'role.update', entityType: 'role', entityId: id, summary: `Rôle « ${name} » modifié`,
      detail: { added: perms.filter((p) => !before.includes(p)), removed: before.filter((p) => !perms.includes(p)) }, ip: clientIp(req),
    });
  });
  emitChange('users', 'activity');
  res.json({ ok: true });
});

rolesRouter.delete('/:id', requirePerm('roles.manage'), (req, res) => {
  const id = intParam(req);
  tx(() => {
    const db = getDb();
    const cur = db.prepare('SELECT key, name, is_system FROM roles WHERE id = ?').get(id) as { key: string; name: string; is_system: number } | undefined;
    if (!cur) throw notFound('Rôle introuvable.');
    if (cur.is_system || ['admin', 'cashier', 'employee'].includes(cur.key)) throw conflict('Les rôles fournis ne peuvent pas être supprimés.');
    if ((db.prepare('SELECT COUNT(*) AS n FROM users WHERE role_id = ?').get(id) as { n: number }).n > 0) throw conflict('Ce rôle est encore attribué à des comptes.');
    db.prepare('DELETE FROM roles WHERE id = ?').run(id);
    logActivity({ user: req.user!, action: 'role.delete', entityType: 'role', entityId: id, summary: `Rôle « ${cur.name} » supprimé`, ip: clientIp(req) });
  });
  emitChange('users', 'activity');
  res.json({ ok: true });
});

// ───────────── Journal d'activité & connexions ─────────────
const activityQuery = z.object({
  q: z.string().trim().max(100).optional(),
  userId: z.coerce.number().int().optional(),
  action: z.string().trim().max(60).optional(),
  from: z.coerce.number().int().optional(),
  to: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

activityRouter.get('/', requirePerm('activity.view'), (req, res) => {
  const q = query(req, activityQuery);
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.q) { where.push('(summary LIKE ? OR username LIKE ? OR action LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`); }
  if (q.userId) { where.push('user_id = ?'); args.push(q.userId); }
  if (q.action) { where.push('action LIKE ?'); args.push(`${q.action}%`); }
  if (q.from) { where.push('at >= ?'); args.push(q.from); }
  if (q.to) { where.push('at < ?'); args.push(q.to); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM activity_log ${w}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT * FROM activity_log ${w} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as {
    id: number; at: number; user_id: number | null; username: string | null; action: string; entity_type: string | null; entity_id: string | null; summary: string; detail: string | null;
  }[];
  res.json({
    total,
    items: rows.map((r) => ({
      id: r.id, at: r.at, userId: r.user_id, username: r.username, action: r.action, entityType: r.entity_type, entityId: r.entity_id,
      summary: r.summary, detail: r.detail ? JSON.parse(r.detail) : null,
    })),
  });
});

/** Activité récente allégée (tableau de bord) : accessible avec dashboard.view, sans détails sensibles. */
activityRouter.get('/recent', requirePerm('dashboard.view', 'activity.view'), (req, res) => {
  const rows = getDb()
    .prepare(`SELECT id, at, username, action, summary FROM activity_log WHERE action NOT LIKE 'settings.%' AND action NOT LIKE 'user.%' AND action NOT LIKE 'role.%' ORDER BY at DESC, id DESC LIMIT 15`)
    .all() as { id: number; at: number; username: string | null; action: string; summary: string }[];
  // Les employés sans droit financier ne voient pas les montants des paiements dans le fil d'activité.
  const canSeeMoney = req.user!.permissions.includes('cash.view') || req.user!.permissions.includes('finance.view');
  res.json({
    items: rows.map((r) => ({
      id: r.id, at: r.at, username: r.username, action: r.action,
      summary: !canSeeMoney && /^(payment|refund|cash|expense|invoice)\./.test(r.action) ? 'Opération de caisse' : r.summary,
    })),
  });
});

activityRouter.get('/logins', requirePerm('activity.view'), (req, res) => {
  const q = query(req, z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0), username: z.string().trim().max(60).optional() }));
  const w = q.username ? 'WHERE username = ?' : '';
  const args = q.username ? [q.username] : [];
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM login_history ${w}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT * FROM login_history ${w} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as {
    id: number; at: number; username: string | null; event: string; success: number; ip: string | null; user_agent: string | null; detail: string | null;
  }[];
  res.json({ total, items: rows.map((r) => ({ id: r.id, at: r.at, username: r.username, event: r.event, success: !!r.success, ip: r.ip, userAgent: r.user_agent, detail: r.detail })) });
});
