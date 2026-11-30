import { config, ensureDirs } from './config';
import { closeDb, openDatabase, setDb } from './db/connection';
import { migrate } from './db/migrate';
import { seedDefaults } from './db/seed';
import { createApp } from './app';
import { closeAllStreams } from './lib/realtime';
import { purgeOldSessions } from './auth/sessions';
import { runBackup, startBackupScheduler } from './modules/backup/service';

ensureDirs();
const db = openDatabase();
setDb(db);
const applied = migrate(db);
if (applied.length) console.log(`[db] migrations appliquées : ${applied.join(', ')}`);
seedDefaults(db);
purgeOldSessions();

const app = createApp();
const server = app.listen(config.port, config.host, () => {
  console.log(`TF POOL — serveur démarré sur http://${config.host}:${config.port}`);
  console.log(`Base de données : ${config.dbFile}`);
});

const stopTimers: Array<() => void> = [];
stopTimers.push(startBackupScheduler());
const housekeeping = setInterval(() => purgeOldSessions(), 6 * 3_600_000);
stopTimers.push(() => clearInterval(housekeeping));

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`\n[${signal}] arrêt propre…`);
  stopTimers.forEach((f) => f());
  closeAllStreams();
  setTimeout(() => process.exit(1), 15_000).unref();
  // Sauvegarde de sécurité à l'arrêt (bornée dans le temps), puis fermeture propre de la base.
  try {
    await Promise.race([runBackup('shutdown'), new Promise((r) => setTimeout(r, 8000))]);
  } catch {
    /* on arrête quand même */
  }
  server.close(() => {
    closeDb();
    console.log('Base fermée. Au revoir.');
    process.exit(0);
  });
  server.closeAllConnections?.();
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
