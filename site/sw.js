// NWS Radar offline support. On install it keeps a copy of the app itself (precache list below) so it opens with no
// signal. Pages and code: network first, the copy if the network fails or takes over 4 s. Alert zone outlines
// (zones/*.json, big and rarely changed): copy first, kept once fetched. Radar images and alerts come from NWS's own
// servers, which this worker never touches.
const CACHE = "nwsradar-16";
const SLOW_MS = 4000;
const PRECACHE = [
  "./", "index.html", "about.html", "css/app.css", "js/app.js", "js/alerts.js", "js/forecast.js", "js/install.js", "js/progress.js", "js/satellite.js", "data/sites.json",
  "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css", "manifest.webmanifest", "favicon.png",
  "img/icon-192.png", "img/icon-512.png", "img/apple-touch-icon.png", "img/mk.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(PRECACHE.map((u) => fetch(u, { cache: "no-cache" }).then((r) => (r.ok ? c.put(u, r) : null)).catch(() => null)));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k !== CACHE && k !== "nwsradar-zones") await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (/\/zones\/[^/]+\.json$/.test(url.pathname)) {          // zone outlines: copy first
    e.respondWith((async () => {
      const c = await caches.open("nwsradar-zones");
      const hit = await c.match(req);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok) c.put(req, r.clone());
      return r;
    })());
    return;
  }
  e.respondWith((async () => {                               // network first, the copy if it fails or dawdles
    const c = await caches.open(CACHE);
    const net = fetch(req).then((r) => {
      if (r.ok) c.put(url.pathname.endsWith("/") ? "./" : req, r.clone());
      return r;
    });
    const first = await Promise.race([net.catch(() => null), new Promise((res) => setTimeout(() => res(null), SLOW_MS))]);
    if (first) return first;
    const cached = (await c.match(req, { ignoreSearch: true })) || (req.mode === "navigate" ? await c.match("./") : undefined);
    return cached || net;
  })());
});
