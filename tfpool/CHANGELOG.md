# Historique des versions

Chaque version a une section « ## x.y.z » ; ses lignes « - » sont reprises comme « Nouveautés » dans le fichier de mise à jour.

## 1.2.1
- L'import du fichier Excel est devenu discret : plus de bouton dans la barre d'outils de la Carte, seulement un petit lien « Importer depuis un fichier Excel » en bas de la page (réservé à ceux qui gèrent le catalogue).

## 1.2.0
- Tarifs : nouveau mode « demi-heure / heure non définie ». Heure non définie : 5 000 Ar jusqu'à 30 min, puis 8 000 Ar l'heure compté par demi-heure entamée (1 h 30 = 12 000 Ar). 30 minutes annoncées : 5 000 Ar chaque demi-heure entamée (30 + 30 min = 10 000 Ar). Actif d'office sur une installation neuve ; sur une installation existante, à choisir dans Paramètres > Tarifs > Modifier.
- Parties : bouton « 30 min » à côté de « Démarrer » ; le mode peut être changé pendant la partie (crayon sur la table). Les sessions déjà en cours gardent leur calcul.
- Réservations : bouton « Heure non définie » (le client paie le temps réellement joué ; la table reste gardée 2 h). La durée 1 h 30 s'affiche correctement.
- Cuisine : boutons « Ticket cuisine » (plats seulement, sans prix, gros caractères) et « Ticket client » sur chaque commande, et fenêtre « Commande enregistrée » après une commande contenant des plats.
- Ingrédients et recettes, simplifiés : onglets Carte, Ingrédients, Achats, Inventaire et Bilan dans « Stock & produits ». Quantités à virgule (0,125 kg de farine), coût et marge de chaque plat en direct, plats « sans recette » ou « vendus à perte » signalés.
- Achat en une saisie (plusieurs ingrédients d'un coup), inventaire par comptage, bilan des entrées et sorties par période avec export Excel.
- Import du fichier Excel de la salle (plats, recettes, ingrédients, boissons) avec aperçu et points à vérifier avant d'enregistrer ; rien n'est écrasé et on peut le relancer sans doublon.
- Stock : les quantités sont maintenues à 6 décimales (une recette peut demander 0,00375 kg de levure).

## 1.1.1
- Raccourci « TF POOL Manager » avec le logo TF POOL, créé dans le dossier du logiciel et sur le Bureau : un double-clic ouvre le logiciel (l'ancien raccourci « TF POOL » du Bureau est remplacé).
- La fenêtre noire du serveur s'appelle maintenant « TF POOL Manager ».

## 1.1.0
- Tarifs : au-delà d'1 h, la grille se répète (1 h 30 = 13 000 Ar, 2 h = 16 000 Ar, 2 h 30 = 21 000 Ar). À choisir dans Paramètres > Tarifs > Modifier > « Au-delà de la dernière tranche ».
- Réservations : nouveau bouton « Nouveau client » à côté du champ Client (création sans quitter la page, sans doublon de numéro).
- Mises à jour : le logiciel se met désormais à jour avec un petit fichier, sans toucher aux données (avec sauvegarde automatique et retour arrière).
- La version du logiciel est affichée en bas du menu de gauche.

## 1.0.0
- Première version : tables et sessions, caisse, commandes, stock, clients, réservations, tournois, finances, employés, sauvegardes, accès à distance.
