const CACHE_NAME = "pokeca-judge-v8";
const NETWORK_TIMEOUT_MS = 2000;

const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./src/calc.js",
  "./src/app.js",
  "./config/thresholds.json",
  "./config/fees.json",
  "./data/cards.json",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(cache =>
        Promise.all(
          PRECACHE_URLS.map(url =>
            fetch(new Request(url, { cache: "no-cache" }))
              .then(res => {
                if (res && res.ok) return cache.put(url, res);
              })
              .catch(() => null)
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

function fetchWithTimeout(request, timeoutMs, bypassHttpCache = false) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    const req = bypassHttpCache
      ? new Request(request.url, {
          method: request.method,
          headers: request.headers,
          cache: "no-cache",
          credentials: request.credentials,
          redirect: request.redirect
        })
      : request;
    fetch(req)
      .then(res => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch(err => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function networkFirstWithTimeout(request, timeoutMs) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await fetchWithTimeout(request, timeoutMs, true);
    if (res && res.ok) {
      cache.put(request, res.clone());
      return res;
    }
    throw new Error(`HTTP ${res?.status}`);
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (request.mode === "navigate") {
      const fallback = await cache.match("./index.html");
      if (fallback) return fallback;
    }
    return new Response("Offline", { status: 503, statusText: "Service Unavailable" });
  }
}

async function cacheFirstAsset(request, timeoutMs = 4000) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const res = await fetchWithTimeout(request, timeoutMs, false);
    if (res && (res.ok || res.type === "opaque")) {
      cache.put(request, res.clone());
    }
    return res;
  } catch {
    return new Response("", { status: 504, statusText: "Asset Offline" });
  }
}

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Chart.js CDN: Cache-first (immutable versioned asset)
  if (url.origin === "https://cdn.jsdelivr.net") {
    event.respondWith(cacheFirstAsset(request));
    return;
  }

  // Only handle same-origin requests
  if (url.origin !== self.location.origin) return;

  // Icons: Cache-first
  if (url.pathname.includes("/icons/")) {
    event.respondWith(cacheFirstAsset(request));
    return;
  }

  // HTML / JS / JSON / manifest: Network-first with 2s timeout + ETag revalidation
  // Always reflects updates immediately when online, falls back to cache offline/weak signal
  event.respondWith(networkFirstWithTimeout(request, NETWORK_TIMEOUT_MS));
});
