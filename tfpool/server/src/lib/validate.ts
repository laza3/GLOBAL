import { z, ZodError, type ZodTypeAny } from 'zod';
import type { Request } from 'express';
import { unprocessable, badRequest } from './errors';

// Messages d'erreur zod en français (affichés tels quels dans l'interface).
z.setErrorMap((issue, ctx) => {
  switch (issue.code) {
    case z.ZodIssueCode.invalid_type:
      if (issue.received === 'undefined' || issue.received === 'null') return { message: 'Ce champ est obligatoire.' };
      return { message: issue.expected === 'number' ? 'Un nombre est attendu.' : issue.expected === 'string' ? 'Un texte est attendu.' : 'Valeur invalide.' };
    case z.ZodIssueCode.too_small:
      if (issue.type === 'string') return { message: issue.minimum === 1 ? 'Ce champ est obligatoire.' : `Minimum ${issue.minimum} caractères.` };
      if (issue.type === 'number') return { message: `La valeur doit être ≥ ${issue.minimum}.` };
      if (issue.type === 'array') return { message: `Au moins ${issue.minimum} élément(s) requis.` };
      break;
    case z.ZodIssueCode.too_big:
      if (issue.type === 'string') return { message: `Maximum ${issue.maximum} caractères.` };
      if (issue.type === 'number') return { message: `La valeur doit être ≤ ${issue.maximum}.` };
      break;
    case z.ZodIssueCode.invalid_enum_value:
      return { message: 'Valeur non autorisée.' };
    case z.ZodIssueCode.invalid_string:
      if (issue.validation === 'email') return { message: 'Adresse e-mail invalide.' };
      break;
  }
  return { message: ctx.defaultError };
});

export function formatZod(err: ZodError) {
  const fields: Record<string, string> = {};
  for (const i of err.issues) {
    const key = i.path.join('.') || '_';
    if (!fields[key]) fields[key] = i.message;
  }
  const first = err.issues[0];
  const where = first && first.path.length ? `« ${first.path.join('.')} » : ` : '';
  return { message: `${where}${first?.message ?? 'Données invalides.'}`, fields };
}

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const f = formatZod(r.error);
    throw unprocessable(f.message, f.fields);
  }
  return r.data;
}

export const body = <S extends ZodTypeAny>(req: Request, schema: S): z.infer<S> => parse(schema, req.body ?? {});
export const query = <S extends ZodTypeAny>(req: Request, schema: S): z.infer<S> => parse(schema, req.query ?? {});

export function intParam(req: Request, name = 'id'): number {
  const v = Number(req.params[name]);
  if (!Number.isInteger(v) || v <= 0) throw badRequest(`Identifiant « ${name} » invalide.`);
  return v;
}

// Briques réutilisables
export const zId = z.coerce.number().int().positive();
export const zAmount = z.number().int('Montant entier attendu (Ariary).').min(0).max(1_000_000_000);
export const zPosAmount = z.number().int('Montant entier attendu (Ariary).').positive('Le montant doit être supérieur à 0.').max(1_000_000_000);
export const zText = (max = 200) => z.string().trim().max(max);
export const zReq = (max = 200) => z.string().trim().min(1).max(max);
export const zOpt = (max = 500) => z.string().trim().max(max).optional().nullable();
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ.');
export const zHHMM = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Heure attendue au format HH:MM.');
export const zBool = z.union([z.boolean(), z.literal(0), z.literal(1)]).transform((v) => (v ? 1 : 0));
export const zReason = z.string().trim().min(3, 'Un motif (3 caractères minimum) est obligatoire.').max(300);
export { z };
