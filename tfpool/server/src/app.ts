import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { ZodError } from 'zod';
import { APP_VERSION, config } from './config';
import { AppError } from './lib/errors';
import { formatZod } from './lib/validate';
import { csrfGuard, loadUser, requireAuth } from './auth/middleware';
import { sseHandler } from './lib/realtime';
import { authRouter } from './modules/auth/routes';
import { activityRouter, rolesRouter, usersRouter } from './modules/users/routes';
import { serveLogo, settingsRouter } from './modules/settings/routes';
import { registerOperationalRoutes } from './routes';
import { getDb } from './db/connection';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"],
          'img-src': ["'self'", 'data:', 'blob:'],
          'font-src': ["'self'", 'data:'],
          'connect-src': ["'self'"],
          'worker-src': ["'self'"],
          'manifest-src': ["'self'"],
          'frame-ancestors': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      hsts: false, // activé par le proxy HTTPS (tunnel) ; ne pas forcer en HTTP local
    }),
  );
  app.use(compression({ filter: (req, res) => (req.path === '/api/stream' ? false : compression.filter(req, res)) }));
  app.use(express.json({ limit: '4mb' }));

  if (!config.isTest) {
    app.use('/api', (req, res, next) => {
      const t0 = Date.now();
      res.on('finish', () => {
        if (req.path !== '/stream' && req.path !== '/health') console.log(`${req.method} /api${req.path} ${res.statusCode} ${Date.now() - t0}ms`);
      });
      next();
    });
  }

  // ── API ──
  const api = express.Router();
  api.use(loadUser);
  api.use(csrfGuard);
  api.get('/health', (_req, res) => {
    const ok = getDb().prepare('SELECT 1 AS ok').get() as { ok: number };
    res.json({ ok: ok.ok === 1, time: Date.now(), version: APP_VERSION });
  });
  api.get('/brand/logo', serveLogo);
  api.get('/stream', requireAuth, sseHandler);
  api.use('/auth', authRouter);
  api.use('/users', usersRouter);
  api.use('/roles', rolesRouter);
  api.use('/activity', activityRouter);
  api.use('/settings', settingsRouter);
  registerOperationalRoutes(api);
  api.use((_req, _res, next) => next(new AppError(404, 'not_found', 'Route inconnue.')));
  app.use('/api', api);

  // ── Client (PWA) ──
  if (fs.existsSync(config.clientDist)) {
    app.get('/sw.js', (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.clientDist, 'sw.js'));
    });
    app.use(express.static(config.clientDist, { maxAge: '1h', setHeaders: (res, p) => { if (p.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache'); } }));
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.clientDist, 'index.html'));
    });
  }

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    if (err instanceof ZodError) {
      const f = formatZod(err);
      res.status(422).json({ error: { code: 'validation_error', message: f.message, details: f.fields } });
      return;
    }
    const e = err as { code?: string; message?: string; type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'bad_json', message: 'Corps de requête invalide (JSON attendu).' } });
      return;
    }
    if (e?.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'too_large', message: 'Données trop volumineuses.' } });
      return;
    }
    if (typeof e?.code === 'string' && e.code.startsWith('SQLITE_CONSTRAINT')) {
      // Dernier filet de sécurité : les index uniques (double session, double facture, double paiement) protègent aussi la base.
      console.error('[constraint]', e.message);
      res.status(409).json({ error: { code: 'constraint', message: "Opération refusée : elle entre en conflit avec des données existantes (doublon ou état incompatible)." } });
      return;
    }
    console.error('[error]', err);
    res.status(500).json({ error: { code: 'internal', message: 'Erreur interne du serveur. L’incident a été enregistré.' } });
  };
  app.use(onError);
  return app;
}
