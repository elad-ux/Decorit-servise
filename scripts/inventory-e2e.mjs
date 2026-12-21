// End-to-end test of the inventory screens: the built app in Chromium, with
// every n8n call answered by the real inventory_gateway on a LOCAL scratch
// database (never production). Invented items only.
//
//   npm run build && npx vite preview --port 4173 --strictPort &
//   PGPASSWORD=… node scripts/inventory-e2e.mjs [base-url] [screenshot-dir]
//
// The scratch database needs scripts/inventory-test-stubs.sql and the
// migration applied (see scripts/inventory-gateway-test.sql). This script
// wipes the inventory tables of that database and seeds its own data.
import { createRequire } from "module";
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = process.argv[2] ?? "http://localhost:4173/";
const OUT = (process.argv[3] ?? fs.mkdtempSync(path.join(os.tmpdir(), "inv-e2e-"))) + "/";
const PG = { host: process.env.PGHOST ?? "localhost", user: process.env.PGUSER ?? "postgres", db: process.env.PGDATABASE ?? "inv_test" };
// This script deletes every row of the inventory tables: refuse anything but a local scratch database.
if (!["localhost", "127.0.0.1", "/var/run/postgresql"].includes(PG.host)) {
  console.error(`refusing to run against ${PG.host}: local scratch database only`);
  process.exit(2);
}
const sql = (q, vars = {}) => {
  const args = ["-h", PG.host, "-U", PG.user, "-d", PG.db, "-Atq", "-v", "ON_ERROR_STOP=1"];
  for (const [k, v] of Object.entries(vars)) args.push("-v", `${k}=${v}`);
  return execFileSync("psql", args, { input: q }).toString().trim();
};

// Invented EAN-13 codes in the in-store range (prefix 200).
const ean = (p12) => p12 + String((10 - ([...p12].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
const codes = [1, 2, 3, 4].map((i) => ean("200000000" + String(i).padStart(3, "0")));
const wipe = () =>
  sql(`
delete from inventory_count_lines; delete from inventory_unknown_notes; delete from inventory_count_zones; delete from inventory_counts;
delete from inventory_barcode_links; delete from inventory_import_rows; delete from inventory_imports; delete from inventory_items; delete from user_feature_grants;
delete from dashboard_sessions where phone like 'e2e-%'; delete from authorized_users where phone like 'e2e-%';
`);
wipe();
sql(`
insert into role_permissions (role, feature_key) values ('counter', 'inventory.count') on conflict do nothing;
insert into authorized_users (phone, name, role) values ('e2e-admin', 'מנהל בדיקה', 'admin'), ('e2e-c1', 'סופר בדיקה', 'counter');
insert into dashboard_sessions (phone, role, name, session_token, expires_at)
  select phone, role, name, 'tok-' || phone, now() + interval '2 hour' from authorized_users where phone like 'e2e-%';
insert into inventory_items (item_key, item_name, barcode, sort_group, model, color, size, item_status) values
  ('T-001', 'וילון בדיקה לבן', '${codes[0]}', '10', null, null, null, 'active'),
  ('T-002', 'וילון בדיקה אפור', '${codes[1]}', '10', null, null, null, 'active'),
  ('T-003', null, '${codes[2]}', '9999', 'דגם-ב', 'תכלת', '140', 'inactive'); -- empty name: inactive even with sort 9999 (brief)
select inventory_bump_version();
`);

let pass = 0, fail = 0;
const check = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok  ", name); } else { fail++; console.log("  FAIL", name, extra); }
};
const calls = [];

async function api(route) {
  const req = route.request();
  const url = req.url();
  const body = JSON.parse(req.postData() || "{}");
  calls.push(`${url.split("/").pop()}:${body.action}`);
  if (url.endsWith("/dashboard/inventory")) {
    const r = JSON.parse(
      sql("select inventory_gateway(:'tok', :'act', :'pl'::jsonb)", { tok: body.session_token, act: body.action, pl: JSON.stringify(body.payload ?? {}) }),
    );
    return route.fulfill({ status: r.http_status, contentType: "application/json", body: JSON.stringify(r.body) });
  }
  if (url.endsWith("/dashboard/manage-permissions") && body.action === "my_permissions") {
    const keys = sql(
      "select coalesce(json_agg(feature_key),'[]') from (select rp.feature_key from dashboard_sessions s join role_permissions rp on rp.role = s.role where s.session_token = :'tok') x",
      { tok: body.session_token },
    );
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ feature_keys: JSON.parse(keys) }) });
  }
  if (url.endsWith("/dashboard/push-subscriptions")) return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not in e2e stub" }) });
}

async function ctxFor(browser, phone, role, name, viewport = { width: 360, height: 740 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  await ctx.route("https://containertracker43.duckdns.org/**", api);
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await ctx.addInitScript(
    ([s]) => localStorage.setItem("decorit_panel_session", s),
    [JSON.stringify({ sessionToken: `tok-${phone}`, name, phone, role, expiresAtGuess: new Date(Date.now() + 3600e3).toISOString() })],
  );
  return ctx;
}

const scan = async (page, code, delay, suffix = "Enter") => {
  await page.keyboard.type(code, { delay });
  if (suffix) await page.keyboard.press(suffix);
};
const serverRows = (countId) =>
  sql(
    "select k || '=' || trim_scale(sum(quantity)) from (select coalesce(item_key, scanned_barcode) k, quantity from inventory_count_lines where count_id = :'c' and voided_at is null) x group by k order by k",
    { c: countId },
  ).split("\n").filter(Boolean).join(" ");

const browser = await chromium.launch();
const errors = [];
try {
  // Admin opens a count through the UI.
  const actx = await ctxFor(browser, "e2e-admin", "admin", "מנהל בדיקה", { width: 1200, height: 900 });
  const ap = await actx.newPage();
  ap.on("pageerror", (e) => errors.push("admin: " + e.message));
  await ap.goto(BASE + "#/inventory");
  await ap.getByRole("button", { name: "פתח ספירה" }).click();
  await ap.waitForURL(/#\/inventory\/review\//);
  const countId = ap.url().split("/").pop();
  check("admin creates a count", /^[0-9a-f-]{36}$/.test(countId), ap.url());

  // Counter: the gate sends them from the hub to the count screen.
  const cctx = await ctxFor(browser, "e2e-c1", "counter", "סופר בדיקה");
  const cp = await cctx.newPage();
  cp.on("pageerror", (e) => errors.push("counter: " + e.message));
  await cp.goto(BASE + "#/");
  await cp.waitForURL(new RegExp(`#/inventory/count/${countId}`), { timeout: 8000 });
  check("counter lands straight on the open count", true);
  await cp.goto(BASE + "#/containers");
  await cp.waitForURL(new RegExp(`#/inventory/count`), { timeout: 8000 });
  check("counter typing /containers is sent back to the count screen", true);
  await cp.waitForSelector(".inv-zone-btn");
  await cp.waitForFunction(() => !document.body.innerText.includes("טוען רשימת פריטים"), null, { timeout: 8000 }).catch(() => {});
  await cp.screenshot({ path: OUT + "count-empty.png" });

  // Scan with no zone: should not count.
  await scan(cp, codes[0], 5);
  await cp.waitForTimeout(400);
  check("scan before choosing a zone is not counted", sql("select count(*) from inventory_count_lines where count_id = :'c'", { c: countId }) === "0");

  // Zone 12 via the keypad.
  await cp.click(".inv-zone-btn");
  for (const k of ["1", "2"]) await cp.locator(".inv-keys button", { hasText: k }).first().click();
  await cp.getByRole("button", { name: "שמור" }).click();
  await cp.waitForSelector("text=אזור 12");

  // Fast scanner (5ms/char), slow 100ms and 200ms per char, and no suffix at all (idle accept).
  await scan(cp, codes[0], 5);
  await scan(cp, codes[0], 100);
  await scan(cp, codes[1], 200);
  await scan(cp, codes[1], 30, null); // EAN-13 without Enter: accepted after 1s idle
  await cp.waitForTimeout(1500);
  await cp.waitForFunction(() => document.body.innerText.includes("נשמר בשרת"), null, { timeout: 8000 });
  check("5/100/200 ms per char and idle accept, no double count", serverRows(countId) === "T-001=2 T-002=2", serverRows(countId));

  // Keypad open, then a scan: keypad closes and the scan counts once.
  await cp.locator(".inv-qty").first().click();
  await cp.waitForSelector(".inv-sheet");
  await scan(cp, codes[0], 20);
  await cp.waitForTimeout(600);
  check("scan while keypad open closes it", (await cp.locator(".inv-sheet").count()) === 0);
  await cp.waitForFunction(() => document.body.innerText.includes("נשמר בשרת"), null, { timeout: 8000 });
  check("scan while keypad open counted once", serverRows(countId) === "T-001=3 T-002=2", serverRows(countId));

  // Set total via keypad: T-002 → 10.
  await cp.locator(".inv-item", { hasText: "אפור" }).locator(".inv-qty").click();
  for (const k of ["1", "0"]) await cp.locator(".inv-keys button", { hasText: k }).first().click();
  await cp.getByRole("button", { name: "שמור" }).click();
  await cp.waitForTimeout(500);
  await cp.waitForFunction(() => document.body.innerText.includes("נשמר בשרת"), null, { timeout: 8000 });
  check("keypad sets the total", serverRows(countId) === "T-001=3 T-002=10", serverRows(countId));

  // Unknown barcode: red alarm until the next good scan.
  await scan(cp, codes[3], 10);
  await cp.waitForTimeout(400);
  check("unknown barcode turns the screen red", (await cp.locator(".inv-count.inv-alarm").count()) === 1);
  await cp.screenshot({ path: OUT + "count-alarm.png" });
  await cp.getByRole("button", { name: /הוסף הערה/ }).click();
  await cp.locator(".inv-tags button").first().click();
  await cp.getByRole("button", { name: "שמור הערה" }).click();
  await cp.waitForTimeout(800);
  check("note saved for the unknown barcode", sql("select count(*) from inventory_unknown_notes where count_id = :'c'", { c: countId }) === "1");
  await scan(cp, codes[0], 10);
  await cp.waitForTimeout(400);
  check("next good scan clears the alarm", (await cp.locator(".inv-count.inv-alarm").count()) === 0);

  // Undo the last scan.
  await cp.getByRole("button", { name: "בטל סריקה אחרונה" }).click();
  await cp.waitForTimeout(600);
  await cp.waitForFunction(() => document.body.innerText.includes("נשמר בשרת"), null, { timeout: 8000 });
  check("undo removes one", serverRows(countId).startsWith("2000000000046=1 T-001=3 T-002=10"), serverRows(countId));

  // Offline: scans queue, then sync once online.
  await cctx.setOffline(true);
  await cctx.unroute("https://containertracker43.duckdns.org/**");
  await cctx.route("https://containertracker43.duckdns.org/**", (r) => r.abort("internetdisconnected"));
  await scan(cp, codes[1], 10);
  await scan(cp, codes[1], 10);
  await cp.waitForTimeout(800);
  const pendingText = await cp.locator(".inv-status-line").innerText();
  check("offline scans wait in the queue", /2 ממתינים/.test(pendingText), pendingText);
  // Without the app-cache service worker the page can't reload with no network,
  // so reload with the network up but the API still unreachable.
  await cctx.setOffline(false);
  await cp.reload();
  await cp.waitForTimeout(2000);
  check("queue survives a reload while the server is unreachable", /2 ממתינים/.test(await cp.locator(".inv-status-line").innerText()), await cp.locator(".inv-status-line").innerText());
  await cctx.unroute("https://containertracker43.duckdns.org/**");
  await cctx.route("https://containertracker43.duckdns.org/**", api);
  await cctx.setOffline(false);
  await cp.waitForFunction(() => document.body.innerText.includes("נשמר בשרת"), null, { timeout: 15000 });
  check("queue syncs after reconnect, no duplicates", serverRows(countId).includes("T-002=12"), serverRows(countId));
  await cp.waitForFunction(() => [...document.querySelectorAll(".inv-item")].some((e) => e.textContent.includes("אפור") && e.querySelector(".inv-qty")?.textContent === "12"), null, { timeout: 8000 }).then(() => true, () => false).then((v) => check("screen shows server totals after reconnect (12)", v));
  check("partial-view warning gone", !(await cp.locator("text=הכמויות מהשרת עוד לא נטענו").count()));
  check("counter sees no back-to-menu link", (await cp.locator("text=חזרה לתפריט").count()) === 0);
  const msgGone = await cp.waitForFunction(() => !document.body.innerText.includes("אין חיבור לשרת. עובדים"), null, { timeout: 40000 }).then(() => true, () => false);
  check("catalog offline notice clears after retry", msgGone);
  await cp.screenshot({ path: OUT + "count-rows.png" });

  // Finish zone (double tap).
  await cp.getByRole("button", { name: "סיים אזור 12" }).click();
  await cp.getByRole("button", { name: "לחץ שוב לאישור" }).click();
  await cp.waitForTimeout(800);
  check("zone marked done", sql("select status from inventory_count_zones where count_id = :'c' and zone = '12'", { c: countId }) === "done");

  // Admin: review + export.
  await ap.goto(BASE + "#/inventory/review/" + countId);
  await ap.reload();
  await ap.waitForSelector("text=סופר בדיקה");
  await ap.screenshot({ path: OUT + "review.png", fullPage: true });
  await ap.goto(BASE + "#/inventory");
  await ap.waitForSelector("text=אקסל");
  let dialogText = "";
  ap.once("dialog", (d) => { dialogText = d.message(); void d.accept(); });
  const [dl] = await Promise.all([ap.waitForEvent("download"), ap.getByRole("button", { name: /אקסל/ }).first().click()]);
  const xlsxPath = OUT + "export.xlsx";
  await dl.saveAs(xlsxPath);
  check("unknown barcodes warned before export", /ברקודים לא מזוהים/.test(dialogText), dialogText);
  check("excel downloaded", fs.statSync(xlsxPath).size > 1000);
  check("export sets exported_at", sql("select exported_at is not null from inventory_counts where id = :'c'", { c: countId }) === "t");

  // Items screen: name a review item from the model/color/size suggestion.
  await ap.goto(BASE + "#/inventory/items");
  await ap.locator("tr", { hasText: "T-003" }).getByRole("button", { name: "ערוך" }).click();
  await ap.getByRole("button", { name: /הצעה: דגם-ב תכלת 140/ }).click();
  await ap.getByRole("button", { name: "שמור" }).click();
  await ap.waitForTimeout(800);
  check("item named from the suggestion, kept in Decorit", sql("select custom_name from inventory_items where item_key = 'T-003'") === "דגם-ב תכלת 140");
  await ap.screenshot({ path: OUT + "items.png", fullPage: true });

  // Import screen: an invented 3-row file; T-001 is missing from it and becomes inactive on commit.
  const csv = [
    '"T-002","וילון בדיקה אפור",NULL,"${codes[1]}","10",NULL,NULL,NULL,"0","1","0"',
    '"T-003",NULL,NULL,"${codes[2]}","9999","דגם-ב","תכלת","140","0","1","0"',
    '"T-004","פריט חדש",NULL,"2000000000053","10",NULL,NULL,NULL,"0","1","0"',
  ].join("\r\n");
  await ap.goto(BASE + "#/inventory/import");
  await ap.setInputFiles("#imp-file", { name: "items.csv", mimeType: "text/csv", buffer: Buffer.from("\ufeff" + csv, "utf8") });
  await ap.getByRole("button", { name: "העלה וחשב סיכום" }).click();
  await ap.waitForSelector("text=סיכום לפני אישור");
  const summaryText = await ap.locator(".card", { hasText: "סיכום לפני אישור" }).innerText();
  check("import summary shows new and missing items", /1 חדשים/.test(summaryText) && /ויסומנו לא פעילים: 1/.test(summaryText), summaryText);
  await ap.screenshot({ path: OUT + "import.png", fullPage: true });
  check("nothing changes before confirming", sql("select item_status from inventory_items where item_key = 'T-001'") === "active");
  await ap.getByRole("button", { name: "אשר ועדכן את הקטלוג" }).click();
  await ap.waitForSelector("text=הקטלוג עודכן");
  check(
    "commit: missing item inactive, new item added, custom name kept",
    sql("select string_agg(item_key || ':' || item_status || ':' || coalesce(custom_name, '-'), ' ' order by item_key) from inventory_items") ===
      "T-001:inactive:- T-002:active:- T-003:inactive:דגם-ב תכלת 140 T-004:active:-",
    sql("select string_agg(item_key || ':' || item_status || ':' || coalesce(custom_name, '-'), ' ' order by item_key) from inventory_items"),
  );

  // Counter may not export or create (403 from the server).
  const r403 = JSON.parse(sql("select inventory_gateway('tok-e2e-c1','export_data', json_build_object('count_id', :'c')::jsonb)", { c: countId }));
  check("counter export is 403 on the server", r403.http_status === 403);
} finally {
  await browser.close();
  wipe(); // leave the scratch database as we found it (the gateway SQL tests expect empty inventory tables)
}
check("no page errors", errors.length === 0, errors.join(" | "));
console.log(`screenshots: ${OUT}`);
console.log(`inventory e2e: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
