/**
 * Catalogue des permissions TF POOL. Partagé serveur/client.
 * Le serveur est l'autorité (middleware requirePermission) ; le client ne fait que masquer l'interface.
 */
export interface PermissionDef {
  key: string;
  label: string;
  group: string;
  /** Permission donnant accès à des informations financières sensibles. */
  sensitive?: boolean;
}

export const PERMISSION_DEFS = [
  // Tableau de bord
  { key: 'dashboard.view', label: "Voir le tableau de bord (activité, tables, commandes)", group: 'Tableau de bord' },
  { key: 'dashboard.finance', label: "Voir les chiffres d'affaires et revenus du tableau de bord", group: 'Tableau de bord', sensitive: true },
  // Tables & sessions
  { key: 'tables.view', label: 'Consulter les tables', group: 'Tables & sessions' },
  { key: 'tables.manage', label: 'Configurer les tables / mettre en maintenance', group: 'Tables & sessions' },
  { key: 'sessions.operate', label: 'Démarrer, mettre en pause, reprendre et terminer une session', group: 'Tables & sessions' },
  { key: 'sessions.cancel', label: 'Annuler une session (erreur de démarrage)', group: 'Tables & sessions', sensitive: true },
  { key: 'sessions.override_price', label: "Modifier le montant d'une session à la clôture", group: 'Tables & sessions', sensitive: true },
  { key: 'sessions.history', label: "Consulter l'historique des sessions", group: 'Tables & sessions' },
  // Tarifs
  { key: 'tariffs.view', label: 'Consulter les tarifs et promotions', group: 'Tarifs' },
  { key: 'tariffs.manage', label: 'Modifier les tarifs et promotions', group: 'Tarifs', sensitive: true },
  // Caisse
  { key: 'cash.view', label: 'Consulter la caisse, les factures et les transactions', group: 'Caisse', sensitive: true },
  { key: 'payments.create', label: 'Enregistrer un paiement', group: 'Caisse' },
  { key: 'payments.void', label: 'Annuler un paiement (avec justification)', group: 'Caisse', sensitive: true },
  { key: 'payments.refund', label: 'Rembourser un paiement (avec justification)', group: 'Caisse', sensitive: true },
  { key: 'cash.register', label: 'Ouvrir / fermer la caisse', group: 'Caisse', sensitive: true },
  { key: 'cash.history', label: "Historique des ouvertures/fermetures de caisse", group: 'Caisse', sensitive: true },
  { key: 'discounts.apply', label: 'Appliquer une remise / promotion sur une facture', group: 'Caisse', sensitive: true },
  // Commandes, produits, stock
  { key: 'orders.view', label: 'Consulter les commandes', group: 'Commandes & stock' },
  { key: 'orders.manage', label: 'Créer et faire avancer les commandes', group: 'Commandes & stock' },
  { key: 'orders.cancel', label: 'Annuler une commande', group: 'Commandes & stock' },
  { key: 'products.view', label: 'Consulter le catalogue', group: 'Commandes & stock' },
  { key: 'products.manage', label: 'Gérer produits, catégories et prix', group: 'Commandes & stock' },
  { key: 'stock.view', label: 'Consulter les stocks', group: 'Commandes & stock' },
  { key: 'stock.manage', label: 'Entrées, sorties, pertes, fournisseurs', group: 'Commandes & stock' },
  // Clients, réservations, tournois
  { key: 'customers.view', label: 'Consulter les clients', group: 'Clients & réservations' },
  { key: 'customers.manage', label: 'Créer / modifier les clients', group: 'Clients & réservations' },
  { key: 'loyalty.manage', label: 'Gérer la fidélité (récompenses, ajustements de points)', group: 'Clients & réservations' },
  { key: 'reservations.view', label: 'Consulter les réservations', group: 'Clients & réservations' },
  { key: 'reservations.manage', label: 'Créer / modifier les réservations', group: 'Clients & réservations' },
  { key: 'tournaments.view', label: 'Consulter les tournois', group: 'Tournois' },
  { key: 'tournaments.manage', label: 'Organiser les tournois', group: 'Tournois' },
  // Finances
  { key: 'finance.view', label: 'Consulter les finances et rapports', group: 'Finances', sensitive: true },
  { key: 'expenses.manage', label: 'Saisir et modifier les dépenses', group: 'Finances', sensitive: true },
  { key: 'reports.export', label: 'Exporter les rapports (PDF / Excel)', group: 'Finances', sensitive: true },
  // Administration
  { key: 'users.view', label: 'Consulter les employés', group: 'Administration' },
  { key: 'users.manage', label: 'Créer / modifier / désactiver les comptes', group: 'Administration', sensitive: true },
  { key: 'roles.manage', label: 'Modifier les rôles et permissions', group: 'Administration', sensitive: true },
  { key: 'activity.view', label: "Consulter le journal d'activité et l'historique des connexions", group: 'Administration', sensitive: true },
  { key: 'settings.view', label: 'Consulter les paramètres', group: 'Administration' },
  { key: 'settings.manage', label: 'Modifier les paramètres', group: 'Administration', sensitive: true },
  { key: 'backup.manage', label: 'Gérer les sauvegardes', group: 'Administration', sensitive: true },
] as const satisfies readonly PermissionDef[];

export type PermissionKey = (typeof PERMISSION_DEFS)[number]['key'];
export const ALL_PERMISSIONS: PermissionKey[] = PERMISSION_DEFS.map((p) => p.key);
export const PERMISSION_SET = new Set<string>(ALL_PERMISSIONS);

export const isPermissionKey = (k: string): k is PermissionKey => PERMISSION_SET.has(k);

export interface DefaultRole {
  key: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: PermissionKey[];
}

/** Rôles fournis à l'installation. Le gérant peut modifier cashier/employee et créer d'autres rôles. */
export const DEFAULT_ROLES: DefaultRole[] = [
  {
    key: 'admin',
    name: 'Administrateur / Gérant',
    description: 'Accès complet : finances, employés, tarifs, paramètres, rapports, consultation à distance.',
    isSystem: true,
    permissions: [...ALL_PERMISSIONS],
  },
  {
    key: 'cashier',
    name: 'Caissier',
    description: 'Paiements, caisse, consultation des sessions et des commandes.',
    isSystem: false,
    permissions: [
      'dashboard.view', 'tables.view', 'sessions.history', 'tariffs.view',
      'cash.view', 'payments.create', 'cash.register',
      'orders.view', 'products.view', 'stock.view',
      'customers.view', 'reservations.view', 'tournaments.view',
    ],
  },
  {
    key: 'employee',
    name: 'Employé',
    description: 'Tables, sessions et commandes. Aucun accès aux données financières.',
    isSystem: false,
    permissions: [
      'dashboard.view', 'tables.view', 'sessions.operate',
      'orders.view', 'orders.manage', 'products.view',
      'customers.view', 'customers.manage', 'reservations.view', 'reservations.manage', 'tournaments.view',
    ],
  },
];
