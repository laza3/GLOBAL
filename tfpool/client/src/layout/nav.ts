import { Activity, CalendarClock, ChartNoAxesCombined, ConciergeBell, LayoutDashboard, Package, Settings, Trophy, UserCog, Users, Wallet, type LucideIcon } from 'lucide-react';
import type { ComponentType } from 'react';
import type { PermissionKey } from '@shared/permissions';
import { PoolTableIcon } from '@/components/icons';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon | ComponentType<{ size?: number }>;
  perms: PermissionKey[];
  group: 'Exploitation' | 'Gestion' | 'Administration';
  /** Les modules s'ajoutent phase par phase : seuls les modules réellement livrés sont affichés. */
  ready: boolean;
  /** Priorité dans la barre mobile (plus petit = plus haut). */
  mobile?: number;
}

export const NAV: NavItem[] = [
  { to: '/', label: 'Tableau de bord', icon: LayoutDashboard, perms: ['dashboard.view'], group: 'Exploitation', ready: true, mobile: 1 },
  { to: '/tables', label: 'Tables', icon: PoolTableIcon, perms: ['tables.view'], group: 'Exploitation', ready: false, mobile: 2 },
  { to: '/caisse', label: 'Caisse', icon: Wallet, perms: ['cash.view', 'payments.create', 'cash.register'], group: 'Exploitation', ready: false, mobile: 3 },
  { to: '/commandes', label: 'Commandes', icon: ConciergeBell, perms: ['orders.view'], group: 'Exploitation', ready: false, mobile: 4 },
  { to: '/reservations', label: 'Réservations', icon: CalendarClock, perms: ['reservations.view'], group: 'Exploitation', ready: false },
  { to: '/stock', label: 'Stock & produits', icon: Package, perms: ['products.view', 'stock.view'], group: 'Gestion', ready: false },
  { to: '/clients', label: 'Clients', icon: Users, perms: ['customers.view'], group: 'Gestion', ready: false },
  { to: '/tournois', label: 'Tournois', icon: Trophy, perms: ['tournaments.view'], group: 'Gestion', ready: false },
  { to: '/finances', label: 'Finances', icon: ChartNoAxesCombined, perms: ['finance.view'], group: 'Gestion', ready: false },
  { to: '/employes', label: 'Employés', icon: UserCog, perms: ['users.view'], group: 'Administration', ready: false },
  { to: '/journal', label: "Journal d'activité", icon: Activity, perms: ['activity.view'], group: 'Administration', ready: false },
  { to: '/parametres', label: 'Paramètres', icon: Settings, perms: ['settings.view', 'settings.manage', 'tariffs.view'], group: 'Administration', ready: false },
];
