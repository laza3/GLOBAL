---
name: logiciel-local-pour-client
description: Use when building, packaging, updating or explaining a business management app (billiard hall, shop, restaurant) that runs on ONE Windows PC at a non-technical client's premises, with a helper/installer between you and the owner - USB install package, owner-applied update ZIP, remote viewing via Tailscale, Excel import, French answers. Also use when the user mentions TF POOL, "le gérant/responsable", "mise à jour", "paquet pour la clé USB".
---

# Logiciel local pour un client (méthode TF POOL)

Méthode éprouvée sur TF POOL (`tfpool/`, salle de billard à Madagascar). Détails techniques et pièges : `tfpool-reference.md` (même dossier). Architecture complète : `tfpool/docs/ARCHITECTURE.md`.

## Qui est qui
- L'utilisateur = **l'installateur/aide**, PAS le propriétaire. « Le responsable / gérant » = le propriétaire de la salle. Ne jamais confondre les deux dans les explications.
- Réponses **en français**, simples, par étapes numérotées, avec les noms exacts des boutons et menus.

## Règles de conduite (l'utilisateur les a demandées)
1. **Ne pas en faire trop.** Faire ce qui est demandé, pas plus. Pas de « bonus » non demandés (« on se calme un peu »).
2. **Avant de générer quelque chose de gros** : si l'utilisateur dit « explique-moi d'abord », exposer le plan en quelques lignes + les vraies questions, et attendre.
3. **Une demande = une livraison complète** : code, tests, version, CHANGELOG, ZIP, commit/push, fichiers envoyés, réponse. Pas de demi-livraison.
4. **Honnêteté** : dire ce qui n'a PAS été testé (Windows réel, imprimante thermique, téléphone via Tailscale). Ne jamais prétendre le contraire.
5. **Pas de PR** sauf demande explicite. Branche de travail indiquée par la session ; commit + `git push -u origin <branche>`.

## Principes d'architecture (ne pas remettre en cause sans demande)
- **Un seul PC serveur dans la salle**, base SQLite locale. Les autres postes (tablettes, téléphone) sont de simples navigateurs : aucune donnée sur eux, aucune synchronisation.
- **Pas de cloud** (Vercel/Neon proposés puis écartés par l'utilisateur) : les données ne dépendent jamais d'Internet.
- **Accès à distance du gérant : Tailscale** (réseau privé, aucun port ouvert). Marche sur n'importe quel Wi-Fi/4G ; exige PC allumé + TF POOL lancé.
- **Hors connexion : refuser clairement l'écriture** (« rien n'a été enregistré »), jamais de file d'attente silencieuse. Paiements : clé d'idempotence.
- Argent en **entiers (Ariary)**, fuseau UTC+3. Les tarifs sont **figés dans la session** (instantané) : un changement de tarif n'est pas rétroactif.
- Migrations de base **additives uniquement** (sinon l'annulation d'une mise à jour casse).

## Confidentialité
Le dépôt GitHub est public. **Jamais** dans le dépôt ni dans un ZIP : fichiers Excel du client, recettes, fournisseurs, noms de personnes, base `.db`. Le client importe ses fichiers lui-même via l'interface. Avant tout ZIP : scanner les extensions interdites (`.xlsx .xlsm .db .db-wal .env`).

## Cycle de livraison (à chaque version)
1. Modifier le code. `npx tsc --noEmit -p client/tsconfig.json` (et serveur : `npm run typecheck`).
2. Monter `version` dans `tfpool/package.json` + ajouter `## x.y.z` en tête de `CHANGELOG.md` (les notes du ZIP viennent de là). Mettre à jour `LISEZ-MOI.txt` si un libellé change (ASCII uniquement).
3. `npm run build` puis `npm test` (tous verts).
4. Test navigateur Playwright sur un vrai serveur de test (base vide, `TFPOOL_DATA_DIR`, en-tête `X-TF-Client: 1` pour l'API) ; regarder les captures. Avec les vraies données du client quand elles existent (en local seulement).
5. `bash outils/tester-mise-a-jour.sh` (35 vérifications : données conservées, retour auto, annulation).
6. `python3 outils/build-release.py --out <dossier> --include 6-Annuler-derniere-mise-a-jour.bat --raccourcis` → `TFPOOL-mise-a-jour-vX.Y.Z.zip` (~2,6 Mo) + `TFPOOL-installation-vX.Y.Z.zip` (~16 Mo).
7. Scanner les ZIP (données privées), commit, push, **SendUserFile** des deux ZIP.
8. Répondre : ce qui change, ce qui a été vérifié, comment l'appliquer (extraire, double-clic `APPLIQUER-LA-MISE-A-JOUR.bat`, relancer ; version visible en bas du menu), limites non testées.

## Façon d'expliquer au gérant
Pas de jargon. Un chemin de menu exact (« Stock & produits → Inventaire »), ce qui se passe, ce qui est conservé. Toujours rappeler : les données sont dans le dossier `data` du PC principal, jamais touché par une mise à jour.

## Erreurs déjà commises (ne pas répéter)
- Annoncer des droits/menus sans vérifier le code (ex. menu du caissier). Vérifier avant d'affirmer.
- Champ entier pour des quantités décimales (0,125 kg) → utiliser `DecimalInput`.
- Lancer un binaire téléchargé : le classifieur l'a refusé ; ne pas contourner.
- Voir `tfpool-reference.md` pour la liste complète.
