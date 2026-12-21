// オフライン対応: ネットワーク優先、失敗時にキャッシュを使う
const CACHE = "mhrsb-sim-v31";
const ASSETS = ["./", "index.html", "css/style.css", "js/app.js", "js/store.js", "js/solver.js", "js/worker.js", "js/search.js", "js/swipe.js", "data/wilds/master.json", "data/master.json", "data/calc_sb.json", "js/calc.js", "manifest.webmanifest", "icons/favicon-32.png", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
