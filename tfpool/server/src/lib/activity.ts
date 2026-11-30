import { getDb } from '../db/connection';
import type { AuthUser } from '../auth/sessions';

export interface ActivityInput {
  user: Pick<AuthUser, 'id' | 'username'> | null;
  action: string;
  entityType?: string;
  entityId?: string | number | null;
  summary: string;
  detail?: unknown;
  ip?: string | null;
}

/** Journal d'activité : appelé à l'intérieur des transactions métier pour rester atomique avec l'opération. */
export function logActivity(a: ActivityInput) {
  getDb()
    .prepare(
      `INSERT INTO activity_log (at, user_id, username, action, entity_type, entity_id, summary, detail, ip)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      Date.now(),
      a.user?.id ?? null,
      a.user?.username ?? null,
      a.action,
      a.entityType ?? null,
      a.entityId != null ? String(a.entityId) : null,
      a.summary,
      a.detail !== undefined ? JSON.stringify(a.detail) : null,
      a.ip ?? null,
    );
}
