import type { NextFunction, Request, Response } from 'express';
import { forbidden, unauthorized, AppError } from '../lib/errors';
import { COOKIE_NAME, readCookie, resolveSession } from './sessions';
import type { PermissionKey } from '@shared/permissions';
import { config } from '../config';

/** Charge l'utilisateur courant (si connecté). N'échoue jamais : voir requireAuth. */
export function loadUser(req: Request, _res: Response, next: NextFunction) {
  const r = resolveSession(readCookie(req, COOKIE_NAME));
  if (r) {
    req.user = r.user;
    req.authSessionId = r.sid;
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(unauthorized());
  next();
}

/** Autorise si l'utilisateur possède AU MOINS UNE des permissions listées. Contrôle réel côté serveur. */
export const requirePerm =
  (...perms: PermissionKey[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (req.user.mustChangePassword) return next(new AppError(403, 'password_change_required', 'Vous devez changer votre mot de passe avant de continuer.'));
    if (!perms.some((p) => req.user!.permissions.includes(p))) return next(forbidden());
    next();
  };

export const hasPerm = (req: Request, p: PermissionKey) => !!req.user?.permissions.includes(p);

/**
 * Protection CSRF (en plus de SameSite=Lax) : les écritures exigent l'en-tête X-TF-Client (impossible à poser depuis
 * un autre site sans préflight CORS) et, si le navigateur envoie Origin, celui-ci doit correspondre à l'hôte.
 */
export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-tf-client') !== '1') return next(new AppError(403, 'csrf', 'Requête refusée (en-tête de sécurité manquant).'));
  const origin = req.get('origin');
  if (origin) {
    try {
      const o = new URL(origin);
      // X-Forwarded-Host n'est crédible que derrière un tunnel/proxy déclaré (TFPOOL_TRUST_PROXY=1) ; sinon un client pourrait le forger.
      const fwd = config.trustProxy ? req.get('x-forwarded-host')?.split(',')[0]?.trim() : undefined;
      const host = fwd || req.get('host');
      if (host && o.host !== host) return next(new AppError(403, 'csrf', 'Origine de la requête non autorisée.'));
    } catch {
      return next(new AppError(403, 'csrf', 'Origine invalide.'));
    }
  }
  next();
}
