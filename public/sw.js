// Service Worker for Power Creature Game PWA
// Strategy:
// - Navigation (/, /index.html): Network-first (cache: "no-store", 4.5s timeout).
//   Online visits ALWAYS load the latest HTML and prune orphaned /assets/* entries.
//   Offline visits fall back to the cached /index.html snapshot.
// - Hashed immutable bundles (/assets/*): Cache-first for instant loads.
// - Icons & manifest: Cache-first with background revalidation.
// - API, WebSocket, non-GET, and cross-origin requests: Never intercepted.

const CACHE_NAME = "power-creature-v3";
const NAVIGATION_TIMEOUT_MS = 4500;
const STATIC_ICON_PATHS = new Set([
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
  "/manifest.webmanifest",
]);
const CORE_STATIC_ASSETS = [
  "/manifest.webmanifest",
  "/icon.svg",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
];

function extractAssetPaths(htmlText) {
  const paths = new Set();
  const regex = /(?:src|href)=["'](\/assets\/[^"']+)["']/g;
  let match;
  while ((match = regex.exec(htmlText)) !== null) {
    paths.add(match[1]);
  }
  return Array.from(paths);
}

function fetchWithTimeout(request, timeoutMs, init) {
  if (typeof AbortController === "undefined") {
    return fetch(request, init);
  }
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  const fetchInit = Object.assign({}, init || {}, { signal: controller.signal });
  return fetch(request, fetchInit).finally(() => clearTimeout(timerId));
}

async function pruneStaleAssets(cache, keepPaths) {
  try {
    const keys = await cache.keys();
    await Promise.all(
      keys.map((req) => {
        try {
          const reqUrl = new URL(req.url);
          if (reqUrl.pathname.startsWith("/assets/") && !keepPaths.has(reqUrl.pathname)) {
            return cache.delete(req);
          }
        } catch {}
        return Promise.resolve(false);
      })
    );
  } catch {}
}

// Install: precache shell, icons, and current hashed /assets/* bundles from /index.html
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      // Cache icons & manifest (tolerate individual failures so install never deadlocks)
      await Promise.allSettled(
        CORE_STATIC_ASSETS.map((assetPath) => cache.add(assetPath))
      );

      // Fetch fresh /index.html and precache its hashed Vite bundles for immediate offline play
      try {
        const indexRes = await fetchWithTimeout("/index.html", NAVIGATION_TIMEOUT_MS, {
          cache: "no-store",
        });
        if (indexRes && indexRes.ok && indexRes.type === "basic") {
          const htmlClone = indexRes.clone();
          const htmlText = await htmlClone.text();
          await cache.put("/index.html", indexRes.clone());
          await cache.put("/", indexRes);

          const assetPaths = extractAssetPaths(htmlText);
          if (assetPaths.length > 0) {
            await Promise.allSettled(
              assetPaths.map((assetPath) => cache.add(assetPath))
            );
            await pruneStaleAssets(cache, new Set(assetPaths));
          }
        }
      } catch {}

      await self.skipWaiting();
    })()
  );
});

// Activate: remove older cache versions and take control immediately
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Allow clients (e.g. DeployNotifier) to promote an updated service worker immediately
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// Fetch handler
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Never intercept cross-origin requests, API calls, or WebSocket upgrades
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws")) return;

  // 1. Navigation (/, /index.html): Network-first with no-store so stale HTML is never served online
  const isNavigation =
    request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname === "/index.html";

  if (isNavigation) {
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetchWithTimeout(request, NAVIGATION_TIMEOUT_MS, {
            cache: "no-store",
          });
          if (networkRes && networkRes.status === 200 && networkRes.type === "basic") {
            const cacheRes = networkRes.clone();
            const textRes = networkRes.clone();
            event.waitUntil(
              (async () => {
                try {
                  const cache = await caches.open(CACHE_NAME);
                  await cache.put("/index.html", cacheRes.clone());
                  await cache.put("/", cacheRes);
                  const htmlText = await textRes.text();
                  const keepSet = new Set(extractAssetPaths(htmlText));
                  if (keepSet.size > 0) {
                    await pruneStaleAssets(cache, keepSet);
                  }
                } catch {}
              })()
            );
          }
          return networkRes;
        } catch {
          const cached =
            (await caches.match("/index.html")) ||
            (await caches.match("/"));
          if (cached) return cached;
          return new Response("Offline", {
            status: 503,
            statusText: "Offline",
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
      })()
    );
    return;
  }

  // 2. Vite content-hashed assets (/assets/*): Cache-first for instant loads
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && response.status === 200 && response.type === "basic") {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        });
      })
    );
    return;
  }

  // 3. Icons & manifest: Cache-first with background revalidation (stale-while-revalidate)
  if (STATIC_ICON_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((response) => {
            if (response && response.status === 200 && response.type === "basic") {
              cache.put(request, response.clone());
            }
            return response;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        const netRes = await networkPromise;
        return netRes || Response.error();
      })
    );
    return;
  }

  // 4. All other same-origin GETs: Network-first with cache fallback
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.status === 200 && response.type === "basic") {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
