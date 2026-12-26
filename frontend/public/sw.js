// Offline cache for the static app. Hashed bundles never change, so they are served from the cache first.
// MediaPipe wasm, models, theme images and fonts keep their names between releases: the cached copy answers at
// once and a fresh copy replaces it in the background. Pages and content JSON go to the network first.
const CACHE = "hemateacher-v2";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key === "hemateacher-v1").map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// SPA fallback HTML can arrive with HTTP 200 during a rollout. It is never
// an immutable asset, even if the request URL ends with a content hash.
function validAsset(response) {
  return response?.ok && !/text\/html/i.test(response.headers.get("content-type") || "");
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (validAsset(hit)) return hit;
  if (hit) await cache.delete(request);
  let response = await fetch(request);
  if (!validAsset(response)) {
    const url = new URL(request.url);
    url.searchParams.set("asset-retry", "1");
    response = await fetch(url, {cache:"reload"});
  }
  if (validAsset(response)) await cache.put(request, response.clone()).catch(()=>{});
  return response;
}

async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  const refresh = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  });
  if (hit) {
    event.waitUntil(refresh.catch(() => undefined));
    return hit;
  }
  return refresh;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && !new URL(request.url).pathname.includes("/assets/")) cache.put(request, response.clone());
    return response;
  } catch (error) {
    const hit = await cache.match(request);
    if (hit) return hit;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scope)) return;
  const local = url.pathname.slice(scope.length);
  if (request.mode === "navigate") event.respondWith(networkFirst(request));
  else if (local.startsWith("assets/")) event.respondWith(cacheFirst(request));
  else if (/^(wasm|models|theme|fonts)\//.test(local)) event.respondWith(staleWhileRevalidate(request, event));
  else event.respondWith(networkFirst(request));
});
