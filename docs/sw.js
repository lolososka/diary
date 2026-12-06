const prefix = "diary-shell-";
const cacheName = prefix + "1.1.29-web";
const shell = [
  "./index.html",
  "./app.js",
  "./sync.js",
  "./grades.js",
  "./grade-report.js",
  "./schedule.js",
  "./college-groups.js",
  "./style.css",
  "./manifest.webmanifest",
  "./assets/icons.svg",
  "./assets/diary.svg",
  "./assets/diary-192.png",
  "./assets/diary-512.png",
  "./assets/manrope-cyrillic.woff2",
  "./assets/manrope-latin.woff2",
];
const scope = new URL(self.registration.scope);
const allowed = new Set(shell.map((path) => new URL(path, scope).href));
const index = new URL("./index.html", scope).href;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) =>
        cache.addAll(
          shell.map(
            (path) => new Request(new URL(path, scope), { cache: "reload" }),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then(async (keys) => {
      await Promise.all(
        keys
          .filter((name) => name.startsWith(prefix) && name !== cacheName)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    }),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.cache === "no-store") return;
  const url = new URL(request.url);
  const isStart =
    request.mode === "navigate" &&
    url.origin === scope.origin &&
    (url.pathname === scope.pathname ||
      url.pathname === new URL(index).pathname);
  if (!isStart && !allowed.has(url.href)) return;
  event.respondWith(
    caches.open(cacheName).then(async (cache) => {
      const cached = await cache.match(isStart ? index : request);
      return cached || fetch(request);
    }),
  );
});
