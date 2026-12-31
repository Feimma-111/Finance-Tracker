/* Lets the app open, and show what you last saw, while the Mac is asleep.

   The page and your data are served by the Mac. When it answers, everything
   comes from it as usual (so an update shows up right away), and a copy is
   kept on this device. When it doesn't, the copy is shown instead, marked
   with an X-Offline-Copy header so the app can say so and hold off on
   changes. Nothing is ever written while the Mac is away.

   The copy is forgotten when you lock the app or get signed out, so it can't
   be seen without the passcode. Saved chats can be read; the AI's own endpoints,
   downloads and sign-in are never kept. */

const SHELL = "finance-shell-v1"; // the page, its scripts and styles, icons
const DATA = "finance-api-v1"; // what the API last returned (api.ts clears it too)

// What an installed app needs besides the page: its name, colors and icons.
const LOOKS = [
  "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/icon-maskable-192.png", "/icon-maskable-512.png",
  "/apple-touch-icon.png", "/favicon-32.png",
];

const PAGE_WAIT_MS = 3000; // the page: then the copy
const DATA_WAIT_MS = 4000; // data: then check whether the Mac is there at all (live prices can be slow)
const PING_WAIT_MS = 2500;
const AWAY_FOR_MS = 20000; // once the Mac hasn't answered, go straight to the copy for a while

const NEVER_KEPT = [/^\/api\/ai\//, /^\/api\/auth\/(?!status$)/, /^\/api\/backups\/download$/, /^\/api\/transactions\.csv$/];

let awayUntil = 0;

self.addEventListener("install", (event) => {
  event.waitUntil(Promise.allSettled([keepShell(), keepLooks()]).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name !== SHELL && name !== DATA) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

// "Try again" in the app: ask the Mac first again.
self.addEventListener("message", (event) => {
  if (event.data === "retry") awayUntil = 0;
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method !== "GET") {
    if (url.pathname === "/api/auth/logout") event.waitUntil(caches.delete(DATA)); // locked: forget the copy
    return;
  }
  if (request.mode === "navigate" && (url.pathname === "/" || url.pathname === "/index.html")) {
    event.respondWith(page(event));
  } else if (url.pathname.startsWith("/assets/")) {
    event.respondWith(asset(request));
  } else if (url.pathname.startsWith("/api/")) {
    if (!NEVER_KEPT.some((pattern) => pattern.test(url.pathname))) event.respondWith(data(event));
    else if (Date.now() < awayUntil) event.respondWith(away()); // e.g. the AI's status: say so now, don't hang
  } else if (url.pathname !== "/sw.js" && !url.pathname.startsWith("/docs") && url.pathname !== "/openapi.json") {
    event.respondWith(other(request));
  }
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Fetch, but count "nobody's there" from a proxy as no answer. While the app restarts, `tailscale serve`
    is still up and answers 502 for it; the kept copy is more use than that. (The app itself never answers
    a GET with 502 or 504.) */
async function ask(request, options) {
  const response = await fetch(request, options);
  if (response.status === 502 || response.status === 504) throw new Error("the app isn't answering");
  return response;
}

/** The fetch, or a rejection after ``ms`` (the fetch itself carries on). */
function within(promise, ms) {
  return Promise.race([promise, wait(ms).then(() => Promise.reject(new Error("timed out")))]);
}

const assetPaths = (html) => [...new Set(html.match(/\/assets\/[^"'()\s]+/g) || [])];

/** Keep the page and every file it loads; let go of files from older versions. */
async function keepShell(response) {
  const cache = await caches.open(SHELL);
  const page = response || await fetch("/", { cache: "no-store" });
  if (!page.ok) return;
  const html = await page.clone().text();
  await cache.put("/", page);
  const used = assetPaths(html);
  await Promise.all(used.map(async (path) => {
    if (await cache.match(path)) return;
    const file = await fetch(path);
    if (file.ok) await cache.put(path, file);
  }));
  for (const kept of await cache.keys()) {
    const path = new URL(kept.url).pathname;
    if (path.startsWith("/assets/") && !used.includes(path)) await cache.delete(kept);
  }
}

/** Keep the icons and manifest. After this, other() refreshes each one whenever it's fetched. */
async function keepLooks() {
  const cache = await caches.open(SHELL);
  await Promise.allSettled(LOOKS.map(async (path) => {
    const file = await fetch(path, { cache: "no-cache" });
    if (file.ok) await cache.put(path, file);
  }));
}

async function page(event) {
  try {
    const response = await within(ask(event.request), PAGE_WAIT_MS);
    awayUntil = 0;
    if (response.ok) event.waitUntil(keepShell(response.clone()).catch(() => {}));
    return response;
  } catch {
    awayUntil = Date.now() + AWAY_FOR_MS;
    const saved = await caches.match("/", { cacheName: SHELL });
    return saved || fetch(event.request);
  }
}

/** Files under /assets/ have their contents' hash in their name, so a kept one never goes stale. */
async function asset(request) {
  const cache = await caches.open(SHELL);
  const saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function other(request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await within(ask(request), PAGE_WAIT_MS);
    // The page itself (fetched by the app's "new version?" check) is only kept together with
    // its files, by keepShell: kept alone, a newer page could point at files that aren't kept.
    if (response.ok && new URL(request.url).pathname !== "/") await cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) || Response.error();
  }
}

/** Fetch from the Mac, and keep a copy (stamped with when) if it worked. */
async function fetchAndKeep(request) {
  const response = await ask(request);
  if (response.status === 401) {
    await caches.delete(DATA); // signed out: nobody should see the copy without the passcode
  } else if (response.ok) {
    awayUntil = 0;
    const headers = new Headers(response.headers);
    headers.set("X-Saved-At", new Date().toISOString());
    const body = await response.clone().blob();
    const cache = await caches.open(DATA);
    await cache.put(request, new Response(body, { status: response.status, statusText: response.statusText, headers }));
  }
  return response;
}

/** For what's never kept, while the Mac is away: an answer now, instead of a request that hangs. */
function away() {
  return new Response(JSON.stringify({ detail: "Your Mac is asleep or offline." }), {
    status: 503, headers: { "Content-Type": "application/json", "X-Mac-Away": "1" },
  });
}

function marked(saved) {
  const headers = new Headers(saved.headers);
  headers.set("X-Offline-Copy", "1");
  return new Response(saved.body, { status: saved.status, statusText: saved.statusText, headers });
}

async function macAnswers() {
  try {
    await within(ask("/api/auth/status", { cache: "no-store" }), PING_WAIT_MS);
    return true;
  } catch {
    return false;
  }
}

async function data(event) {
  const request = event.request;
  const saved = await caches.match(request, { cacheName: DATA });
  if (!saved) return fetchAndKeep(request); // nothing to fall back to: wait for the Mac
  if (Date.now() < awayUntil) {
    event.waitUntil(fetchAndKeep(request).catch(() => {})); // in case it's back (next time, it's fresh)
    return marked(saved);
  }
  const network = fetchAndKeep(request);
  const first = await Promise.race([
    network.then((response) => ({ response }), () => ({ failed: true })),
    wait(DATA_WAIT_MS).then(() => null),
  ]);
  if (first && first.response) return first.response;
  if (!first && await macAnswers()) return network; // just slow: keep waiting for the real answer
  awayUntil = Date.now() + AWAY_FOR_MS;
  return marked(saved);
}
