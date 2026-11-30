import type { Router } from 'express';
import { dashboardRouter } from './modules/dashboard/routes';
import { tablesRouter } from './modules/tables/routes';
import { sessionsRouter } from './modules/sessions/routes';
import { tariffsRouter } from './modules/tariffs/routes';
import { cashRouter, invoicesRouter, methodsRouter, paymentsRouter } from './modules/cash/routes';
import { customersRouter } from './modules/customers/routes';
import { loungeRouter } from './modules/lounge/routes';
import { catalogRouter } from './modules/catalog/routes';
import { stockRouter } from './modules/stock/routes';
import { ordersRouter } from './modules/orders/routes';
import { loyaltyRouter } from './modules/loyalty/routes';
import { reservationsRouter } from './modules/reservations/routes';
import { tournamentsRouter } from './modules/tournaments/routes';
import { financeRouter } from './modules/finance/routes';
import { backupRouter } from './modules/backup/routes';

/**
 * Enregistre les routes des modules métier. Les modules sont ajoutés phase par phase
 * (tables/sessions/tarifs/caisse → commandes/stock → clients/réservations → tournois/finances …).
 */
export function registerOperationalRoutes(api: Router) {
  api.use('/dashboard', dashboardRouter);
  api.use('/tables', tablesRouter);
  api.use('/sessions', sessionsRouter);
  api.use('/tariffs', tariffsRouter);
  api.use('/cash', cashRouter);
  api.use('/invoices', invoicesRouter);
  api.use('/payments', paymentsRouter);
  api.use('/payment-methods', methodsRouter);
  api.use('/customers', customersRouter);
  api.use('/lounge-tables', loungeRouter);
  api.use('/catalog', catalogRouter);
  api.use('/stock', stockRouter);
  api.use('/orders', ordersRouter);
  api.use('/loyalty', loyaltyRouter);
  api.use('/reservations', reservationsRouter);
  api.use('/tournaments', tournamentsRouter);
  api.use('/finance', financeRouter);
  api.use('/backups', backupRouter);
}
