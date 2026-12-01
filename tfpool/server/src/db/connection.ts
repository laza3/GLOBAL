import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { config } from '../config';

export type DB = Database.Database;

let _db: DB | null = null;

export function openDatabase(file = config.dbFile): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  // FULL : chaque transaction validée (paiement, fin de session…) est écrite sur le disque AVANT d'être confirmée,
  // donc elle survit à une coupure de courant brutale (NORMAL pouvait perdre les dernières secondes). Coût négligeable ici.
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

export function getDb(): DB {
  if (!_db) throw new Error('Base de données non initialisée');
  return _db;
}

export function setDb(db: DB) {
  _db = db;
}

export function closeDb() {
  if (_db) {
    try {
      _db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* ignore */
    }
    _db.close();
    _db = null;
  }
}

/** Exécute `fn` dans une transaction immédiate (verrou d'écriture pris d'emblée : pas de course entre vérification et écriture). */
export function tx<T>(fn: () => T): T {
  return getDb().transaction(fn).immediate();
}
