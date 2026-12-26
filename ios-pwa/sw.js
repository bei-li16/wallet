/* Release the entire shell together; a waiting worker activates only on user request. */
"use strict";
const VERSION = "1.10.0-1";
const BASE = new URL("./", self.location.href);
const PREFIX = "wallet-pwa:" + BASE.pathname + ":";
const CACHE = PREFIX + VERSION;
const SHELL = [
  "./",
  "./index.html",
  "./css/app.css",
  "./js/vendor/vue.global.prod.js",
  "./js/vendor/echarts.min.js",
  "./js/domain/core.js",
  "./js/storage.js",
  "./js/icons.js",
  "./js/charts.js",
  "./js/app.js",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/maskable-512.png",
  "./icons/apple-touch-icon.png",
].map((path) => new URL(path, BASE).href);
self.addEventListener("install", (event) =>
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll(SHELL.map((url) => new Request(url, { cache: "reload" }))),
      ),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(PREFIX) && key !== CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("message", (event) => {
  if (event.data?.type === "ACTIVATE_UPDATE") self.skipWaiting();
});
let repair;
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.origin !== BASE.origin ||
    !url.pathname.startsWith(BASE.pathname)
  )
    return;
  // Cache only a complete shell. A missing asset can mean eviction or a
  // partially cleared cache. Refill the whole allowlist atomically, never
  // individual responses or arbitrary query URLs.
  const navigate = event.request.mode === "navigate" &&
    (url.pathname === BASE.pathname || url.pathname === BASE.pathname + "index.html");
  const key = navigate ? new URL("./index.html", BASE).href : url.origin + url.pathname;
  if (!SHELL.includes(key)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(key);
    if (cached) return cached;
    if (!repair) repair = (async () => {
      // Don't mix a new release into the old cache while an upgrade is waiting.
      const worker = await fetch(self.location.href, { cache: "no-store" });
      if (!worker.ok || !(await worker.text()).includes('const VERSION = "' + VERSION + '";')) return;
      await cache.addAll(SHELL.map((entry) => new Request(entry, { cache: "reload" })));
    })().finally(() => { repair = null; });
    try { await repair; } catch { /* Still try to open the requested file online. */ }
    return (await cache.match(key)) || fetch(event.request);
  })());
});
