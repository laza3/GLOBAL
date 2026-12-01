import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// server/src → racine du projet (tfpool/). En build (dist/server.js) on remonte d'un niveau.
const guessRoot = () => {
  let dir = here;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'shared'))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
};

export const ROOT_DIR = process.env.TFPOOL_ROOT ?? guessRoot();

/** Version du logiciel : lue dans package.json du dossier installé (change à chaque mise à jour). */
function readVersion(): string {
  try {
    return String((JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}
export const APP_VERSION = readVersion();
export const DATA_DIR = path.resolve(process.env.TFPOOL_DATA_DIR ?? path.join(ROOT_DIR, 'data'));

export const config = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '0.0.0.0',
  dataDir: DATA_DIR,
  dbFile: process.env.TFPOOL_DB ?? path.join(DATA_DIR, 'tfpool.db'),
  backupDir: process.env.TFPOOL_BACKUP_DIR ?? path.join(DATA_DIR, 'backups'),
  uploadDir: path.join(DATA_DIR, 'uploads'),
  clientDist: path.join(ROOT_DIR, 'client', 'dist'),
  isProd: process.env.NODE_ENV === 'production',
  isTest: process.env.NODE_ENV === 'test',
  /** Durée d'inactivité avant expiration d'une session de connexion (glissante). */
  sessionIdleHours: Number(process.env.TFPOOL_SESSION_IDLE_HOURS ?? 12),
  sessionMaxDays: Number(process.env.TFPOOL_SESSION_MAX_DAYS ?? 30),
  loginMaxFailures: 5,
  loginLockMinutes: 15,
  /** Derrière un tunnel/proxy (Cloudflare, Tailscale funnel…) : faire confiance à X-Forwarded-*. */
  trustProxy: process.env.TFPOOL_TRUST_PROXY === '1',
};

export function ensureDirs() {
  for (const d of [config.dataDir, config.backupDir, config.uploadDir]) fs.mkdirSync(d, { recursive: true });
}
