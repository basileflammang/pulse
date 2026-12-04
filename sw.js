// App-shell cache so Pulse opens instantly and offline. Data lives in IndexedDB, not here.
const CACHE = "pulse-v2";
const SHELL = ["./", "index.html", "styles.css", "manifest.webmanifest", "js/app.js", "js/engine.js", "js/bioage.js",
  "js/charts.js", "js/store.js", "js/google.js", "js/config.js", "icons/icon-180.png", "icons/icon-192.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== "GET") return; // never touch Google calls
  // network first (so updates land), cache as fallback
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match("index.html"))));
});
