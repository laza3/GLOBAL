/**
 * Sauvegarde en ligne de commande (serveur arrêté ou en marche) :  npm run backup
 * Utile pour une tâche planifiée Windows / cron indépendante du serveur.
 */
import { closeDb, openDatabase, setDb } from '../db/connection';
import { migrate } from '../db/migrate';
import { runBackup } from '../modules/backup/service';

const db = openDatabase();
setDb(db);
migrate(db);
const s = await runBackup('manual');
console.log(s.ok ? `✔ ${s.message}\n  Fichier : ${s.file}` : `✘ ÉCHEC : ${s.message}`);
closeDb();
process.exit(s.ok ? 0 : 1);
