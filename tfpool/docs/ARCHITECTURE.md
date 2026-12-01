# TF POOL — Architecture technique

Logiciel de gestion **exclusivement** dédié à la salle de billard TF POOL (Madagascar).
Devise : Ariary (Ar, entiers, pas de décimales) · Fuseau : Africa/Antananarivo (UTC+3, pas d'heure d'été) · **5 tables de billard** (« Billard 1–5 ») et **12 tables clients** (« Table 1–12 », lieu de service des commandes), toutes configurables.

## 1. Principe de déploiement (décision structurante)

```
 ┌────────────── Salle TF POOL (réseau local) ──────────────┐
 │  PC principal  ── serveur TF POOL (Node + SQLite) ◄── tablettes / autres PC (Wi-Fi)
 │       ▲  base de données unique = source de vérité + sauvegardes automatiques
 └───────┼──────────────────────────────────────────────────┘
         │  tunnel HTTPS sécurisé (Cloudflare Tunnel / Tailscale) — optionnel
         ▼
   Smartphone du gérant (PWA, consultation à distance, mêmes comptes + permissions)
```

* **Le serveur tourne sur le PC principal de la salle.** Une coupure Internet n'arrête donc *pas* le travail du
  personnel : tous les postes de la salle parlent au serveur par le réseau local. C'est la vraie stratégie « hors ligne » :
  les données ne dépendent pas d'un cloud.
* Le gérant consulte le même serveur à distance via un tunnel HTTPS. Quand Internet revient, son téléphone se
  resynchronise (rien à fusionner : il n'y a qu'**une seule base**, côté salle).
* Si le **réseau local** coupe pour un poste, le client PWA ne perd rien silencieusement : bandeau « hors ligne », écritures
  **refusées immédiatement** (jamais exécutées plus tard à l'insu de l'employé), reprise automatique au retour du réseau.
  Il n'y a volontairement **pas** de file d'écritures hors ligne — voir `docs/OFFLINE.md` pour ce qui est réellement implémenté et testé.
* Alternative possible (à valider) : héberger le serveur sur un VPS. Le code est identique ; seule la stratégie hors-ligne change.

## 2. Stack

| Couche | Choix | Pourquoi |
|---|---|---|
| Serveur | Node ≥ 20, **Express 5**, TypeScript, **zod** (validation) | simple, éprouvé, contrôles métier côté serveur |
| Base | **SQLite** (`better-sqlite3`, mode WAL, FK activées) | fiable, transactions ACID, un seul fichier à sauvegarder, API `backup()` en ligne |
| Temps réel | **SSE** (`/api/stream`) | traverse les proxys/tunnels, reconnexion auto, suffisant (serveur → clients) |
| Auth | mots de passe **scrypt**, jetons de session opaques hachés en base, cookie `HttpOnly` + `SameSite=Lax` | pas de JWT à révoquer, déconnexion réelle |
| Client | **React 19 + Vite + TypeScript**, React Router, TanStack Query, Recharts, lucide | SPA installable (PWA), cache + invalidation par événements SSE |
| Style | CSS maison à base de *design tokens* (identité du logo), « Liquid Glass » mesuré | cohérence et contrôle total de la lisibilité |
| Export | `exceljs` (Excel), `pdfkit` (PDF), tickets HTML imprimables 58/80 mm | |

Code **partagé** (`shared/`) : liste des permissions, moteur de tarification, utilitaires date/monnaie.
Le client affiche le montant en direct avec *exactement* le même moteur que le serveur ; le serveur reste l'autorité au moment de clôturer.

## 3. Arborescence

```
tfpool/
  shared/            permissions, pricing, money, time (utilisés par serveur ET client)
  server/src/
    index.ts app.ts config.ts
    db/              connection, migrate, migrations/00x_*.ts, seed
    lib/             erreurs, validation, http, activité, temps réel (SSE)
    auth/            password, sessions, middleware (authenticate / requirePermission)
    modules/         un dossier par domaine métier (routes + service)
  server/tests/      tests d'intégration (node:test)
  client/            SPA + PWA (manifest, service worker, icônes dérivées du logo)
  data/              base SQLite + sauvegardes + uploads  (hors git)
  docs/
```

## 4. Règles métier clés (toutes appliquées côté serveur, dans des transactions)

1. **Une seule session active par table** : index unique partiel `sessions(table_id) WHERE status IN ('active','paused')`.
2. **Une facture par session** : `invoices.session_id UNIQUE`. Fin de session → ligne « Billard » ajoutée dans la même
   transaction que le passage à `ended` ⇒ impossible de transmettre deux fois à la caisse.
3. **Tarifs non rétroactifs** : au démarrage d'une session on stocke un *instantané* de la grille (`pricing_snapshot`).
   Modifier un tarif n'affecte jamais une session déjà démarrée ni terminée ; chaque modification est historisée (`tariff_changes`).
4. **Paiements** : clé d'idempotence unique (anti double paiement), montant ≤ reste dû, lié à l'utilisateur et à la caisse ouverte.
   **Rien n'est jamais supprimé** : annulation (`voided`, motif obligatoire) ou remboursement (ligne `refund`, motif obligatoire).
   Une annulation n'est possible que dans le même poste de caisse ; après clôture, on rembourse (le poste clôturé reste figé).
5. **Caisse** : un seul poste ouvert à la fois. Solde théorique = fond de caisse + espèces encaissées − remboursements espèces
   ± mouvements manuels. Écart = montant compté − solde théorique.
6. **Vocabulaire financier strictement séparé** :
   * **Chiffre d'affaires** = lignes de facture non annulées (billard / boissons / restauration / autres, remises à part), à la date de la prestation.
   * **Encaissements** = paiements − remboursements, à la date d'encaissement, par moyen de paiement.
   * **Reste dû** = CA facturé − encaissements.
   * **Dépenses** = dépenses d'exploitation ; **Achats de stock** = entrées de stock valorisées (affichés à part).
   * **Bénéfice estimé** = CA − coût des marchandises vendues − dépenses d'exploitation (formule affichée dans l'interface).
7. **Stock** : le stock d'un produit suivi est décrémenté à la création de la commande, restitué si elle est annulée.
   Un plat peut avoir une recette (composants) : ce sont alors les ingrédients qui sont consommés.
8. **Réservations** : refus serveur des chevauchements sur une même table (`début < fin_autre ET fin > début_autre`).

## 5. Schéma de base de données (résumé)

* **Noyau** (`001`) : `settings`, `roles`, `users`, `auth_sessions`, `login_history`, `activity_log`, `counters`
* **Exploitation** (`002`) : `billiard_tables`, `tariff_plans`, `tariff_changes`, `promotions`, `customers`, `sessions`,
  `session_players`, `session_events`, `invoices`, `invoice_lines`, `payment_methods`, `cash_sessions`, `cash_movements`, `payments`
* **Catalogue & stock** (`003`) : `product_categories`, `suppliers`, `products`, `product_components`, `stock_movements`, `orders`, `order_items`
* **Clients, réservations** (`004`) : `loyalty_rewards`, `loyalty_ledger`, `reservations`
* **Tournois & finances** (`005`) : `tournaments`, `tournament_players`, `tournament_matches`, `expense_categories`, `expenses`

Conventions : montants en **entiers Ariary** ; horodatages en **millisecondes UTC** ; `business_date` (AAAA-MM-JJ, fuseau
Madagascar) stocké sur les lignes comptables pour des rapports rapides et stables ; clés étrangères activées ; aucune
suppression physique des données comptables.

## 6. Rôles & permissions

Les permissions sont des clés fines (`payments.refund`, `tariffs.manage`, `dashboard.finance`…). Les rôles
Administrateur / Caissier / Employé sont fournis avec des permissions par défaut ; **le gérant peut modifier les
permissions des rôles Caissier/Employé et créer d'autres rôles** (Paramètres). Le rôle Administrateur est verrouillé
(toutes les permissions). Chaque route serveur déclare la permission requise ; l'interface masque seulement ce qui est interdit.

## 7. Sécurité

scrypt + sel par utilisateur · jetons de session hachés (SHA-256) en base, expiration glissante, révocation à la déconnexion
ou à la désactivation du compte · verrouillage temporaire après échecs répétés · cookie `HttpOnly`/`SameSite=Lax` (+ `Secure`
derrière HTTPS) · en-tête obligatoire sur les écritures + contrôle d'`Origin` (anti-CSRF) · `helmet` (CSP) · validation `zod`
de toutes les entrées · journal d'activité des opérations sensibles · **aucun mot de passe par défaut** : le premier lancement
ouvre un assistant de création du compte gérant.

## 8. Sauvegardes & fiabilité

* Sauvegarde automatique planifiée (API `backup()` de SQLite, cohérente à chaud) + à l'arrêt ; rétention configurable ;
  dossier de destination configurable (ex. disque externe / dossier synchronisé) ; vérification `integrity_check`.
* Restauration : commande `npm run restore -- <fichier>` (serveur arrêté, la base courante est conservée à côté).
* Hors ligne côté client : voir `docs/OFFLINE.md` (comportement vérifié en navigateur réel : `e2e/offline.cjs`).

## 9. Décisions à valider par le gérant

| # | Décision prise par défaut | Où la changer |
|---|---|---|
| 1 | **Tarif « demi-heure / heure non définie »** (règle indiquée par le gérant) : heure non définie = 5 000 Ar jusqu'à 30 min puis 8 000 Ar l'heure par demi-heure entamée (4 000 Ar) ; 30 min annoncées = 5 000 Ar par demi-heure entamée. Ancien mode « répéter la grille » et « minutes supplémentaires » toujours disponibles. **À confirmer par le propriétaire.** | Paramètres → Tarifs |
| 2 | Début de la journée comptable : **00:00** (utile si la salle ferme après minuit). | Paramètres → Établissement |
| 3 | Le stock est décrémenté **à la création de la commande** (restitué à l'identique si annulée). Refus des produits épuisés, désactivable. | Paramètres → Commandes & réservations |
| 4 | Le prix d'achat d'un produit = **dernier prix d'achat** saisi à l'entrée de stock. | — |
| 5 | Arrondi des montants de remise : **100 Ar**. | Paramètres → Caisse |
| 6 | Paiement partiel **autorisé**. | Paramètres → Caisse |
| 7 | Caissier/Employé **sans** droit d'annuler/rembourser par défaut (le gérant peut le faire à distance). | Paramètres → Rôles |
| 8 | Hébergement : serveur sur le PC de la salle + tunnel pour le gérant. | — |
| 9 | **Fidélité désactivée** par défaut (aucune règle inventée) ; points = ⌊total / X Ar⌋ à la facture soldée. | Paramètres → Fidélité |
| 10 | Commande d'une table client : **addition cumulée** par table ; commande sur un billard : ajoutée à la **facture de la session** (ou encaissée séparément). | Prise de commande |
| 11 | Inscription à un tournoi (frais) : **facture de tournoi** à encaisser en caisse ; revenus classés « Autres ». | Tournois |
| 12 | Bénéfice estimé = CA − coût des marchandises − dépenses d'exploitation ; trésorerie = encaissements − dépenses − achats de stock. | Finances (définitions affichées) |
| 13 | Employé : pas d'inscription de joueurs aux tournois ni de catalogue par défaut (permissions configurables). | Employés → Rôles |

## 10. Ingrédients, recettes, achats, inventaire, import Excel (v1.2.0)

* Les **ingrédients** sont des produits `kind = ingredient` (non vendus, toujours suivis en stock) ; une **recette** = lignes `product_components` (ingrédient, quantité **décimale** par portion). Chaque vente retire les ingrédients ; l'annulation les restitue à l'identique.
* Quantités de stock à **6 décimales** (`roundQty`) : une recette peut demander 0,00375 kg ; le contrôle d'intégrité `/stock/verify` compare le solde à la somme des mouvements.
* **Achat en une saisie** (`POST /stock/purchases`, atomique : toutes les lignes ou aucune) ; le dernier prix d'achat alimente le coût des recettes. **Inventaire** (`POST /stock/inventory`) : on envoie les quantités comptées, seuls les écarts créent un mouvement `adjustment`.
* **Bilan** (`GET /stock/report?from&to`, export Excel) : stock début, entrées, consommé (ventes − annulations), pertes, ajustements, stock fin ; plus les plats vendus avec coût et marge.
* **Import Excel** (`POST /catalog/import/preview` puis `/apply`) : lecture des valeurs de cellules uniquement (aucune macro). L'aperçu n'écrit rien ; l'enregistrement est transactionnel et ne modifie jamais un produit existant (relançable sans doublon). Les données du client ne sont **jamais** dans le dépôt ni dans les paquets : l'import se fait chez le gérant.
* **Ticket cuisine** : `GET /orders/:id/kitchen-ticket[?items=ids]` (plats de catégorie « restauration » seulement, sans prix) ; impression navigateur 58/80 mm comme le ticket de paiement.
