const CACHE = 'amate-offline-shell-__OFFLINE_VERSION__';
const CORE = '__OFFLINE_CORE__';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(CORE.map(url => new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('amate-offline-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('message', event => {
  if (event.data?.type !== 'prepare-offline') return;
  // Refill an evicted shell before reporting a new download as available offline.
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(CORE.map(url => new Request(url, { cache: 'reload' })))).then(() => event.ports[0]?.postMessage('ready')).catch(() => event.ports[0]?.postMessage('error')));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Only the small, public reader is cached. Sessions, APIs and authenticated HTML never are.
  if (CORE.includes(url.pathname)) {
    event.respondWith(caches.open(CACHE).then(async cache => {
      const saved = await cache.match(url.pathname);
      if (saved) return saved;
      const response = await fetch(request);
      if (response.ok) await cache.put(url.pathname, response.clone());
      return response;
    }));
    return;
  }
  if (request.mode === 'navigate' && ['/', '/app'].includes(url.pathname)) {
    event.respondWith((async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch(request, { signal: controller.signal });
        if (response.status >= 500) throw new Error('Application unavailable');
        return response;
      }
      catch {
        const offline = new URL('/offline.html', url.origin);
        for (const key of ['document', 'workspace']) if (url.searchParams.has(key)) offline.searchParams.set(key, url.searchParams.get(key));
        return Response.redirect(offline.href, 302);
      } finally { clearTimeout(timer); }
    })());
  }
});
