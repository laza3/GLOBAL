/**
 * Sauvegarde en ligne de commande (serveur arrêté ou en marche) :  npm run backup   (option --verifier : contrôle sans sauvegarde)
 * Utile pour une tâche planifiée Windows / cron indépendante du serveur.
 */
import { closeDb, openDatabase, setDb } from '../db/connection';
import { migrate } from '../db/migrate';
import { runBackup } from '../modules/backup/service';

const db = openDatabase();
setDb(db);
migrate(db);
if (process.argv.includes('--verifier')) {
  // Contrôle seulement (utilisé après une mise à jour) : aucune sauvegarde créée, donc aucun risque d'écraser celle d'avant.
  const r = db.pragma('integrity_check', { simple: true });
  const users = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  console.log(r === 'ok' ? `Base de données saine (${users} compte(s))` : `✘ Contrôle d'intégrité : ${String(r)}`);
  closeDb();
  process.exit(r === 'ok' ? 0 : 1);
}
const s = await runBackup('manual');
console.log(s.ok ? `✔ ${s.message}\n  Fichier : ${s.file}` : `✘ ÉCHEC : ${s.message}`);
closeDb();
process.exit(s.ok ? 0 : 1);
