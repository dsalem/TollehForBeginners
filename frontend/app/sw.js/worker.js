// The static /sw.js route prepends the build ID and complete list of assets.
const prefix = "tolleh-shell-";
const cacheName = prefix + shell.build;
const files = new Set(["/", "/manifest.webmanifest", "/icon.png", "/apple-icon.png", ...shell.assets]);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll(Array.from(files, (path) => new Request(path, { cache: "reload" })));
      // A deployment between fetching the worker and fetching the HTML can
      // otherwise leave the cached document pointing at a different build.
      const page = await cache.match("/");
      if (!(await page.text()).includes(shell.build)) throw new Error("Tolleh build changed");
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

// Let the old worker keep its chunks until all tabs using that build close.
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((name) => name.startsWith(prefix) && name !== cacheName);
    await Promise.all(old.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data !== "tolleh-offline-status") return;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const ready = (await cache.keys()).length === files.size;
    event.source?.postMessage({ type: "tolleh-offline-status", ready });
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const { origin, pathname } = new URL(request.url);
  if (origin !== self.location.origin || !files.has(pathname)) return;
  // Never return a document for Next's component requests or any API calls.
  if (pathname === "/" && request.mode !== "navigate") return;
  event.respondWith(
    caches.match(pathname, { cacheName })
      .catch(() => undefined)
      .then((cached) => cached ?? fetch(request)),
  );
});
