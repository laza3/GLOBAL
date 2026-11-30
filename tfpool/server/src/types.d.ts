import type { AuthUser } from './auth/sessions';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      authSessionId?: string;
    }
  }
}
export {};
