/**
 * Restauration d'une sauvegarde :  npm run restore -- <fichier.db> --yes
 *
 *  1. ARRÊTEZ le serveur TF POOL avant (la base ne doit pas être utilisée).
 *  2. La sauvegarde est vérifiée (intégrité) AVANT toute modification.
 *  3. La base actuelle est conservée à côté (tfpool.db.avant-restauration-<date>) : rien n'est détruit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { verifyBackup } from '../modules/backup/service';

const args = process.argv.slice(2);
const src = args.find((a) => !a.startsWith('--'));
if (!src) {
  console.error('Usage : npm run restore -- <fichier-de-sauvegarde.db> --yes');
  process.exit(1);
}
const file = path.resolve(src.includes(path.sep) ? src : path.join(config.backupDir, src));
if (!fs.existsSync(file)) {
  console.error(`Introuvable : ${file}`);
  process.exit(1);
}
const v = verifyBackup(file);
if (!v.ok) {
  console.error(`✘ ${v.message}\n  Restauration annulée : la base actuelle n'a pas été touchée.`);
  process.exit(1);
}
console.log(`✔ ${v.message}`);
if (!args.includes('--yes')) {
  console.log(`\nPrêt à remplacer la base actuelle (${config.dbFile}) par :\n  ${file}\nRelancez avec --yes pour confirmer (le serveur doit être arrêté).`);
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
if (fs.existsSync(config.dbFile)) fs.renameSync(config.dbFile, `${config.dbFile}.avant-restauration-${stamp}`);
for (const ext of ['-wal', '-shm']) fs.rmSync(config.dbFile + ext, { force: true });
fs.copyFileSync(file, config.dbFile);
console.log(`✔ Base restaurée. L'ancienne base a été conservée : ${config.dbFile}.avant-restauration-${stamp}\n  Vous pouvez relancer le serveur.`);
