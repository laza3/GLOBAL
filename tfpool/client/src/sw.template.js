/* TF POOL — service worker (généré au build par client/vite.config.ts : la liste des fichiers et l'identifiant de version sont injectés).
 *
 * Rôle RÉEL et limité :
 *  - mettre l'application (interface) en cache pour qu'elle s'ouvre même sans réseau après un premier chargement ;
 *  - ne JAMAIS mettre en cache l'API (/api/*) : les données financières et les droits viennent toujours du serveur.
 * Les écritures hors ligne sont gérées par la file d'attente de l'application (voir docs/OFFLINE.md), pas ici.
 */
const BUILD = '__BUILD_ID__';
const SHELL_CACHE = 'tfpool-shell-' + BUILD;
const RUNTIME_CACHE = 'tfpool-runtime';
const PRECACHE = __PRECACHE__;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((c) => c.addAll(['/', ...PRECACHE]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('tfpool-shell-') && k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // jamais en cache

  // Navigation : réseau d'abord (version à jour), repli sur l'interface en cache si hors ligne.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put('/', copy));
          return res;
        })
        .catch(() => caches.match('/').then((r) => r || new Response('Hors ligne', { status: 503 }))),
    );
    return;
  }

  // Fichiers statiques : cache d'abord (les noms /assets/* sont versionnés), sinon réseau puis mise en cache.
  event.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok && (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/brand/') || url.pathname.startsWith('/icons/'))) {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});
