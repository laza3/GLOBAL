import type { Router } from 'express';
import { dashboardRouter } from './modules/dashboard/routes';

/**
 * Enregistre les routes des modules métier. Les modules sont ajoutés phase par phase
 * (tables/sessions/tarifs/caisse → commandes/stock → clients/réservations → tournois/finances …).
 */
export function registerOperationalRoutes(api: Router) {
  api.use('/dashboard', dashboardRouter);
}
