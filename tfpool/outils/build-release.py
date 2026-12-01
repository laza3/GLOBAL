#!/usr/bin/env python3
"""Fabrique les fichiers livrables de TF POOL (voir docs/MISES-A-JOUR.md).

  python3 outils/build-release.py                 paquet complet + mise à jour  -> release/
  python3 outils/build-release.py --update        seulement la petite mise à jour
  python3 outils/build-release.py --full          seulement le paquet complet (installation neuve)

Options : --out DIR   --no-build (ne relance pas « npm run build »)
          --include FICHIER (ajoute un fichier racine à la mise à jour, ex. un .bat modifié ; répétable)
La version vient de package.json ; les « Nouveautés » viennent de CHANGELOG.md (section « ## <version> »).
"""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, tempfile, unicodedata, zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ap = argparse.ArgumentParser()
ap.add_argument('--full', action='store_true')
ap.add_argument('--update', action='store_true')
ap.add_argument('--out', default=str(ROOT / 'release'))
ap.add_argument('--no-build', action='store_true')
ap.add_argument('--include', action='append', default=[])
ap.add_argument('--raccourcis', action='store_true', help="la mise à jour (re)crée le raccourci « TF POOL Manager » sur le Bureau (Windows)")
args = ap.parse_args()
want_full = args.full or not args.update
want_update = args.update or not args.full
OUT = Path(args.out)
OUT.mkdir(parents=True, exist_ok=True)

VERSION = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
SKIP_DIRS = {'node_modules', 'data', '.git', 'release', '_ancienne-version', '__pycache__'}

def sh(*cmd, cwd=ROOT):
    subprocess.run(cmd, cwd=cwd, check=True, stdout=subprocess.DEVNULL)

def crlf_check(path: Path):
    d = path.read_bytes()
    if b'\n' in d.replace(b'\r\n', b''):
        raise SystemExit(f'{path.name} : fins de ligne LF (un .bat Windows doit être en CRLF)')
    try:
        d.decode('ascii')
    except UnicodeDecodeError:
        raise SystemExit(f'{path.name} : caractères non ASCII (cmd.exe les affiche mal)')

def lock_hash(path: Path) -> str:
    """Même calcul que l'outil de mise à jour : composants de PRODUCTION seulement."""
    pk = json.loads(path.read_text(encoding='utf-8')).get('packages', {})
    lines = sorted(f"{k}@{v.get('version', '')}:{v.get('integrity', '')}" for k, v in pk.items() if k != '' and not v.get('dev') and not v.get('devOptional'))
    return hashlib.sha256('\n'.join(lines).encode('utf-8')).hexdigest()

def notes_for(version):
    t = (ROOT / 'CHANGELOG.md').read_text(encoding='utf-8')
    m = re.search(r'^## ' + re.escape(version) + r'\s*$(.*?)(?=^## |\Z)', t, re.S | re.M)
    if not m:
        raise SystemExit(f'CHANGELOG.md : aucune section « ## {version} » (ajoutez les nouveautés avant de livrer).')
    return [l[2:].strip() for l in m.group(1).splitlines() if l.startswith('- ')]

def ascii_fr(s: str) -> str:
    """Texte lisible dans le Bloc-notes quel que soit l'encodage : on retire les accents."""
    for a, b in (('«', '"'), ('»', '"'), ('’', "'"), ('…', '...'), ('→', '->'), ('—', '-'), ('–', '-')):
        s = s.replace(a, b)
    return unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode()

def zip_dir(src: Path, dest: Path, prefix=''):
    if dest.exists():
        dest.unlink()
    n = 0
    with zipfile.ZipFile(dest, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for d, dirs, files in os.walk(src):
            dirs.sort()
            for f in sorted(files):
                full = Path(d) / f
                z.write(full, (prefix + full.relative_to(src).as_posix()))
                n += 1
    print(f'  {dest.name} : {n} fichiers, {dest.stat().st_size / 1e6:.1f} Mo')

for f in ROOT.glob('*.bat'):
    crlf_check(f)
if not args.no_build:
    print('Construction du logiciel (npm run build)…')
    sh('npm', 'run', 'build')
for need in ('dist/server.js', 'client/dist/index.html'):
    if not (ROOT / need).exists():
        raise SystemExit(f'{need} introuvable : lancez « npm run build ».')
notes = notes_for(VERSION)
print(f'Version {VERSION} — {len(notes)} nouveauté(s)')
tmp = Path(tempfile.mkdtemp(prefix='tfpool-release-'))

try:
    # ───────────── paquet complet (installation neuve) ─────────────
    if want_full:
        stage = tmp / 'full' / 'TFPOOL'
        for d, dirs, files in os.walk(ROOT):
            dirs[:] = [x for x in dirs if x not in SKIP_DIRS]
            for f in files:
                s = Path(d) / f
                rel = s.relative_to(ROOT).as_posix()
                if f.endswith(('.py', '.sh')) or rel.startswith('outils/modeles/') or rel == 'outils/appliquer-mise-a-jour.mjs':
                    continue
                t = stage / s.relative_to(ROOT)
                t.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(s, t)
        # composants de production seulement, sans scripts d'installation (rien à compiler sur le PC du client)
        sh('npm', 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', cwd=stage)
        nm = stage / 'node_modules'
        bs = nm / 'better-sqlite3'
        for rel in ('deps', 'src', 'binding.gyp'):  # leur présence pousserait npm à tenter une compilation (échec sans Python)
            p = bs / rel
            shutil.rmtree(p, ignore_errors=True) if p.is_dir() else (p.exists() and p.unlink())
        for f in (bs / 'prebuilds').iterdir():
            if not f.name.startswith('win32-'):
                f.unlink()
        shutil.rmtree(nm / '.bin', ignore_errors=True)
        (nm / '.package-lock.json').unlink(missing_ok=True)
        for d, _, files in os.walk(nm):
            for f in files:
                if f.endswith('.map') or (f.lower().endswith('.md') and not f.upper().startswith('LICENSE')):
                    os.remove(os.path.join(d, f))
        zip_dir(tmp / 'full', OUT / f'TFPOOL-installation-v{VERSION}.zip')

    # ───────────── petite mise à jour ─────────────
    if want_update:
        up = tmp / 'update'
        content = up / 'contenu'
        replace = ['dist', 'client/dist', 'docs', 'shared']
        copy = ['package.json', 'package-lock.json', 'LISEZ-MOI.txt', 'ACCES-A-DISTANCE.txt', 'README.md', 'CHANGELOG.md',
                'outils/annuler-mise-a-jour.mjs', 'outils/creer-raccourci.ps1', 'outils/tfpool.ico'] + args.include
        for p in replace:
            shutil.copytree(ROOT / p, content / p)
        for p in copy:
            if not (ROOT / p).exists():
                raise SystemExit(f'{p} introuvable')
            (content / p).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / p, content / p)
        manifest = {
            'name': 'TF POOL', 'version': VERSION, 'builtAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
            'lockHash': lock_hash(ROOT / 'package-lock.json'),
            'replace': replace, 'copy': copy, 'notes': notes,
            'postInstall': ['raccourcis'] if args.raccourcis else [],
        }
        (content / 'manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding='utf-8')
        (up / 'outils').mkdir()
        shutil.copyfile(ROOT / 'outils' / 'appliquer-mise-a-jour.mjs', up / 'outils' / 'appliquer-mise-a-jour.mjs')
        shutil.copyfile(ROOT / 'outils' / 'modeles' / 'APPLIQUER-LA-MISE-A-JOUR.bat', up / 'APPLIQUER-LA-MISE-A-JOUR.bat')
        crlf_check(up / 'APPLIQUER-LA-MISE-A-JOUR.bat')
        readme = (ROOT / 'outils' / 'modeles' / 'LISEZ-MOI-MISE-A-JOUR.txt').read_text(encoding='utf-8')
        # le fichier est lu dans le Bloc-notes de Windows : ASCII pur (pas d'accents mal affichés)
        ascii_notes = '\n'.join('  - ' + ascii_fr(n) for n in notes)
        readme = readme.replace('{{VERSION}}', VERSION).replace('{{NOTES}}', ascii_notes)
        (up / 'LISEZ-MOI-MISE-A-JOUR.txt').write_text(readme, encoding='utf-8')
        zip_dir(up, OUT / f'TFPOOL-mise-a-jour-v{VERSION}.zip')
finally:
    shutil.rmtree(tmp, ignore_errors=True)
print('Terminé :', OUT)
