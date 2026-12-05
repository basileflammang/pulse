// App-shell cache so Pulse opens instantly and offline. Data lives in IndexedDB, not here.
const CACHE = "pulse-v5"; // bump on every deploy that changes the shell
const SHELL = ["./", "index.html", "styles.css", "manifest.webmanifest", "js/app.js", "js/engine.js", "js/bioage.js",
  "js/charts.js", "js/store.js", "js/google.js", "js/config.js", "js/viz.js", "js/detail.js", "js/coach.js",
  "js/discover.js", "js/science.js", "js/algos/training.js", "js/algos/sleep.js", "js/algos/timeseries.js", "js/algos/anomaly.js", "js/algos/circadian.js",  "js/forecast.js", "css/viz.css", "css/detail.css", "css/coach.css", "css/discover.css",
  "css/forecast.css", "icons/icon-180.png", "icons/icon-192.png"];
// cache: "reload" so install never copies a stale file out of the browser's HTTP cache
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== "GET") return; // never touch Google calls
  // network first (so updates land), revalidating with the server instead of trusting the HTTP
  // cache's heuristic freshness; the SW cache is the offline fallback
  // (a navigation request can't be re-created with an init, so it goes through as is)
  const req = e.request.mode === "navigate" ? e.request : new Request(e.request, { cache: "no-cache" });
  e.respondWith(fetch(req).then((r) => {
    const copy = r.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match("index.html"))));
});
