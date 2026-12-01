#!/bin/bash
# Scénario complet de test du mécanisme de mise à jour (voir docs/MISES-A-JOUR.md). Linux/macOS, Node >= 22, Python 3.
#   bash outils/tester-mise-a-jour.sh            (dure quelques minutes : construit les paquets puis les applique pour de vrai)
# Simule une installation « 1.0.0 » contenant des données, puis vérifie : refus si TF POOL est ouvert, refus si les composants ont changé,
# mise à jour réussie (comptes/clients/réglages conservés, sauvegarde protégée), relance idempotente, annulation, panne simulée (retour
# automatique), et une mise à jour qui MODIFIE la structure de la base (nouvelle migration) puis retour arrière.
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${WORK:-$(mktemp -d /tmp/tfpool-maj-XXXXXX)}"
PORT="${TEST_PORT:-3457}"; export PORT
VERSION="$(node -p "require('$REPO/package.json').version")"
PLAT="$(node -p "process.platform+'-'+process.arch")"
cd "$WORK" || exit 1
pass=0; fail=0
chk() { if [ "$2" = "$3" ]; then echo "  OK     $1"; pass=$((pass+1)); else echo "  ECHEC  $1 (obtenu: $2, attendu: $3)"; fail=$((fail+1)); fi; }
H=(-H 'content-type: application/json' -H 'X-TF-Client: 1' -H "Origin: http://localhost:$PORT")
startsrv() { (cd "$INST" && NODE_ENV=production node dist/server.js > "$WORK/srv.log" 2>&1 &); sleep 3; }
stopsrv() { pkill -f "$INST/dist/server.js" 2>/dev/null; pkill -f "node dist/server.js" 2>/dev/null; sleep 2; }
ver() { node -p "require('$INST/package.json').version"; }
login() { curl -s -c cj "${H[@]}" -d '{"username":"gerant","password":"MotDePasse-Solide-2026!"}' "localhost:$PORT/api/auth/login" -o /dev/null -w "%{http_code}"; }
health() { curl -s "localhost:$PORT/api/health" | python3 -c 'import json,sys;print(json.load(sys.stdin)["version"])'; }

echo "== Fabrication des paquets (version $VERSION)"
python3 "$REPO/outils/build-release.py" --out "$WORK/rel" --include 6-Annuler-derniere-mise-a-jour.bat --raccourcis | grep -E "zip|rror"
python3 -I -c "
import zipfile
zipfile.ZipFile('$WORK/rel/TFPOOL-installation-v$VERSION.zip').extractall('$WORK')
zipfile.ZipFile('$WORK/rel/TFPOOL-mise-a-jour-v$VERSION.zip').extractall('$WORK/upd')"
INST="$WORK/TFPOOL"
cp "$REPO/node_modules/better-sqlite3/prebuilds/$PLAT.node" "$INST/node_modules/better-sqlite3/prebuilds/" 2>/dev/null
sed -i "s/\"version\": \"$VERSION\"/\"version\": \"1.0.0\"/" "$INST/package.json"   # installation du client : étiquetée 1.0.0

echo "== Installation 1.0.0 avec des données réelles"
startsrv
curl -s "${H[@]}" -c cj -d '{"username":"gerant","password":"MotDePasse-Solide-2026!","displayName":"Le Gérant"}' "localhost:$PORT/api/auth/setup" -o /dev/null
curl -s -b cj "${H[@]}" -d '{"name":"Client Persistant","phone":"0349998877"}' "localhost:$PORT/api/customers" -o /dev/null
curl -s -b cj -X PUT "${H[@]}" -d '{"name":"TF POOL Test Update","tagline":"Salle test","address":"Antananarivo","phone":"0340000000","email":"","currency":"Ar","businessDayStartHour":2}' "localhost:$PORT/api/settings/business" -o /dev/null
chk "version avant" "$(health)" "1.0.0"
chk "réglage enregistré avant" "$(curl -s -b cj "localhost:$PORT/api/settings" | python3 -c 'import json,sys;b=json.load(sys.stdin)["settings"]["business"];print(b["name"],b["businessDayStartHour"])')" "TF POOL Test Update 2"

echo "== T1 : TF POOL ouvert -> refus, rien modifié"
node upd/outils/appliquer-mise-a-jour.mjs --yes --install "$INST" >/dev/null 2>&1; chk "code de sortie 2" "$?" "2"
chk "version inchangée" "$(ver)" "1.0.0"
stopsrv

echo "== T2 : composants de production différents -> refus, rien modifié"
cp "$INST/package-lock.json" lock.bak
python3 -I - "$INST/package-lock.json" <<'EOF'
import json, sys
p = sys.argv[1]; d = json.load(open(p))
k = next(k for k, v in d['packages'].items() if k and not v.get('dev'))
d['packages'][k]['version'] = '0.0.0-modifie'
json.dump(d, open(p, 'w'))
EOF
node upd/outils/appliquer-mise-a-jour.mjs --yes --install "$INST" >/dev/null 2>&1; chk "code de sortie 1" "$?" "1"
chk "pas de dossier _ancienne-version" "$(test -d "$INST/_ancienne-version" && echo oui || echo non)" "non"
cp lock.bak "$INST/package-lock.json"

echo "== T3 : mise à jour réussie"
node upd/outils/appliquer-mise-a-jour.mjs --yes --install "$INST" > t3.log 2>&1; chk "code de sortie 0" "$?" "0"
chk "version après" "$(ver)" "$VERSION"
chk "ancienne version conservée" "$(test -f "$INST/_ancienne-version/snapshot.json" && echo oui || echo non)" "oui"
chk "copie protégée de la sauvegarde d'avant" "$(ls "$INST/data/backups" | grep -c '^avant-mise-a-jour-v1.0.0-')" "1"
chk "journal des mises à jour" "$(grep -c "OK 1.0.0 -> $VERSION" "$INST/data/historique-mises-a-jour.txt")" "1"
chk "icône et script de raccourci installés dans outils/" "$(ls "$INST/outils" | grep -cE '^(tfpool.ico|creer-raccourci.ps1)$')" "2"
chk "étape raccourcis : ignorée proprement hors Windows" "$(grep -c 'Raccourci Windows ignoré' t3.log)" "1"

echo "== T4 : après la mise à jour, les données sont là"
startsrv
chk "version annoncée par le serveur" "$(health)" "$VERSION"
chk "le compte gérant se connecte (pas de nouveau compte)" "$(login)" "200"
chk "le client existe toujours" "$(curl -s -b cj "localhost:$PORT/api/customers?q=Persistant" | python3 -c 'import json,sys;print(len(json.load(sys.stdin)["items"]))')" "1"
chk "réglages conservés" "$(curl -s -b cj "localhost:$PORT/api/settings" | python3 -c 'import json,sys;b=json.load(sys.stdin)["settings"]["business"];print(b["name"],b["businessDayStartHour"])')" "TF POOL Test Update 2"
chk "l'assistant de premier lancement n'est plus demandé" "$(curl -s "localhost:$PORT/api/auth/public-info" | python3 -c 'import json,sys;print(json.load(sys.stdin)["needsSetup"])')" "False"
stopsrv

echo "== T5 : relancer la même mise à jour -> déjà installée"
node upd/outils/appliquer-mise-a-jour.mjs --yes --install "$INST" > t5.log 2>&1; chk "code 0" "$?" "0"
chk "message « déjà installée »" "$(grep -c 'déjà installée' t5.log)" "1"

echo "== T6 : annuler la mise à jour"
node "$INST/outils/annuler-mise-a-jour.mjs" --yes > t6.log 2>&1; chk "code 0" "$?" "0"
chk "version revenue à 1.0.0" "$(ver)" "1.0.0"
chk "ancienne version retirée du dossier de secours" "$(test -d "$INST/_ancienne-version" && echo oui || echo non)" "non"
startsrv; chk "les données sont toujours là" "$(login)" "200"; stopsrv

echo "== T7 : mise à jour défectueuse -> retour automatique à l'ancienne version"
rm -rf upd2 && mkdir upd2 && python3 -I -c "
import zipfile; zipfile.ZipFile('$WORK/rel/TFPOOL-mise-a-jour-v$VERSION.zip').extractall('upd2')"
sed -i '1i throw new Error("panne simulee");' upd2/contenu/dist/cli-backup.js
node upd2/outils/appliquer-mise-a-jour.mjs --yes --install "$INST" > t7.log 2>&1; chk "code de sortie 1" "$?" "1"
chk "retour automatique : version 1.0.0" "$(ver)" "1.0.0"
chk "message de retour automatique" "$(grep -c 'Retour automatique' t7.log)" "1"
startsrv; chk "le logiciel redémarre, les données sont là" "$(login)" "200"; stopsrv

echo "== T8 : mise à jour qui MODIFIE la structure de la base (nouvelle migration), puis retour arrière"
node upd/outils/appliquer-mise-a-jour.mjs --yes --install "$INST" >/dev/null 2>&1    # 1.0.0 -> $VERSION
REPO2="$WORK/repo2"; mkdir -p "$REPO2"
(cd "$REPO" && tar --exclude=./node_modules --exclude=./data --exclude=./release --exclude=./dist --exclude=./client/dist --exclude=./_ancienne-version --exclude=./.git -cf - .) | tar -xf - -C "$REPO2"
ln -s "$REPO/node_modules" "$REPO2/node_modules"
NEXT="$(python3 -I -c "v='$VERSION'.split('.'); v[2]=str(int(v[2])+1); print('.'.join(v))")"
cat > "$REPO2/server/src/db/migrations/099_test_maj.ts" <<'EOF'
export const m099 = { id: 99, name: 'test de mise à jour', sql: `CREATE TABLE zz_maj_test (id INTEGER PRIMARY KEY, note TEXT); INSERT INTO zz_maj_test (note) VALUES ('migration appliquee');` };
EOF
python3 -I - "$REPO2" "$NEXT" <<'EOF'
import json, sys
r, v = sys.argv[1], sys.argv[2]
p = r + '/server/src/db/migrate.ts'; t = open(p).read()
t = t.replace("\nexport interface Migration", "\nimport { m099 } from './migrations/099_test_maj';\n\nexport interface Migration", 1)
import re
t, n = re.subn(r"(export const MIGRATIONS: Migration\[\] = \[[^\]]*)\]", lambda m: m.group(1) + ", m099]", t, count=1)
assert n == 1, 'liste des migrations introuvable'
open(p, 'w').write(t)
d = json.load(open(r + '/package.json')); d['version'] = v; json.dump(d, open(r + '/package.json', 'w'), indent=2, ensure_ascii=False)
import re
c = re.sub(r'(?m)^## ', lambda m: f'## {v}\n- Test : évolution de la structure de la base de données.\n\n## ', open(r + '/CHANGELOG.md', encoding='utf-8').read(), count=1)
open(r + '/CHANGELOG.md', 'w', encoding='utf-8').write(c)
EOF
python3 "$REPO2/outils/build-release.py" --update --out "$WORK/rel2" >/dev/null 2>&1
rm -rf upd3 && mkdir upd3 && python3 -I -c "
import zipfile; zipfile.ZipFile('$WORK/rel2/TFPOOL-mise-a-jour-v$NEXT.zip').extractall('upd3')"
node upd3/outils/appliquer-mise-a-jour.mjs --yes --install "$INST" > t8.log 2>&1; chk "code de sortie 0" "$?" "0"
chk "version $NEXT installée" "$(ver)" "$NEXT"
DBQ="const D=require('$INST/node_modules/better-sqlite3');const q=(f)=>{const d=new D(f,{readonly:true});const r=[!!d.prepare(\"SELECT 1 FROM sqlite_master WHERE name='zz_maj_test'\").get(),d.prepare('SELECT COUNT(*) n FROM customers').get().n,d.prepare('SELECT COUNT(*) n FROM users').get().n].join(',');d.close();return r};"
chk "base actuelle : nouvelle table présente, client et compte conservés" "$(node -e "$DBQ console.log(q('$INST/data/tfpool.db'))")" "true,1,1"
PROT="$(ls -t "$INST"/data/backups/avant-mise-a-jour-v${VERSION}-* | head -1)"
chk "sauvegarde d'avant = état d'origine (sans la nouvelle table, jamais écrasée)" "$(node -e "$DBQ console.log(q('$PROT'))")" "false,1,1"
node "$INST/outils/annuler-mise-a-jour.mjs" --yes > t8b.log 2>&1; chk "retour arrière : code 0" "$?" "0"
chk "retour arrière : version $VERSION" "$(ver)" "$VERSION"
startsrv; chk "l'ancienne version rouvre la base déjà migrée" "$(login)" "200"; stopsrv

echo; echo "RÉSULTAT : $pass OK, $fail ECHEC   (dossier de travail : $WORK)"
[ "$fail" -eq 0 ]
