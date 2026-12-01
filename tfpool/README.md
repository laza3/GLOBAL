# TF POOL — logiciel de gestion

Logiciel de gestion de la salle de billard **TF POOL** (Madagascar) : tables et sessions chronométrées, caisse, commandes
(12 tables clients), stock, clients et fidélité, réservations, tournois, finances et rapports, employés et permissions.
Application web installable (PWA), pensée pour le PC de la salle, les tablettes et le téléphone du gérant.

> Ce logiciel est **exclusivement** destiné à TF POOL (pas un SaaS multi-établissements).
> Architecture et règles métier : [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · Coupures réseau : [`docs/OFFLINE.md`](docs/OFFLINE.md)

## Installation sur le PC principal de la salle

Prérequis : **Node.js 22 ou plus récent** ([nodejs.org](https://nodejs.org)).

**Sous Windows, le plus simple** : utilisez le ZIP « TFPOOL-installation » (composants et logiciel déjà prêts, aucun Internet
nécessaire) et double-cliquez sur `1-Installer-TFPOOL.bat`, puis « **TF POOL Manager** » (raccourci avec le logo, créé dans le dossier et sur le Bureau ; il lance `2-Demarrer-TFPOOL.bat`) — voir `LISEZ-MOI.txt`.
À partir des sources :

```bash
cd tfpool
npm install --ignore-scripts   # better-sqlite3 embarque ses binaires : aucune compilation (ni Python) nécessaire
npm run build
npm start
```

Ouvrez ensuite **http://localhost:3000** sur ce PC. Au **premier lancement**, un assistant crée le compte du gérant
(aucun mot de passe par défaut n'existe). Les données sont dans `data/` (base `tfpool.db`, sauvegardes, logo).

* **Autres postes de la salle** (tablettes, PC) : `http://<adresse-IP-du-PC>:3000` (autorisez le port 3000 dans le pare-feu Windows,
  et réservez une IP fixe au PC dans votre box).
* **Démarrage automatique** (Windows) : planificateur de tâches → « au démarrage de l'ordinateur » → `npm start` dans le dossier
  `tfpool`, ou un gestionnaire de processus comme [PM2](https://pm2.keymetrics.io) (`pm2 start dist/server.js --name tfpool`).

### Consultation à distance par le gérant (téléphone)
**Recommandé : réseau privé [Tailscale](https://tailscale.com)** (gratuit) — aucun port ouvert sur la box, rien d'exposé sur Internet.
Le PC de la salle et le téléphone rejoignent le même réseau privé ; le gérant ouvre `http://100.x.y.z:3000` (adresse Tailscale du PC)
et se connecte avec **son compte gérant** (le compte Tailscale est le sien, pas celui de l'installateur). Pas-à-pas : [`ACCES-A-DISTANCE.txt`](ACCES-A-DISTANCE.txt)
(sous Windows, `5-Autoriser-acces-a-distance.bat` ouvre le pare-feu pour le seul réseau Tailscale).

*Option avancée — adresse HTTPS publique* ([Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/),
`tailscale serve`/funnel) : lancez alors le serveur avec `TFPOOL_TRUST_PROXY=1` (le cookie devient `Secure`, l'IP réelle est journalisée,
`X-Forwarded-Host` est pris en compte pour la garde anti-CSRF). L'application peut alors s'installer sur l'écran d'accueil (PWA).
Cela expose l'écran de connexion sur Internet : verrouillage après 5 échecs, mais **ne partagez jamais une adresse sans HTTPS**.

## Mises à jour (sans perdre les données)
Une mise à jour est un **petit ZIP (~2 Mo)** : le propriétaire l'extrait et double-clique sur `APPLIQUER-LA-MISE-A-JOUR.bat`.
L'outil sauvegarde la base, garde l'ancienne version de côté, remplace le logiciel (le dossier `data` n'est jamais touché), contrôle le résultat et
revient tout seul en arrière en cas de problème (`6-Annuler-derniere-mise-a-jour.bat` pour revenir en arrière après coup).
Fabrication et règles : [`docs/MISES-A-JOUR.md`](docs/MISES-A-JOUR.md) · historique : [`CHANGELOG.md`](CHANGELOG.md).

## Variables d'environnement (facultatives)

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Adresse d'écoute |
| `TFPOOL_DATA_DIR` | `./data` | Dossier des données |
| `TFPOOL_DB` | `<data>/tfpool.db` | Fichier de base de données |
| `TFPOOL_BACKUP_DIR` | `<data>/backups` | Dossier des sauvegardes |
| `TFPOOL_TRUST_PROXY` | `0` | `1` derrière un tunnel / proxy HTTPS |
| `TFPOOL_SESSION_IDLE_HOURS` | `12` | Déconnexion automatique après inactivité |

## Sauvegardes (automatiques) et restauration
* Sauvegarde **à chaud** toutes les 6 h (réglable), **vérifiée** (contrôle d'intégrité), avec rotation, plus une copie à l'arrêt du serveur.
* **Configurez la copie supplémentaire** (autre disque, clé USB, dossier synchronisé) : *Paramètres → Sauvegardes*.
* Sauvegarde manuelle : bouton dans l'interface, ou `npm run backup` (ZIP Windows : `4-Sauvegarder-maintenant.bat`, ou `node dist\cli-backup.js`).
* Restauration (serveur **arrêté**) : `npm run restore -- <fichier.db>` (vérifie), puis relancer avec `--yes`. L'ancienne base est conservée.
  Avec le ZIP Windows (sans npm) : `node dist\cli-restore.js <fichier.db>` puis `node dist\cli-restore.js <fichier.db> --yes`.

## Données de démonstration (jamais dans la base réelle)
```bash
npm run seed:demo                       # (ZIP Windows : 3-Tester-avec-donnees-DEMO.bat) crée data/demo/tfpool-demo.db (clients « [DÉMO] », comptes demo-*)
TFPOOL_DB=data/demo/tfpool-demo.db npm start
```
Comptes : `demo-gerant` / `demo-caisse` / `demo-employe` — mot de passe `Demo-2026-Tfpool`. Le nom de l'établissement affiche « — DÉMO ».

## Développement et tests
```bash
npm run dev          # serveur (3000) + interface (5173, rechargement à chaud)
npm test             # 58 tests d'intégration (base en mémoire)
npm run typecheck    # serveur + client
node e2e/offline.cjs # test navigateur du mode hors ligne (voir e2e/)
```

## Ce qui a été vérifié
* **Tests d'intégration** : authentification et verrouillage, permissions côté serveur, double session impossible (contrôle + index unique),
  facture unique par session, tarifs non rétroactifs, anti double paiement (idempotence, 3 envois simultanés), annulations/remboursements
  tracés, écarts de caisse, stock exact (restitution à l'identique), additions de tables, fidélité auto-corrigée, réservations sans chevauchement,
  tableaux de tournoi de 2 à 33 joueurs, séparation CA / encaissements / bénéfice, exports Excel et PDF, sauvegardes vérifiées, temps réel, en-têtes de sécurité.
* **Navigateur réel** : rendu bureau et mobile, thèmes sombre/clair, service worker, comportement hors ligne.

## Décisions à valider par le gérant
Voir le tableau de [`docs/ARCHITECTURE.md` §9](docs/ARCHITECTURE.md). Les plus importantes :
1. **Tarif au-delà d'1 h** : règle appliquée par défaut, indiquée par TF POOL — la grille se répète (heures pleines à 8 000 Ar, le reste selon la grille :
   1 h 30 = 13 000 Ar, 2 h = 16 000 Ar, 2 h 30 = 21 000 Ar). **À confirmer par le propriétaire** ; modifiable dans *Paramètres → Tarifs*.
2. **Fidélité** désactivée par défaut (à vous de fixer la règle : 1 point par X Ar, récompenses).
3. **Horaires d'ouverture** non renseignés ; **début de journée comptable** à minuit (utile de le décaler si la salle ferme après minuit).
