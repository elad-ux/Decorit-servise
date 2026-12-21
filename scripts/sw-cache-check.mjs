// Checks public/sw.js in Chromium against the built app (npm run build first).
// It serves its own copy of dist/ on a local port, so it can change sw.js
// between steps.
//   node scripts/sw-cache-check.mjs
// Checks: the app opens offline after one online visit; only same-origin app
// files are cached (never the API); a new CACHE_VERSION removes the old cache;
// CACHING_ENABLED = false removes every app cache; a push still reaches the
// push handler (the notification itself is not displayed in headless).
import { createRequire } from "module";
import http from "http";
import fs from "fs";
import path from "path";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const DIST = path.resolve("dist");
// Headless Chromium refuses notifications, so the test serves sw.js with
// showNotification replaced by a recorder that tells the page what would be
// shown. The real display must be checked on a device.
const RECORDER = `self.registration.showNotification = (title, opts) =>
  self.clients.matchAll({ includeUncontrolled: true, type: "window" })
    .then((cs) => cs.forEach((c) => c.postMessage({ shown: title, body: opts && opts.body })));\n`;
let swSource = RECORDER + fs.readFileSync(path.join(DIST, "sw.js"), "utf8");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json", ".map": "application/json" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.join(DIST, p === "/" ? "index.html" : p);
  if (p === "/sw.js") {
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-cache" });
    return res.end(swSource);
  }
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

let pass = 0, fail = 0;
const check = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok  ", name); } else { fail++; console.log("  FAIL", name, extra); }
};

const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.grantPermissions(["notifications"], { origin: BASE.slice(0, -1) });
// A logged-in counter with no open count; the API is stubbed (nothing here talks to a server).
const STUB = {
  my_permissions: { feature_keys: ["inventory.count"] },
  me: { ok: true, data: { can_count: true, can_manage: false, is_admin: false } },
  counts_list: { ok: true, data: [] },
  items_version: { ok: true, data: { version: "v0", items: 0, links: [] } },
};
await ctx.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
await ctx.route(/containertracker43/, (r) => {
  const action = JSON.parse(r.request().postData() || "{}").action;
  r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STUB[action] ?? { ok: true, data: null }) });
});
await ctx.addInitScript(() => {
  try {
    localStorage.setItem(
    "decorit_panel_session",
      JSON.stringify({ sessionToken: "tok-test", name: "בדיקה", phone: "test", role: "counter", expiresAtGuess: new Date(Date.now() + 3600e3).toISOString() }),
    );
  } catch {
    // the browser's own offline error page has no storage
  }
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

const cacheState = () =>
  page.evaluate(async () => {
    const out = {};
    for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).map((r) => r.url);
    return out;
  });
const swReady = () => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller));

try {
  // Opening the panel elsewhere does not register the worker (here: the login page, logged out).
  const p0 = await ctx.newPage();
  await p0.addInitScript(() => localStorage.clear());
  await p0.goto(BASE + "#/login");
  await p0.waitForTimeout(800);
  check("no worker registered outside the inventory screens", (await p0.evaluate(() => navigator.serviceWorker.getRegistration("./"))) === undefined);
  await p0.close();

  // Arriving at the count screen by an in-app redirect (no hashchange) registers it.
  await page.goto(BASE + "#/");
  await page.waitForURL(/#\/inventory\/count/, { timeout: 8000 });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // now controlled: the bundles go through the worker
  await page.waitForTimeout(800);
  check("worker controls the page", await swReady());
  const state = await cacheState();
  const names = Object.keys(state);
  check("one versioned app cache", names.length === 1 && names[0].startsWith("decorit-app-"), JSON.stringify(names));
  const urls = Object.values(state).flat();
  check("only same-origin files cached", urls.length > 0 && urls.every((u) => u.startsWith(BASE)), JSON.stringify(urls));
  check("no API call cached", !urls.some((u) => u.includes("webhook")));
  check("bundle cached", urls.some((u) => /\/assets\/index-.*\.js$/.test(u)));

  // Offline: the app still opens.
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForTimeout(800);
  const rootFilled = await page.evaluate(() => (document.getElementById("root")?.childElementCount ?? 0) > 0);
  check("app opens offline after one online visit", rootFilled);
  await ctx.setOffline(false);

  // Push still works (delivered through CDP like a real push message).
  const cdp = await ctx.newCDPSession(page);
  const regIdP = new Promise((resolve, reject) => {
    cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => {
      const r = e.registrations.find((x) => x.scopeURL === BASE && !x.isDeleted);
      if (r) resolve(r.registrationId);
    });
    setTimeout(() => reject(new Error("no service worker registration reported over CDP")), 5000);
  });
  await cdp.send("ServiceWorker.enable");
  const regId = await regIdP;
  const shownP = page.evaluate(
    () => new Promise((res) => { navigator.serviceWorker.addEventListener("message", (e) => res(e.data)); setTimeout(() => res(null), 4000); }),
  );
  await cdp.send("ServiceWorker.deliverPushMessage", {
    origin: BASE.slice(0, -1),
    registrationId: regId,
    data: JSON.stringify({ title: "בדיקה", body: "התראת בדיקה", tag: "t1" }),
  });
  const shown = await shownP;
  check("push reaches the push handler, which calls showNotification", shown?.shown === "בדיקה" && shown?.body === "התראת בדיקה", JSON.stringify(shown));

  // New version: the old cache is deleted.
  const oldName = names[0];
  swSource = swSource.replace(/const CACHE_VERSION = "[^"]+"/, 'const CACHE_VERSION = "test-next"');
  await page.evaluate(() => navigator.serviceWorker.getRegistration("./").then((r) => r.update()));
  await page.waitForTimeout(1500);
  await page.reload();
  await page.waitForTimeout(800);
  const after = Object.keys(await cacheState());
  check("new version deletes the old cache", !after.includes(oldName) && after.includes("decorit-app-test-next"), JSON.stringify(after));

  // Kill switch: every app cache removed, nothing served from cache.
  swSource = swSource.replace("const CACHING_ENABLED = true;", "const CACHING_ENABLED = false;").replace('"test-next"', '"test-off"');
  await page.evaluate(() => navigator.serviceWorker.getRegistration("./").then((r) => r.update()));
  await page.waitForTimeout(1500);
  await page.reload();
  await page.waitForTimeout(800);
  const off = Object.keys(await cacheState()).filter((k) => k.startsWith("decorit-app-"));
  check("kill switch deletes every app cache", off.length === 0, JSON.stringify(off));
  await ctx.setOffline(true);
  const offlineOpen = await page.reload().then(() => true, () => false);
  check("kill switch: offline open no longer served from cache", !offlineOpen);
  await ctx.setOffline(false);
} finally {
  await browser.close();
  server.close();
}
check("no page errors", errors.length === 0, errors.join(" | "));
console.log(`sw cache check: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
