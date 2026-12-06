# TF POOL - référence technique

## Stack
Node >= 22, Express 5, TypeScript, SQLite (better-sqlite3, WAL, `synchronous = FULL`), zod, exceljs, React 19 + Vite + TanStack Query + lucide-react, CSS à jetons faits main, PWA. Tests serveur : `node:test` via tsx (`npm test`, 86 tests). Migrations : `server/src/db/migrations` (001-007).

## Dossiers utiles
- `shared/pricing.ts` : moteur de tarifs (paliers, `repeatGrid`, `openTime`, `sessionMode` 'hourly'|'block', `nextPriceStep`).
- `server/src/modules/{catalog,stock,orders,sessions,reservations,tables,tariffs}` ; `catalog/import.ts` = import Excel (feuilles Menu, Recettes, Achats ingredients, Achats Produit ; ne jamais écraser l'existant).
- `client/src/pages/stock/*` (Carte, Ingrédients, Achats, Inventaire, Bilan, Mouvements), `components/ui.tsx` (`DecimalInput`), `lib/print.ts` + `components/Ticket.tsx` (tickets client/cuisine).
- `outils/` : `build-release.py`, `appliquer-mise-a-jour.mjs`, `annuler-mise-a-jour.mjs`, `tester-mise-a-jour.sh`, `creer-raccourci.ps1`, `tfpool.ico`.
- Racine `tfpool/` : `1-Installer`, `2-Demarrer`, `3-Tester-DEMO`, `4-Sauvegarder`, `5-Autoriser-acces-a-distance`, `6-Annuler-derniere-mise-a-jour` (.bat), `LISEZ-MOI.txt`, `ACCES-A-DISTANCE.txt`.

## Règles métier du client (à reconfirmer avec le gérant si doute)
- Billard : 30 min = 5 000 Ar ; au-delà 8 000 Ar/heure (1 h 30 = 12 000 en « heure non définie »). Mode « 30 min » : 5 000 Ar par demi-heure entamée. Choix du mode à chaque partie ; changeable en cours.
- Réservation « heure non définie » : table gardée 2 h (`OPEN_ENDED_HOLD_MIN`).
- Stock : ingrédients = produits `kind='ingredient'`, recettes = `product_components` (quantité décimale par portion), `roundQty` 6 décimales, déduction à la création de commande, restitution si annulée, réglage `blockOutOfStock`. Stock de départ = **onglet Inventaire** (import Excel crée à 0, produits « épuisés » tant que non compté).
- Ticket cuisine sans prix (plats en gros) + ticket client ; impression `window.print` (pas d'impression silencieuse par défaut).

## Packaging Windows pour non-techniciens
- `node_modules` précompilés dans le ZIP, `--ignore-scripts`, sources/`binding.gyp` de better-sqlite3 retirés (sinon node-gyp/Python exigé : échec réel vu chez le client sur Node 26).
- Vérifier Node >= 22 dans l'installateur. Installer dans `C:\TFPOOL`, **pas sur le Bureau** (OneDrive).
- Fichiers `.bat` et `LISEZ-MOI.txt` en ASCII (pas d'accents) pour éviter l'affichage cassé.
- Raccourci « TF POOL Manager » avec logo, créé par PowerShell (relu mais jamais exécuté sur Windows).

## Système de mise à jour
ZIP léger + `APPLIQUER-LA-MISE-A-JOUR.bat`. Étapes : contrôle version / serveur arrêté / hash des dépendances de production ; sauvegarde (`dist/cli-backup.js`) + copie protégée `avant-mise-a-jour-v…db` ; snapshot `_ancienne-version` ; remplacement `dist`, `client/dist`, `docs`, `shared` ; vérification `cli-backup.js --verifier` ; retour automatique si échec. `.bat` jamais écrasés sauf `--include`. Changement de dépendances de production => « paquet complet » requis.

## Pièges rencontrés
- Sauvegarde d'avant mise à jour écrasée par la sauvegarde de vérification de la même seconde → mode `--verifier` sans sauvegarde.
- Hash de verrouillage : ne hacher que les paquets de production non-dev (sinon faux positifs au changement de version).
- `X-Forwarded-Host` : ne faire confiance que si `config.trustProxy`.
- API : toute écriture exige l'en-tête `X-TF-Client: 1` (CSRF) ; l'origine doit correspondre.
- Dropdown client mobile : ancrer sur toute la ligne (le bouton « Nouveau client » le tronquait).
- Playwright de test : `NODE_PATH=/opt/node22/lib/node_modules` (ne pas écraser avec le node_modules du projet).
- Libellé « 1.5 h 30 » → afficher « 1 h 30 ».
