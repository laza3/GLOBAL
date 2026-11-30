import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config';
import { badRequest, notFound } from '../../lib/errors';
import { body, parse, z } from '../../lib/validate';
import { requirePerm } from '../../auth/middleware';
import { clientIp } from '../../auth/sessions';
import { logActivity } from '../../lib/activity';
import { emitChange } from '../../lib/realtime';
import { tx } from '../../db/connection';
import { SECTION_KEYS, getAllSettings, saveSetting, settingsSchemas, type SectionKey } from './service';

export const settingsRouter = Router();

settingsRouter.get('/', requirePerm('settings.view', 'settings.manage'), (_req, res) => {
  res.json({ settings: getAllSettings() });
});

const diff = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out[k] = { from: a[k], to: b[k] };
  }
  return out;
};

const SECTION_LABELS: Record<SectionKey, string> = {
  business: "Informations de l'établissement", hours: "Horaires d'ouverture", cash: 'Caisse', orders: 'Commandes', loyalty: 'Fidélité',
  ticket: 'Tickets', backup: 'Sauvegardes', reservations: 'Réservations', appearance: 'Apparence',
};

settingsRouter.put('/:section', requirePerm('settings.manage'), (req, res) => {
  const section = req.params.section as SectionKey;
  if (!SECTION_KEYS.includes(section) || section === 'appearance') throw notFound('Section inconnue.');
  const value = body(req, settingsSchemas[section] as z.ZodTypeAny);
  tx(() => {
    const before = getAllSettings()[section] as unknown as Record<string, unknown>;
    saveSetting(section, value, req.user!.id);
    const changes = diff(before, value as Record<string, unknown>);
    if (Object.keys(changes).length)
      logActivity({ user: req.user!, action: `settings.${section}`, entityType: 'settings', entityId: section, summary: `Paramètres « ${SECTION_LABELS[section]} » modifiés`, detail: changes, ip: clientIp(req) });
  });
  emitChange('settings', 'activity');
  res.json({ ok: true, settings: getAllSettings() });
});

// ───────────── Logo personnalisé (optionnel — le logo officiel TF POOL est le logo par défaut) ─────────────
const logoSchema = z.object({ dataUrl: z.string().max(3_000_000) });
const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

settingsRouter.put('/appearance/logo', requirePerm('settings.manage'), (req, res) => {
  const { dataUrl } = body(req, logoSchema);
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw badRequest('Format de logo non supporté (PNG, JPEG ou WebP).');
  const ext = MIME_EXT[m[1]!]!;
  const buf = Buffer.from(m[2]!, 'base64');
  if (buf.length > 2_000_000) throw badRequest('Logo trop volumineux (2 Mo maximum).');
  fs.mkdirSync(config.uploadDir, { recursive: true });
  const file = `logo-${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(config.uploadDir, file), buf);
  tx(() => {
    const prev = getAllSettings().appearance.logoFile;
    saveSetting('appearance', { logoFile: file }, req.user!.id);
    logActivity({ user: req.user!, action: 'settings.logo', entityType: 'settings', entityId: 'logo', summary: 'Logo modifié', detail: { prev, file }, ip: clientIp(req) });
  });
  emitChange('settings', 'activity');
  res.json({ ok: true, logoFile: file });
});

settingsRouter.delete('/appearance/logo', requirePerm('settings.manage'), (req, res) => {
  tx(() => {
    saveSetting('appearance', { logoFile: null }, req.user!.id);
    logActivity({ user: req.user!, action: 'settings.logo', entityType: 'settings', entityId: 'logo', summary: 'Logo remis par défaut (logo officiel TF POOL)', ip: clientIp(req) });
  });
  emitChange('settings', 'activity');
  res.json({ ok: true });
});

/** Sert le logo personnalisé ; sinon 404 et le client retombe sur le logo officiel statique. */
export function serveLogo(_req: import('express').Request, res: import('express').Response) {
  const f = getAllSettings().appearance.logoFile;
  if (!f || !/^logo-\d+\.(png|jpg|webp)$/.test(f)) return res.status(404).end();
  const p = path.join(config.uploadDir, f);
  if (!fs.existsSync(p)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=300');
  res.sendFile(p);
}

void parse;
