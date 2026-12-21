// Service worker of the panel: Web Push (show a notification, focus/open the
// panel on click) and, since the inventory count PWA, a small cache of the
// app's own files so the count screen opens with no network.
//
// Caching rules (see the bottom of this file):
// - same-origin GET only: the app shell (index.html, JS/CSS bundles, icons,
//   manifest). Never the API (another origin), never data.
// - network first, with a timeout; the cache is used only when the network
//   fails or is too slow.
// - one versioned cache; activate deletes every older one.
// Kill switch: set CACHING_ENABLED = false and deploy. The fetch handler then
// does nothing and activate deletes all app caches. The push code below is
// unchanged by the caching.

self.addEventListener("push", (event) => {
  let data = { title: "Decorit", body: "התקבלה התראה חדשה", url: "./", tag: "decorit-push" };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch {
    // non-JSON payload — fall back to the defaults above
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      data: { url: data.url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || "./", self.location.href).href;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(new URL("./", self.location.href).href) && "focus" in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});

// ---------------------------------------------------------------- app-file cache

const CACHING_ENABLED = true;
const CACHE_PREFIX = "decorit-app-";
const CACHE_VERSION = "2026-12-21-1"; // bump to drop every cached file at once
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;
const NETWORK_TIMEOUT_MS = 4000;
const MAX_ENTRIES = 80; // old hashed bundles are trimmed past this
const SHELL = ["./", "./index.html", "./manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      if (CACHING_ENABLED) {
        const cache = await caches.open(CACHE_NAME);
        // Best effort: a missing file must not block the push service worker from installing.
        await Promise.all(SHELL.map((u) => cache.add(new Request(u, { cache: "reload" })).catch(() => {})));
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k.startsWith(CACHE_PREFIX) && (!CACHING_ENABLED || k !== CACHE_NAME)).map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

function cacheable(request) {
  if (request.method !== "GET") return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false; // API, fonts, storage: never
  if (url.pathname.endsWith("/sw.js")) return false;
  if (url.search) return false;
  return true;
}

async function trim(cache) {
  const keys = await cache.keys();
  const extra = keys.length - MAX_ENTRIES;
  for (let i = 0; i < extra; i++) await cache.delete(keys[i]); // oldest first
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const isPage = request.mode === "navigate";
  const network = fetch(request).then(async (res) => {
    if (res.ok && res.type === "basic") {
      await cache.put(isPage ? "./index.html" : request, res.clone());
      await trim(cache);
    }
    return res;
  });
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS));
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
  } catch {
    // offline or the network failed: fall through to the cache
  }
  const cached = (await cache.match(isPage ? "./index.html" : request)) || (isPage ? await cache.match("./") : undefined);
  if (cached) return cached;
  return network; // nothing cached: wait for the network after all (and let it fail as usual)
}

self.addEventListener("fetch", (event) => {
  if (!CACHING_ENABLED || !cacheable(event.request)) return;
  event.respondWith(networkFirst(event.request));
});
