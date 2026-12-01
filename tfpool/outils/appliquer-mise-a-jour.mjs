// TF POOL — application d'une mise à jour. Aucune dépendance : Node.js seul.
//
// Ce que fait cet outil, dans l'ordre (il s'arrête sans RIEN modifier si une vérification échoue) :
//   1. trouve le dossier où TF POOL est installé, lit les versions (installée / proposée) ;
//   2. vérifie que TF POOL est fermé ;
//   3. fait une SAUVEGARDE de la base de données (si elle échoue : on s'arrête, rien n'est touché) ;
//   4. met l'ancienne version de côté (_ancienne-version) ;
//   5. remplace les fichiers du logiciel — le dossier « data » (base, sauvegardes, logo) n'est JAMAIS touché ;
//   6. contrôle la nouvelle version (ouverture de la base, mise à jour de sa structure, sauvegarde d'essai) ;
//      en cas d'échec : retour automatique à l'ancienne version.
//
// Options (tests / usage avancé) :  --install <dossier>   --yes (sans question)   --force (réinstaller la même version)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..'); // dossier de la mise à jour (décompressée)
const CONTENT = path.join(PKG, 'contenu');
const SNAP_NAME = '_ancienne-version';
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const YES = has('--yes');
const FORCE = has('--force');

const out = (s = '') => console.log(s);
const step = (n, total, s) => out(`\n[${n}/${total}] ${s}`);
const ok = (s) => out(`      OK  ${s}`);
const note = (s) => out(`      !   ${s}`);
function fail(msg, code = 1) {
  out('');
  out('*** ' + msg);
  process.exit(code);
}

const semver = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
function cmp(a, b) {
  const x = semver(a), y = semver(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  return 0;
}
/** Empreinte des composants de PRODUCTION (ni le numéro de version du logiciel ni les outils de développement n'y comptent). */
function lockHash(file) {
  const pk = JSON.parse(fs.readFileSync(file, 'utf8')).packages || {};
  const lines = Object.entries(pk).filter(([k, v]) => k !== '' && !v.dev && !v.devOptional).map(([k, v]) => `${k}@${v.version ?? ''}:${v.integrity ?? ''}`).sort();
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
}
const isInstall = (d) => !!d && fs.existsSync(path.join(d, 'dist', 'server.js')) && fs.existsSync(path.join(d, 'package.json'));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
const copyIn = (src, dst) => {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, force: true });
};

async function serverUp(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const j = await r.json().catch(() => null);
    return !!j && typeof j === 'object' && 'version' in j; // c'est bien TF POOL qui répond
  } catch {
    return false;
  }
}

function runCli(install, script, extraArgs = []) {
  const r = spawnSync(process.execPath, [path.join(install, 'dist', script), ...extraArgs], {
    cwd: install,
    env: { ...process.env, NODE_ENV: 'production' },
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { ok: r.status === 0, text: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

function restoreSnapshot(install) {
  const snap = path.join(install, SNAP_NAME);
  const meta = readJson(path.join(snap, 'snapshot.json'));
  for (const p of meta.items) {
    const dst = path.join(install, p);
    rmrf(dst);
    copyIn(path.join(snap, p), dst);
  }
  return meta;
}

// ───────────────────────────── début ─────────────────────────────
out('============================================================');
out('  TF POOL - Mise à jour du logiciel');
out('============================================================');

if (!fs.existsSync(path.join(CONTENT, 'manifest.json'))) fail('Ce dossier ne contient pas de mise à jour (fichier « contenu\\manifest.json » introuvable). Décompressez bien le ZIP en entier.');
const manifest = readJson(path.join(CONTENT, 'manifest.json'));
const rl = YES ? null : readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q) => (rl ? (await rl.question(q)).trim() : '');

step(1, 6, 'Recherche de TF POOL et vérification de la mise à jour');
let install = [opt('--install'), process.env.TFPOOL_INSTALL, 'C:\\TFPOOL', PKG].filter(Boolean).find(isInstall);
for (let i = 0; !install && !YES && i < 3; i++) {
  const a = (await ask('      Dans quel dossier TF POOL est-il installé ? (ex. C:\\TFPOOL) : ')).replace(/^"|"$/g, '');
  if (isInstall(a)) install = a;
  else out('      Ce dossier ne contient pas TF POOL (il doit contenir « dist\\server.js »).');
}
if (!install) fail('TF POOL est introuvable. Relancez et indiquez son dossier.');
install = path.resolve(install);
ok(`TF POOL installé dans : ${install}`);

const oldVersion = readJson(path.join(install, 'package.json')).version ?? '0.0.0';
ok(`Version installée : ${oldVersion}   →   Version proposée : ${manifest.version}`);
if (cmp(oldVersion, manifest.version) === 0 && !FORCE) {
  out('');
  out('Cette version est déjà installée : il n\'y a rien à faire.');
  rl?.close();
  process.exit(0);
}
if (cmp(oldVersion, manifest.version) > 0 && !FORCE) fail(`La version installée (${oldVersion}) est PLUS RÉCENTE que cette mise à jour (${manifest.version}). Rien n'a été modifié.`);

// Les paquets de composants ne sont pas dans une mise à jour : si les composants ont changé, il faut le paquet complet.
const lockFile = path.join(install, 'package-lock.json');
if (manifest.lockHash && (!fs.existsSync(lockFile) || lockHash(lockFile) !== manifest.lockHash)) {
  fail('Cette mise à jour a besoin du paquet COMPLET (les composants du logiciel ont changé). Rien n\'a été modifié.\n    Demandez à votre prestataire le ZIP « TFPOOL-installation » et suivez le LISEZ-MOI.');
}
const items = [...manifest.replace, ...manifest.copy];
for (const p of items) if (!fs.existsSync(path.join(CONTENT, p))) fail(`Mise à jour incomplète : « ${p} » est absent. Rien n'a été modifié.`);
ok('Mise à jour complète et compatible');

step(2, 6, 'Vérification que TF POOL est fermé');
const port = process.env.PORT || '3000';
while (await serverUp(port)) {
  if (YES) fail('TF POOL est ouvert. Fermez-le avant la mise à jour. Rien n\'a été modifié.', 2);
  out('      TF POOL est encore ouvert.');
  out('      -> Fermez la fenêtre noire de TF POOL (appuyez sur Ctrl+C dedans), attendez qu\'elle se ferme.');
  await ask('      Puis appuyez sur Entrée ici pour continuer... ');
}
ok('TF POOL est fermé');

step(3, 6, 'Sauvegarde de vos données (avant toute modification)');
const b1 = runCli(install, 'cli-backup.js');
if (!b1.ok) fail(`La sauvegarde a échoué, la mise à jour est annulée. Rien n'a été modifié.\n${b1.text}`);
ok(b1.text.split('\n').join('\n      '));
// Copie sous un nom PROTÉGÉ (jamais écrasée, jamais supprimée par la rotation des sauvegardes) : c'est l'état exact d'avant la mise à jour.
const m1 = /(tfpool-\d{8}-\d{6}-manual\.db)/.exec(b1.text);
if (m1) {
  const dir = path.join(install, 'data', 'backups');
  const keep = `avant-mise-a-jour-v${oldVersion}-${m1[1].slice(7, 22)}.db`;
  try { fs.copyFileSync(path.join(dir, m1[1]), path.join(dir, keep)); ok(`Copie protégée : data\\backups\\${keep}`); } catch { note('Copie protégée impossible (la sauvegarde normale existe).'); }
}

step(4, 6, 'Mise de côté de la version actuelle (pour pouvoir revenir en arrière)');
const snap = path.join(install, SNAP_NAME);
rmrf(snap);
const saved = [];
for (const p of items) {
  const src = path.join(install, p);
  if (fs.existsSync(src)) { copyIn(src, path.join(snap, p)); saved.push(p); }
}
fs.writeFileSync(path.join(snap, 'snapshot.json'), JSON.stringify({ version: oldVersion, savedAt: new Date().toISOString(), items: saved }, null, 2));
ok(`Version ${oldVersion} conservée dans « ${SNAP_NAME} »`);

step(5, 6, 'Installation de la nouvelle version (vos données ne sont pas touchées)');
function rollback(why) {
  out('');
  out('*** Un problème est survenu : ' + why);
  out('    Retour automatique à l\'ancienne version...');
  try {
    const m = restoreSnapshot(install);
    out(`    OK - La version ${m.version} est remise en place. Vos données n'ont pas été modifiées.`);
  } catch (e) {
    out('    ECHEC du retour automatique : ' + (e instanceof Error ? e.message : String(e)));
    out(`    Lancez « 6-Annuler-derniere-mise-a-jour.bat » ou contactez votre prestataire.`);
  }
  log(`ECHEC ${oldVersion} -> ${manifest.version} : ${why}`);
  rl?.close();
  process.exit(1);
}
function log(line) {
  try {
    fs.mkdirSync(path.join(install, 'data'), { recursive: true });
    fs.appendFileSync(path.join(install, 'data', 'historique-mises-a-jour.txt'), `${new Date().toLocaleString('fr-FR')}  ${line}\n`);
  } catch { /* journal facultatif */ }
}
try {
  for (const p of manifest.replace) { const dst = path.join(install, p); rmrf(dst); copyIn(path.join(CONTENT, p), dst); }
  for (const p of manifest.copy) copyIn(path.join(CONTENT, p), path.join(install, p));
} catch (e) {
  rollback(e instanceof Error ? e.message : String(e));
}
ok(`${manifest.replace.length} dossier(s) et ${manifest.copy.length} fichier(s) remplacés`);

step(6, 6, 'Contrôle de la nouvelle version');
const installedNow = readJson(path.join(install, 'package.json')).version;
if (installedNow !== manifest.version) rollback(`la version installée (${installedNow}) ne correspond pas à la mise à jour (${manifest.version})`);
if (!fs.existsSync(path.join(install, 'client', 'dist', 'index.html')) || !fs.existsSync(path.join(install, 'dist', 'server.js'))) rollback('des fichiers du logiciel sont manquants');
const b2 = runCli(install, 'cli-backup.js', ['--verifier']); // ouvre la base avec le NOUVEAU code, applique ses évolutions, vérifie l'intégrité (sans créer de sauvegarde)
if (!b2.ok) rollback(`la nouvelle version n'arrive pas à ouvrir vos données :\n${b2.text}`);
ok('La base de données s\'ouvre correctement avec la nouvelle version');
ok(b2.text.split('\n').join('\n      '));

// Étape facultative demandée par certaines mises à jour : (re)créer le raccourci « TF POOL Manager » (Windows). Sans gravité si elle échoue.
if (Array.isArray(manifest.postInstall) && manifest.postInstall.includes('raccourcis')) {
  if (process.platform === 'win32') {
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(install, 'outils', 'creer-raccourci.ps1')], { encoding: 'utf8', timeout: 60_000 });
    if (r.status === 0) ok('Raccourci « TF POOL Manager » créé (dossier du logiciel et Bureau)');
    else note('Le raccourci n\'a pas pu être créé (sans gravité) : ' + `${r.stdout || ''}${r.stderr || ''}`.trim().slice(0, 200));
  } else note('Raccourci Windows ignoré (autre système)');
}

if (path.resolve(PKG) === install) rmrf(CONTENT); // mise à jour décompressée dans le dossier même : on enlève le contenu devenu inutile
log(`OK ${oldVersion} -> ${manifest.version}`);
rl?.close();

out('');
out('============================================================');
out(`  Mise à jour terminée : version ${oldVersion}  ->  ${manifest.version}`);
out('  Vos données, comptes et réglages sont conservés.');
if (Array.isArray(manifest.notes) && manifest.notes.length) {
  out('');
  out('  Nouveautés :');
  for (const n of manifest.notes) out('   - ' + n);
}
out('');
out('  Relancez TF POOL :  double-clic sur « TF POOL Manager » (logo TF POOL, Bureau ou dossier)');
out('  En cas de problème :  6-Annuler-derniere-mise-a-jour.bat');
out('============================================================');
