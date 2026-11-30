import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { getDb } from '../db/connection';
import { config } from '../config';
import { ALL_PERMISSIONS } from '@shared/permissions';

export const COOKIE_NAME = 'tfpool_sid';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  roleId: number;
  roleKey: string;
  roleName: string;
  permissions: string[];
  mustChangePassword: boolean;
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? '';
}

export function createAuthSession(userId: number, req: Request): { token: string; expiresAt: number } {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const expiresAt = now + config.sessionIdleHours * 3_600_000;
  getDb()
    .prepare('INSERT INTO auth_sessions (id, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?,?,?,?,?,?,?)')
    .run(sha256(token), userId, now, now, expiresAt, clientIp(req), (req.get('user-agent') ?? '').slice(0, 250));
  return { token, expiresAt };
}

export function setSessionCookie(req: Request, res: Response, token: string) {
  const secure = req.secure || req.get('x-forwarded-proto') === 'https';
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: config.sessionMaxDays * 86_400_000,
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

export function readCookie(req: Request, name: string): string | null {
  const h = req.headers.cookie;
  if (!h) return null;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

interface Row {
  sid: string;
  expires_at: number;
  created_at: number;
  last_seen_at: number;
  id: number;
  username: string;
  display_name: string;
  is_active: number;
  must_change_password: number;
  role_id: number;
  role_key: string;
  role_name: string;
  permissions: string;
}

/** Retrouve l'utilisateur d'un jeton ; prolonge la session (glissante, écriture au plus 1×/min). */
export function resolveSession(token: string | null): { user: AuthUser; sid: string } | null {
  if (!token) return null;
  const db = getDb();
  const sid = sha256(token);
  const row = db
    .prepare(
      `SELECT s.id AS sid, s.expires_at, s.created_at, s.last_seen_at, u.id, u.username, u.display_name, u.is_active, u.must_change_password,
              r.id AS role_id, r.key AS role_key, r.name AS role_name, r.permissions
       FROM auth_sessions s JOIN users u ON u.id = s.user_id JOIN roles r ON r.id = u.role_id
       WHERE s.id = ? AND s.revoked_at IS NULL`,
    )
    .get(sid) as Row | undefined;
  if (!row) return null;
  const now = Date.now();
  if (!row.is_active || row.expires_at < now || row.created_at + config.sessionMaxDays * 86_400_000 < now) {
    db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ?').run(now, sid);
    return null;
  }
  if (now - row.last_seen_at > 60_000) {
    db.prepare('UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(now, now + config.sessionIdleHours * 3_600_000, sid);
  }
  return {
    sid,
    user: {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      roleId: row.role_id,
      roleKey: row.role_key,
      roleName: row.role_name,
      // Le rôle « admin » est verrouillé : toujours toutes les permissions (même après ajout de nouvelles permissions).
      permissions: row.role_key === 'admin' ? [...ALL_PERMISSIONS] : (JSON.parse(row.permissions) as string[]),
      mustChangePassword: !!row.must_change_password,
    },
  };
}

export function revokeSession(sid: string) {
  getDb().prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(Date.now(), sid);
}

export function revokeUserSessions(userId: number, exceptSid?: string) {
  getDb()
    .prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?')
    .run(Date.now(), userId, exceptSid ?? '');
}

export function purgeOldSessions() {
  const cutoff = Date.now() - 90 * 86_400_000;
  getDb().prepare('DELETE FROM auth_sessions WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR expires_at < ?').run(cutoff, cutoff);
}
