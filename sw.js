const CACHE_NAME = "pokeca-judge-v2";
const JSON_TIMEOUT_MS = 2500;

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
      .then(cache => cache.addAll(PRECACHE_URLS))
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

function fetchWithTimeout(request, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    fetch(request)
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
    const res = await fetchWithTimeout(request, timeoutMs);
    if (res && res.ok) {
      cache.put(request, res.clone());
    }
    return res;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw new Error("Offline and no cached copy available");
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then(res => {
      if (res && (res.ok || res.type === "opaque")) {
        cache.put(request, res.clone());
      }
      return res;
    })
    .catch(() => null);

  if (cached) {
    return cached;
  }
  const networkRes = await networkPromise;
  if (networkRes) return networkRes;
  if (request.mode === "navigate") {
    const fallback = await cache.match("./index.html");
    if (fallback) return fallback;
  }
  return new Response("Offline", { status: 503, statusText: "Service Unavailable" });
}

async function cacheFirstCdn(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const res = await fetchWithTimeout(request, 4000);
    if (res && (res.ok || res.type === "opaque")) {
      cache.put(request, res.clone());
    }
    return res;
  } catch {
    return new Response("", { status: 504, statusText: "CDN Offline" });
  }
}

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Chart.js CDN: Cache-first (immutable versioned asset)
  if (url.origin === "https://cdn.jsdelivr.net") {
    event.respondWith(cacheFirstCdn(request));
    return;
  }

  // Only handle same-origin requests
  if (url.origin !== self.location.origin) return;

  // Config & Data JSON: Network-first with short timeout for weak-signal resilience
  if (url.pathname.endsWith(".json") && !url.pathname.endsWith("manifest.json")) {
    event.respondWith(networkFirstWithTimeout(request, JSON_TIMEOUT_MS));
    return;
  }

  // App shell (HTML / JS / manifest / icons): Stale-While-Revalidate for instant launch
  event.respondWith(staleWhileRevalidate(request));
});
