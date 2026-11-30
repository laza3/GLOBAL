import './setup';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { closeDb, openDatabase, setDb, getDb } from '../src/db/connection';
import { migrate } from '../src/db/migrate';
import { seedDefaults } from '../src/db/seed';
import { createApp } from '../src/app';
import { invalidateSettingsCache } from '../src/modules/settings/service';
import { closeAllStreams } from '../src/lib/realtime';
import { hashPassword } from '../src/auth/password';

export interface Res<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

export class Client {
  cookie = '';
  constructor(private base: string) {}

  async req<T = any>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<Res<T>> {
    const headers: Record<string, string> = { 'x-tf-client': '1', ...extraHeaders };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.cookie) headers.cookie = this.cookie;
    const r = await fetch(this.base + '/api' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = r.headers.get('set-cookie');
    if (set) {
      const m = /tfpool_sid=([^;]*)/.exec(set);
      if (m) this.cookie = m[1] ? `tfpool_sid=${m[1]}` : '';
    }
    const text = await r.text();
    let parsed: any = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* non JSON */
    }
    return { status: r.status, body: parsed, headers: r.headers };
  }
  get = <T = any>(p: string) => this.req<T>('GET', p);
  post = <T = any>(p: string, b: unknown = {}) => this.req<T>('POST', p, b);
  put = <T = any>(p: string, b: unknown = {}) => this.req<T>('PUT', p, b);
  patch = <T = any>(p: string, b: unknown = {}) => this.req<T>('PATCH', p, b);
  del = <T = any>(p: string) => this.req<T>('DELETE', p);
  login = (username: string, password: string) => this.post('/auth/login', { username, password });
}

export interface TestEnv {
  baseUrl: string;
  admin: Client;
  newClient: () => Client;
  /** Crée un utilisateur avec un rôle (clé) et retourne un client déjà connecté. */
  userClient: (username: string, roleKey: string) => Promise<Client>;
  close: () => Promise<void>;
}

export const TEST_PASSWORD = 'Test-Pass-2026';

export async function startTestEnv(): Promise<TestEnv> {
  const db = openDatabase(':memory:');
  setDb(db);
  migrate(db);
  seedDefaults(db);
  invalidateSettingsCache();
  const app = createApp();
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const admin = new Client(baseUrl);
  const r = await admin.post('/auth/setup', { username: 'gerant', displayName: 'Gérant Test', password: TEST_PASSWORD });
  if (r.status !== 201) throw new Error('setup failed ' + JSON.stringify(r.body));

  const hash = await hashPassword(TEST_PASSWORD);
  return {
    baseUrl,
    admin,
    newClient: () => new Client(baseUrl),
    async userClient(username, roleKey) {
      const role = getDb().prepare('SELECT id FROM roles WHERE key = ?').get(roleKey) as { id: number };
      const now = Date.now();
      getDb()
        .prepare('INSERT INTO users (username, display_name, role_id, password_hash, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .run(username, username, role.id, hash, now, now);
      const c = new Client(baseUrl);
      const l = await c.login(username, TEST_PASSWORD);
      if (l.status !== 200) throw new Error('login failed ' + JSON.stringify(l.body));
      return c;
    },
    async close() {
      closeAllStreams();
      await new Promise<void>((r2) => server.close(() => r2()));
      closeDb();
    },
  };
}
