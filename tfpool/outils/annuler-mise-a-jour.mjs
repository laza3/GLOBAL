// TF POOL — retour à la version d'avant la dernière mise à jour. Aucune dépendance : Node.js seul.
// Remet en place les fichiers du logiciel conservés dans « _ancienne-version ». Le dossier « data » n'est JAMAIS touché.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const INSTALL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // « outils » est dans le dossier installé
const SNAP = path.join(INSTALL, '_ancienne-version');
const YES = process.argv.includes('--yes');
const out = (s = '') => console.log(s);
const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });

async function serverUp(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const j = await r.json().catch(() => null);
    return !!j && typeof j === 'object' && 'version' in j;
  } catch {
    return false;
  }
}

out('============================================================');
out('  TF POOL - Annuler la dernière mise à jour');
out('============================================================');
if (!fs.existsSync(path.join(SNAP, 'snapshot.json'))) {
  out('');
  out('Il n\'y a aucune mise à jour à annuler (aucune ancienne version n\'est conservée).');
  process.exit(0);
}
const meta = JSON.parse(fs.readFileSync(path.join(SNAP, 'snapshot.json'), 'utf8'));
const current = JSON.parse(fs.readFileSync(path.join(INSTALL, 'package.json'), 'utf8')).version;
out(`\nVersion actuelle : ${current}   ->   retour à la version ${meta.version} (conservée le ${new Date(meta.savedAt).toLocaleString('fr-FR')})`);

const rl = YES ? null : readline.createInterface({ input: process.stdin, output: process.stdout });
const port = process.env.PORT || '3000';
while (await serverUp(port)) {
  if (YES) { out('\n*** TF POOL est ouvert. Fermez-le d\'abord. Rien n\'a été modifié.'); process.exit(2); }
  out('\nTF POOL est encore ouvert : fermez la fenêtre noire (Ctrl+C dedans).');
  await rl.question('Puis appuyez sur Entrée ici pour continuer... ');
}
if (rl) {
  const a = (await rl.question(`\nRevenir à la version ${meta.version} ? Tapez O puis Entrée pour confirmer : `)).trim().toLowerCase();
  if (a !== 'o' && a !== 'oui') { out('\nAnnulé : rien n\'a été modifié.'); rl.close(); process.exit(0); }
}

try {
  for (const p of meta.items) {
    const dst = path.join(INSTALL, p);
    rmrf(dst);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(path.join(SNAP, p), dst, { recursive: true, force: true });
  }
} catch (e) {
  out('\n*** Le retour en arrière a échoué : ' + (e instanceof Error ? e.message : String(e)));
  out('    Contactez votre prestataire (ne supprimez rien).');
  process.exit(1);
}
rmrf(SNAP);
try {
  fs.mkdirSync(path.join(INSTALL, 'data'), { recursive: true });
  fs.appendFileSync(path.join(INSTALL, 'data', 'historique-mises-a-jour.txt'), `${new Date().toLocaleString('fr-FR')}  ANNULATION ${current} -> ${meta.version}\n`);
} catch { /* journal facultatif */ }
rl?.close();
out('');
out('============================================================');
out(`  Retour effectué : TF POOL est de nouveau en version ${meta.version}.`);
out('  Vos données, comptes et réglages n\'ont pas été modifiés par ce retour.');
out('  Relancez TF POOL :  "TF POOL Manager" (logo TF POOL)');
out('============================================================');
