import { config, ensureDirs } from './config';
import { closeDb, openDatabase, setDb } from './db/connection';
import { migrate } from './db/migrate';
import { seedDefaults } from './db/seed';
import { createApp } from './app';
import { closeAllStreams } from './lib/realtime';
import { purgeOldSessions } from './auth/sessions';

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
// Les planificateurs (sauvegardes automatiques…) s'enregistrent ici dans les phases suivantes.
const housekeeping = setInterval(() => purgeOldSessions(), 6 * 3_600_000);
stopTimers.push(() => clearInterval(housekeeping));

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`\n[${signal}] arrêt propre…`);
  stopTimers.forEach((f) => f());
  closeAllStreams();
  server.close(() => {
    closeDb();
    console.log('Base fermée. Au revoir.');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 8000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
