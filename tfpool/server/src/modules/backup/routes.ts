import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config';
import { badRequest, notFound } from '../../lib/errors';
import { requirePerm } from '../../auth/middleware';
import { clientIp } from '../../auth/sessions';
import { logActivity } from '../../lib/activity';
import { emitChange } from '../../lib/realtime';
import { getSetting } from '../settings/service';
import { getBackupStatus, isBackupName, listBackups, runBackup } from './service';

export const backupRouter = Router(); // /api/backups

backupRouter.get('/', requirePerm('backup.manage'), (_req, res) => {
  const files = listBackups();
  res.json({
    status: getBackupStatus(),
    settings: getSetting('backup'),
    directory: config.backupDir,
    dbFile: config.dbFile,
    files,
    totalSize: files.reduce((a, f) => a + f.size, 0),
  });
});

backupRouter.post('/run', requirePerm('backup.manage'), async (req, res) => {
  const s = await runBackup('manual', req.user!);
  emitChange('backup', 'activity');
  res.status(s.ok ? 201 : 500).json({ status: s, files: listBackups() });
});

/** Téléchargement d'une sauvegarde (nom strictement validé : aucun chemin arbitraire). */
backupRouter.get('/:name/download', requirePerm('backup.manage'), (req, res) => {
  const name = String(req.params.name);
  if (!isBackupName(name)) throw badRequest('Nom de sauvegarde invalide.');
  const file = path.join(config.backupDir, name);
  if (!fs.existsSync(file)) throw notFound('Sauvegarde introuvable.');
  logActivity({ user: req.user!, action: 'backup.download', entityType: 'backup', entityId: name, summary: `Sauvegarde ${name} téléchargée`, ip: clientIp(req) });
  res.download(file, name);
});
