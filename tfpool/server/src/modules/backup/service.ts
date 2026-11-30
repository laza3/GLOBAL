import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../../config';
import { getDb } from '../../db/connection';
import { getSetting } from '../settings/service';
import { logActivity } from '../../lib/activity';

export interface BackupFile { name: string; size: number; at: number }
export interface BackupStatus { at: number; ok: boolean; file: string | null; message: string; extraOk: boolean | null }

const NAME_RE = /^tfpool-\d{8}-\d{6}-(auto|manual|shutdown|cli)\.db$/;
export const isBackupName = (n: string) => NAME_RE.test(n);

const stamp = (ms: number) => new Date(ms + 3 * 3600_000).toISOString().replace(/[-:T]/g, '').slice(0, 14).replace(/^(\d{8})(\d{6})$/, '$1-$2');

export function listBackups(dir = config.backupDir): BackupFile[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(isBackupName)
    .map((n) => {
      const st = fs.statSync(path.join(dir, n));
      return { name: n, size: st.size, at: st.mtimeMs };
    })
    .sort((a, b) => b.at - a.at);
}

export function getBackupStatus(): BackupStatus | null {
  const r = getDb().prepare("SELECT value FROM settings WHERE key = 'backupStatus'").get() as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as BackupStatus) : null;
}

function setBackupStatus(s: BackupStatus) {
  getDb().prepare("INSERT INTO settings (key, value, updated_at) VALUES ('backupStatus', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(JSON.stringify(s), Date.now());
}

/** Ouvre la copie en lecture seule et vérifie son intégrité : une sauvegarde non vérifiée n'est pas une sauvegarde. */
export function verifyBackup(file: string): { ok: boolean; message: string } {
  let db: Database.Database | null = null;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    const r = db.pragma('integrity_check', { simple: true });
    if (r !== 'ok') return { ok: false, message: `Contrôle d'intégrité échoué : ${String(r)}` };
    const u = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    return { ok: true, message: `Sauvegarde vérifiée (${u} compte(s))` };
  } catch (e) {
    return { ok: false, message: `Sauvegarde illisible : ${(e as Error).message}` };
  } finally {
    db?.close();
    for (const ext of ['-wal', '-shm']) fs.rmSync(file + ext, { force: true }); // ouverture en lecture d'une base WAL : fichiers annexes à nettoyer
  }
}

/**
 * Valide et prépare le dossier de copie externe. Volontairement SANS création récursive : sous Linux, un mkdir récursif
 * dans un dossier système (/proc…) peut boucler indéfiniment et geler le serveur. Le dossier PARENT doit donc exister.
 */
export function ensureExtraDir(dir: string) {
  if (!path.isAbsolute(dir) && !/^[A-Za-z]:[\\/]/.test(dir)) throw new Error('chemin absolu requis (ex. D:\\Sauvegardes ou /mnt/disque)');
  if (/^\/(proc|sys|dev|run)(\/|$)/.test(dir)) throw new Error('dossier système interdit');
  if (!fs.existsSync(dir)) {
    const parent = path.dirname(dir);
    if (!fs.existsSync(parent)) throw new Error(`dossier parent introuvable (${parent})`);
    fs.mkdirSync(dir);
  }
  fs.accessSync(dir, fs.constants.W_OK);
}

let running = false;

/**
 * Sauvegarde à chaud (API `backup()` de SQLite : copie cohérente même pendant l'utilisation), vérification d'intégrité,
 * copie dans un dossier supplémentaire (disque externe, dossier synchronisé…) puis rotation des anciennes copies.
 */
export async function runBackup(reason: 'auto' | 'manual' | 'shutdown', user?: { id: number; username: string } | null): Promise<BackupStatus> {
  if (running) return getBackupStatus() ?? { at: Date.now(), ok: false, file: null, message: 'Une sauvegarde est déjà en cours.', extraOk: null };
  running = true;
  const t0 = Date.now();
  let status: BackupStatus;
  try {
    fs.mkdirSync(config.backupDir, { recursive: true });
    const name = `tfpool-${stamp(t0)}-${reason}.db`;
    const dest = path.join(config.backupDir, name);
    await getDb().backup(dest);
    // La copie est rendue AUTONOME : un seul fichier .db (pas de -wal/-shm), simple à copier, envoyer ou restaurer.
    const copy = new Database(dest);
    copy.pragma('journal_mode = DELETE');
    copy.close();
    for (const ext of ['-wal', '-shm']) fs.rmSync(dest + ext, { force: true });
    const v = verifyBackup(dest);
    if (!v.ok) {
      fs.rmSync(dest, { force: true });
      throw new Error(v.message);
    }
    let extraOk: boolean | null = null;
    const extra = getSetting('backup').extraDirectory.trim();
    let msg = v.message;
    if (extra) {
      try {
        ensureExtraDir(extra);
        fs.copyFileSync(dest, path.join(extra, name));
        const ev = verifyBackup(path.join(extra, name));
        extraOk = ev.ok;
        msg += ev.ok ? ` · copie externe OK (${extra})` : ` · copie externe CORROMPUE (${extra})`;
        rotate(extra, getSetting('backup').keep);
      } catch (e) {
        extraOk = false;
        msg += ` · copie externe impossible : ${(e as Error).message}`;
      }
    }
    rotate(config.backupDir, getSetting('backup').keep);
    status = { at: Date.now(), ok: extraOk !== false, file: name, message: msg, extraOk };
  } catch (e) {
    status = { at: Date.now(), ok: false, file: null, message: (e as Error).message, extraOk: null };
  } finally {
    running = false;
  }
  try {
    setBackupStatus(status);
    logActivity({ user: user ?? null, action: status.ok ? 'backup.done' : 'backup.failed', entityType: 'backup', entityId: status.file, summary: `Sauvegarde ${reason === 'auto' ? 'automatique' : reason === 'manual' ? 'manuelle' : 'à l’arrêt'} : ${status.ok ? 'réussie' : 'ÉCHEC'} — ${status.message}` });
  } catch {
    /* base indisponible (arrêt) : le statut reste dans les logs */
  }
  return status;
}

/** Conserve les `keep` copies les plus récentes (jamais moins de 3). */
export function rotate(dir: string, keep: number) {
  const files = listBackups(dir);
  for (const f of files.slice(Math.max(3, keep))) fs.rmSync(path.join(dir, f.name), { force: true });
}

/** Planificateur : vérifie chaque minute si une sauvegarde est due (intervalle configurable). Retourne la fonction d'arrêt. */
export function startBackupScheduler(): () => void {
  const tick = () => {
    try {
      const s = getSetting('backup');
      if (!s.enabled) return;
      const last = getBackupStatus();
      const newest = listBackups()[0];
      const lastAt = Math.max(last?.ok ? last.at : 0, newest?.at ?? 0);
      if (Date.now() - lastAt >= s.everyHours * 3_600_000) void runBackup('auto');
    } catch (e) {
      console.error('[backup] planificateur :', e);
    }
  };
  const first = setTimeout(tick, 20_000); // une sauvegarde manquante est rattrapée peu après le démarrage
  const iv = setInterval(tick, 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(iv);
  };
}
