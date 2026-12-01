# Mises à jour de TF POOL — guide de la personne qui livre

## Ce que reçoit le propriétaire
* **Installation neuve** : `TFPOOL-installation-vX.Y.Z.zip` (~16 Mo, composants inclus) — à n'utiliser qu'une fois, sur un PC vierge.
* **Mise à jour** : `TFPOOL-mise-a-jour-vX.Y.Z.zip` (~2 Mo) — il l'extrait, double-clique sur `APPLIQUER-LA-MISE-A-JOUR.bat`. Ses données,
  comptes et réglages sont conservés : le dossier `data` n'est **jamais** touché (il n'est dans aucun des deux ZIP).

## Ce que fait l'outil (`outils/appliquer-mise-a-jour.mjs`, Node.js seul)
1. Trouve l'installation (`C:\TFPOOL`, sinon demande le dossier) ; compare les versions (`package.json`) ; refuse si TF POOL est ouvert,
   si la version installée est plus récente, ou si les **composants de production** ont changé (empreinte du `package-lock.json`) → il faut alors le paquet complet.
2. **Sauvegarde** la base (`dist/cli-backup.js`) ; échec ⇒ on s'arrête sans rien modifier. Une copie protégée
   `data/backups/avant-mise-a-jour-vX-AAAAMMJJ-HHMMSS.db` est conservée (jamais écrasée, hors rotation).
3. Garde l'ancienne version dans `_ancienne-version/` (une seule).
4. Remplace `dist`, `client/dist`, `docs`, `shared` et quelques fichiers racine (`package.json`, `LISEZ-MOI.txt`, `README.md`…).
   **Les `.bat` de l'installation ne sont pas écrasés** (le propriétaire a pu les adapter) : pour en livrer un modifié, ajouter `--include NOM.bat`.
5. **Contrôle** : ouvre la base avec le nouveau code (`dist/cli-backup.js --verifier`) = applique les migrations + `integrity_check`, sans créer de sauvegarde.
   Échec ⇒ retour automatique à l'ancienne version. Journal : `data/historique-mises-a-jour.txt`.
6. `6-Annuler-derniere-mise-a-jour.bat` (`outils/annuler-mise-a-jour.mjs`) restaure `_ancienne-version/` après coup (code seulement ; la base n'est pas modifiée).

## Livrer une version
1. Développer et tester (`npm test`, `npm run typecheck`).
2. Incrémenter `version` dans `package.json` (1.1.0 → 1.1.1 correctif, 1.2.0 nouveauté) **et** ajouter une section `## x.y.z` à `CHANGELOG.md`
   (ses lignes `- ` deviennent les « Nouveautés » affichées lors de la mise à jour).
3. `python3 outils/build-release.py` → `release/` (ou `--update` seul ; `--include FICHIER` pour un `.bat` modifié).
4. Envoyer **uniquement** `TFPOOL-mise-a-jour-vX.Y.Z.zip`. Si les composants ont changé, l'outil le dit : envoyer alors le paquet complet.
5. Vérifier le scénario complet : `bash outils/tester-mise-a-jour.sh` (refus si ouvert, refus si composants changés, succès avec données conservées,
   migration de la base, retour arrière, panne simulée → retour automatique).

## Règles de compatibilité (à respecter pour que « sans perdre les données » reste vrai)
* **Migrations additives uniquement** (`server/src/db/migrations/`) : nouvelle table, nouvelle colonne avec valeur par défaut. Ne **jamais** modifier une migration
  déjà livrée, ni renommer/supprimer une colonne : l'ancienne version doit pouvoir rouvrir une base déjà migrée (retour arrière).
* Les migrations sont transactionnelles : un échec laisse la base inchangée.
* Ne rien écrire dans `data/` depuis les paquets. Les réglages utilisateur vivent dans la base, pas dans les fichiers livrés.
* Une règle métier nouvelle qui change un montant (ex. tarifs) doit être **désactivée par défaut sur les bases existantes** (voir migration 006) et activée
  explicitement par le gérant ; les sessions déjà démarrées gardent leur grille (non rétroactif).
