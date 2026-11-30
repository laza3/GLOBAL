# Coupures réseau : ce qui est réellement garanti

Ce document ne décrit que ce qui est **implémenté et testé**. Il dit aussi clairement ce qui ne l'est pas.

## 1. Le principe : un serveur local dans la salle

Le serveur TF POOL tourne sur le **PC principal de la salle**. Tous les postes de la salle (PC, tablettes) lui parlent par le
**réseau local** (Wi-Fi / câble), pas par Internet.

| Situation | Effet sur le travail du personnel |
|---|---|
| **Internet coupé** (le réseau local fonctionne) | **Aucun.** Sessions, caisse, commandes, stock… tout continue : les données sont dans la base du PC de la salle. |
| Internet coupé, **le gérant est à distance** | Il ne peut plus consulter. Quand Internet revient, son téléphone se resynchronise tout seul : il n'y a rien à fusionner, la base est unique. |
| **Réseau local coupé** pour une tablette | Cette tablette est « hors ligne » (voir §2). Les autres postes ne sont pas affectés. |
| **PC principal éteint / en panne** | Plus personne ne peut travailler. Les données restent sur le disque ; les sauvegardes (autre disque / dossier synchronisé) permettent de redémarrer sur un autre PC (`docs/ARCHITECTURE.md` §8). |

C'est la vraie protection contre les pertes de données : **les données ne dépendent jamais d'un cloud**.

## 2. Ce qui se passe sur un poste qui perd la connexion au serveur (testé en navigateur réel)

Test automatisé : `e2e/offline.cjs` (navigateur Chromium, build de production). Résultats vérifiés :

1. **Le service worker s'installe** et met l'interface en cache (56 fichiers) : après un premier chargement, l'application
   **s'ouvre même sans réseau**.
2. **Bandeau « Pas de connexion réseau »** affiché dès la coupure ; l'état « En direct » devient « Hors ligne ».
3. **Une action d'écriture est refusée immédiatement** avec le message *« Connexion au serveur impossible… rien n'a été enregistré »*.
   Elle n'est **jamais mise en attente puis exécutée plus tard à l'insu de l'employé** (comportement par défaut de TanStack Query
   volontairement désactivé : `networkMode: 'always'`). Aucune session fantôme n'est créée pendant la coupure.
4. **Rechargement hors ligne** : l'interface s'affiche depuis le cache avec *« Impossible de joindre le serveur TF POOL »* et un bouton **Réessayer**.
5. **Retour du réseau** : le flux temps réel (SSE) se reconnecte tout seul, **toutes les données sont rechargées** (resynchronisation complète).

### Protection contre le double paiement après une coupure
Chaque paiement porte une **clé d'idempotence** générée à l'ouverture de la fenêtre. Si le réseau coupe pendant l'envoi et que
l'employé réessaie, le serveur reconnaît la clé et **ne crée jamais un second paiement** (testé : 3 envois simultanés de la même clé → 1 seul paiement).
Même principe pour les remboursements.

## 3. Ce qui n'est PAS implémenté (décision assumée)

* **Pas de file d'attente d'écritures hors ligne** (saisir des sessions/paiements sans serveur puis les rejouer). Raison : dans une
  salle avec un serveur local, la situation « poste sans serveur » est rare et brève ; rejouer plus tard des opérations métier
  (table déjà occupée entre-temps, stock vendu, caisse clôturée) créerait des conflits difficiles à arbitrer, donc un risque
  d'erreur comptable supérieur au bénéfice. Le choix retenu : **refuser clairement** plutôt que de promettre une synchronisation douteuse.
  Si ce besoin se confirme (ex. serveur hébergé sur Internet plutôt qu'à la salle), une file d'attente limitée aux opérations
  idempotentes (paiements, commandes) pourra être ajoutée.
* **Pas de mode « sans serveur du tout »** : l'application n'est pas une base locale autonome dans le navigateur.
* **L'installation PWA et le service worker exigent un contexte sécurisé** : `http://localhost` (sur le PC principal) ou **HTTPS**
  (téléphone du gérant via tunnel). Sur `http://192.168.x.x` (tablette en Wi-Fi), l'application fonctionne comme un site web,
  mais sans mise en cache hors ligne ni installation.

## 4. Recommandations d'exploitation
* PC principal sur **onduleur** (coupure d'électricité fréquente) ; SQLite en mode WAL résiste aux arrêts brutaux, mais l'onduleur évite la perte du dernier instant.
* Configurer la **copie supplémentaire** des sauvegardes (autre disque / clé USB / dossier synchronisé) : Paramètres → Sauvegardes.
* Donner une **adresse IP fixe** au PC principal (réservation DHCP sur la box) pour que les tablettes le retrouvent toujours.
