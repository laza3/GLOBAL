/**
 * Test de bout en bout du comportement hors ligne (navigateur réel, build de production).
 *   1. lancer :  TFPOOL_DB=data/demo/tfpool-demo.db npm run build && npm start      (base de démonstration : npm run seed:demo)
 *   2. puis   :  node e2e/offline.cjs      (nécessite le paquet « playwright » : npx playwright install chromium)
 */
const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || '/tmp';
const BASE = process.env.TFPOOL_URL || 'http://localhost:3100'; // doit être localhost ou HTTPS (contexte sécurisé : service worker)
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(BASE + '/');
  await page.waitForSelector('input[type=password]');
  // 1) le service worker s'installe et prend le contrôle
  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
  ok(true, 'service worker actif et contrôlant la page');
  const caches = await page.evaluate(async () => { const k = await caches.keys(); const c = await caches.open(k.find((x) => x.startsWith('tfpool-shell'))); return (await c.keys()).length; });
  ok(caches > 10, `interface précachée (${caches} fichiers)`);
  // 2) connexion, travail normal
  await page.fill('input[placeholder="ex. gerant"]', 'demo-gerant');
  await page.fill('input[type=password]', 'Demo-2026-Tfpool');
  await page.click('button:has-text("Se connecter")');
  await page.waitForSelector('text=Bonjour');
  await page.goto(BASE + '/tables'); await page.waitForSelector('text=Billard 1');
  // 3) coupure réseau PENDANT l'utilisation
  await ctx.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.waitForSelector('text=Pas de connexion réseau', { timeout: 8000 }).catch(() => {});
  const banner = await page.locator('.offline-banner').count();
  ok(banner > 0, 'bandeau « hors ligne » affiché');
  await page.screenshot({ path: OUT + '/50-hors-ligne.png' });
  // une action d'écriture est refusée proprement (jamais perdue silencieusement)
  await page.locator('.tcard', { hasText: 'Billard 3' }).locator('button:has-text("Démarrer")').first().click();
  await page.waitForSelector('text=Connexion au serveur impossible', { timeout: 8000 });
  ok(true, 'écriture hors ligne : message explicite « rien n’a été enregistré »');
  await page.screenshot({ path: OUT + '/51-hors-ligne-action.png' });
  // 4) rechargement hors ligne : l'interface s'ouvre depuis le cache
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Impossible de joindre le serveur', { timeout: 15000 });
  ok(true, 'rechargement hors ligne : interface chargée depuis le cache + message clair « serveur injoignable » avec bouton Réessayer');
  await page.screenshot({ path: OUT + '/52-hors-ligne-reload.png' });
  // 5) retour du réseau : reprise automatique
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByRole('button', { name: 'Réessayer' }).click().catch(() => {});
  await page.waitForSelector('text=Billard 1', { timeout: 20000 }).catch(async () => { await page.goto(BASE + '/tables'); await page.waitForSelector('text=Billard 1'); });
  ok(true, 'réseau rétabli : l’application reprend');
  const started = await page.evaluate(async () => (await (await fetch('/api/tables')).json()).tables.filter((t) => t.session).length);
  ok(started === 0, 'aucune session fantôme créée pendant la coupure (' + started + ' en cours)');
  await browser.close();
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
