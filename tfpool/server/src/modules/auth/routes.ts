import { Router, type Request } from 'express';
import { getDb, tx } from '../../db/connection';
import { APP_VERSION, config } from '../../config';
import { AppError, badRequest, unauthorized } from '../../lib/errors';
import { body, z, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { dummyVerify, hashPassword, validatePasswordStrength, verifyPassword } from '../../auth/password';
import {
  clearSessionCookie, clientIp, createAuthSession, revokeSession, revokeUserSessions, setSessionCookie,
  type AuthUser,
} from '../../auth/sessions';
import { requireAuth } from '../../auth/middleware';
import { getAllSettings } from '../settings/service';
import { emitChange } from '../../lib/realtime';

export const authRouter = Router();

const loginHistory = (req: Request, event: string, success: boolean, username: string | null, userId: number | null, detail?: string) =>
  getDb()
    .prepare('INSERT INTO login_history (at, user_id, username, event, success, ip, user_agent, detail) VALUES (?,?,?,?,?,?,?,?)')
    .run(Date.now(), userId, username, event, success ? 1 : 0, clientIp(req), (req.get('user-agent') ?? '').slice(0, 250), detail ?? null);

export const needsSetup = () => (getDb().prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n === 0;

/** Infos publiques (écran de connexion) : jamais de donnée sensible. */
authRouter.get('/public-info', (_req, res) => {
  const s = getAllSettings();
  res.json({ name: s.business.name, tagline: s.business.tagline, needsSetup: needsSetup(), version: APP_VERSION });
});

const setupSchema = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/, "Identifiant : 3 à 30 caractères (lettres, chiffres, . _ -)."),
  displayName: zReq(80),
  password: z.string().min(1),
});

/** Premier lancement : création du compte gérant. Refusé dès qu'un utilisateur existe. Aucun mot de passe par défaut. */
authRouter.post('/setup', async (req, res) => {
  const b = body(req, setupSchema);
  const weak = validatePasswordStrength(b.password, b.username);
  if (weak) throw badRequest(weak);
  const hash = await hashPassword(b.password);
  const userId = tx(() => {
    if (!needsSetup()) throw new AppError(409, 'already_setup', 'Le logiciel est déjà configuré.');
    const db = getDb();
    const role = db.prepare("SELECT id FROM roles WHERE key = 'admin'").get() as { id: number };
    const now = Date.now();
    const r = db
      .prepare('INSERT INTO users (username, display_name, role_id, password_hash, created_at, updated_at) VALUES (?,?,?,?,?,?)')
      .run(b.username, b.displayName, role.id, hash, now, now);
    const id = Number(r.lastInsertRowid);
    logActivity({ user: { id, username: b.username }, action: 'setup.admin_created', entityType: 'user', entityId: id, summary: `Compte gérant « ${b.username} » créé (premier lancement)`, ip: clientIp(req) });
    return id;
  });
  const { token } = createAuthSession(userId, req);
  setSessionCookie(req, res, token);
  loginHistory(req, 'login', true, b.username, userId, 'premier lancement');
  res.status(201).json({ ok: true });
});

const loginSchema = z.object({ username: z.string().trim().min(1).max(60), password: z.string().min(1).max(200) });

authRouter.post('/login', async (req, res) => {
  const b = body(req, loginSchema);
  const db = getDb();
  const ip = clientIp(req);

  // Limitation par IP : au plus 25 échecs / 15 min.
  const ipFails = (db.prepare("SELECT COUNT(*) AS n FROM login_history WHERE ip = ? AND success = 0 AND event IN ('failed','locked') AND at > ?").get(ip, Date.now() - 15 * 60_000) as { n: number }).n;
  if (ipFails >= 25) throw new AppError(429, 'too_many_attempts', 'Trop de tentatives. Réessayez dans quelques minutes.');

  const user = db.prepare('SELECT id, username, password_hash, is_active, failed_attempts, locked_until FROM users WHERE username = ?').get(b.username) as
    | { id: number; username: string; password_hash: string; is_active: number; failed_attempts: number; locked_until: number | null }
    | undefined;

  if (!user) {
    await dummyVerify(b.password);
    loginHistory(req, 'failed', false, b.username, null, 'identifiant inconnu');
    throw unauthorized('Identifiant ou mot de passe incorrect.');
  }
  if (user.locked_until && user.locked_until > Date.now()) {
    loginHistory(req, 'locked', false, user.username, user.id, 'compte temporairement verrouillé');
    const mins = Math.ceil((user.locked_until - Date.now()) / 60_000);
    throw new AppError(429, 'locked', `Compte verrouillé après plusieurs échecs. Réessayez dans ${mins} min.`);
  }
  const ok = await verifyPassword(b.password, user.password_hash);
  if (!ok) {
    const fails = user.failed_attempts + 1;
    const lock = fails >= config.loginMaxFailures ? Date.now() + config.loginLockMinutes * 60_000 : null;
    db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run(lock ? 0 : fails, lock, user.id);
    loginHistory(req, 'failed', false, user.username, user.id, lock ? 'verrouillage déclenché' : 'mot de passe incorrect');
    throw unauthorized('Identifiant ou mot de passe incorrect.');
  }
  if (!user.is_active) {
    loginHistory(req, 'failed', false, user.username, user.id, 'compte désactivé');
    throw new AppError(403, 'inactive', 'Ce compte est désactivé. Contactez le gérant.');
  }
  db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').run(Date.now(), user.id);
  const { token } = createAuthSession(user.id, req);
  setSessionCookie(req, res, token);
  loginHistory(req, 'login', true, user.username, user.id);
  logActivity({ user: { id: user.id, username: user.username }, action: 'auth.login', entityType: 'user', entityId: user.id, summary: `Connexion de ${user.username}`, ip });
  emitChange('activity', 'users');
  res.json({ ok: true });
});

authRouter.post('/logout', (req, res) => {
  if (req.user && req.authSessionId) {
    revokeSession(req.authSessionId);
    loginHistory(req, 'logout', true, req.user.username, req.user.id);
    logActivity({ user: req.user, action: 'auth.logout', entityType: 'user', entityId: req.user.id, summary: `Déconnexion de ${req.user.username}`, ip: clientIp(req) });
    emitChange('activity', 'users');
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

export const publicUser = (u: AuthUser) => ({
  id: u.id,
  username: u.username,
  displayName: u.displayName,
  roleKey: u.roleKey,
  roleName: u.roleName,
  permissions: u.permissions,
  mustChangePassword: u.mustChangePassword,
});

authRouter.get('/me', requireAuth, (req, res) => {
  const s = getAllSettings();
  res.json({
    user: publicUser(req.user!),
    business: s.business,
    ticket: s.ticket,
    cash: { allowPartialPayment: s.cash.allowPartialPayment, requireOpenRegister: s.cash.requireOpenRegister },
    loyalty: s.loyalty,
    orders: s.orders,
    reservations: s.reservations,
    logoFile: s.appearance.logoFile,
    serverTime: Date.now(),
  });
});

const changePwSchema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1) });

authRouter.post('/change-password', requireAuth, async (req, res) => {
  const b = body(req, changePwSchema);
  const u = req.user!;
  const row = getDb().prepare('SELECT password_hash FROM users WHERE id = ?').get(u.id) as { password_hash: string };
  if (!(await verifyPassword(b.currentPassword, row.password_hash))) throw new AppError(400, 'bad_password', 'Mot de passe actuel incorrect.');
  const weak = validatePasswordStrength(b.newPassword, u.username);
  if (weak) throw badRequest(weak);
  if (b.currentPassword === b.newPassword) throw badRequest("Le nouveau mot de passe doit être différent de l'ancien.");
  const hash = await hashPassword(b.newPassword);
  tx(() => {
    getDb().prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?').run(hash, Date.now(), u.id);
    revokeUserSessions(u.id, req.authSessionId);
    logActivity({ user: u, action: 'auth.password_changed', entityType: 'user', entityId: u.id, summary: `${u.username} a changé son mot de passe`, ip: clientIp(req) });
  });
  res.json({ ok: true });
});
