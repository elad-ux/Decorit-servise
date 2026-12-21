// Client-side tests for the inventory module: barcode matching, scanner input
// (slow typing, suffixes, no suffix, cut-off scans, Hebrew layout, two
// channels), the local line state (counting, correction, undo, offline
// resend), the catalog CSV reader and the Excel export.
//
//   node --experimental-strip-types scripts/inventory-client-test.mjs [out.xlsx]
//
// Invented items only. With a path, the test Excel is also written there so it
// can be opened (scripts/inventory-xlsx-check.py reads it back with openpyxl).
import { writeFileSync } from "node:fs";
import { buildCatalog, matchBarcode, isKnownCode } from "../src/lib/inventoryMatch.ts";
import { ScanAssembler, eanValid, charFromKey, IDLE_MS } from "../src/lib/inventoryScanner.ts";
import { emptyState, applyOp, zoneRows, undoOp, rowKey } from "../src/lib/inventoryLines.ts";
import { parseCatalogFile } from "../src/lib/inventoryCsv.ts";
import { exportSheets, itemTotals } from "../src/lib/inventoryExport.ts";
import { buildXlsx } from "../src/lib/xlsx.ts";

let failed = 0;
let passed = 0;
function ok(cond, msg) {
  if (cond) passed++;
  else {
    failed++;
    console.log("FAIL:", msg);
  }
}
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ------------------------------------------------------------------ catalog / matching
const cat = buildCatalog(
  [
    ["T-100", "כרית כחול", "2000000000015", "כחול", "45", "active", null, null],
    ["T-101", "כרית אדום", "2000000000015", "אדום", "45", "active", null, null],
    ["T-102", "וילון", "2000000000022", "לבן", null, "active", null, null],
    ["T-103", "פריט לבירור", "2000000000039", null, null, "review", null, null],
    ["T-104", "פריט לא פעיל", "2000000000046", null, null, "inactive", null, null],
    ["T-106", "פריט פעיל עם ברקוד של לא פעיל", "2000000000060", null, null, "active", null, null],
    ["T-107", "לא פעיל באותו ברקוד", "2000000000060", null, null, "inactive", null, null],
    ["T-777-A", "פריט עם אות", null, null, null, "active", null, null],
  ],
  [["9990000000001", "T-102"]],
);
eq(matchBarcode(cat, "2000000000022").kind, "one", "unique barcode");
eq(matchBarcode(cat, "2000000000022").via, "active", "unique barcode via");
const shared = matchBarcode(cat, "2000000000015");
eq(shared.kind, "many", "shared barcode asks");
eq(shared.items.length, 2, "shared barcode lists both");
// Second shot on the same shared barcode: still a choice, last pick first.
const again = matchBarcode(cat, "2000000000015", "T-101");
eq(again.kind, "many", "shared barcode asks again on repeat");
eq(again.items[0][0], "T-101", "last pick listed first");
eq(matchBarcode(cat, "2000000000039").via, "review", "review item");
eq(matchBarcode(cat, "2000000000046").via, "inactive", "inactive item");
const pref = matchBarcode(cat, "2000000000060");
ok(pref.kind === "one" && pref.item[0] === "T-106", "active beats inactive on the same barcode");
eq(matchBarcode(cat, "9990000000001").via, "link", "manual link wins");
eq(matchBarcode(cat, "T-777-A").via, "key", "item key as last resort");
eq(matchBarcode(cat, "1234567890128").kind, "none", "unknown barcode");
// Never derive the key from the barcode (3690+key).
eq(matchBarcode(cat, "3690000777").kind, "none", "no key derived from barcode");

// ------------------------------------------------------------------ scanner
function harness() {
  let t = 0;
  let timer = null;
  const scans = [];
  const rejects = [];
  const a = new ScanAssembler({
    onScan: (e) => scans.push(e),
    onReject: (e) => rejects.push(e),
    isKnown: (c) => isKnownCode(cat, c),
    now: () => t,
    setTimer: (fn, ms) => (timer = { fn, at: t + ms }),
    clearTimer: () => (timer = null),
  });
  const advance = (ms) => {
    const end = t + ms;
    while (timer && timer.at <= end) {
      t = timer.at;
      const f = timer.fn;
      timer = null;
      f();
    }
    t = end;
  };
  const type = (s, perChar, suffix) => {
    for (const ch of s) {
      a.key(ch, /\d/.test(ch) ? `Digit${ch}` : /[A-Z]/i.test(ch) ? `Key${ch.toUpperCase()}` : ch === "-" ? "Minus" : "");
      advance(perChar);
    }
    if (suffix) a.key(suffix, suffix);
  };
  return { a, scans, rejects, advance, type, get t() { return t; } };
}

for (const ms of [100, 200]) {
  const h = harness();
  h.type("2000000000022", ms, "Enter");
  eq(h.scans.map((s) => s.code), ["2000000000022"], `slow typing ${ms}ms/char with Enter`);
  eq(h.scans[0]?.end, "suffix", `suffix detected at ${ms}ms`);
  ok(h.scans[0].lastAt - h.scans[0].firstAt === ms * 12, `timing recorded at ${ms}ms`);
  h.advance(5000);
  eq(h.scans.length, 1, `no extra scan after idle at ${ms}ms`);
}
{
  const h = harness();
  h.type("T-777-A", 100, "Tab");
  eq(h.scans.map((s) => s.code), ["T-777-A"], "Tab ends a scan");
}
{
  // No suffix: accepted after the idle time only if a valid EAN-13 or an exact catalog match.
  const h = harness();
  h.type("2000000000022", 150, null);
  eq(h.scans.length, 0, "no suffix: waits");
  h.advance(IDLE_MS);
  eq(h.scans.map((s) => [s.code, s.end]), [["2000000000022", "idle"]], "no suffix + valid EAN accepted after idle");
  h.type("T-777-A", 50, null);
  h.advance(IDLE_MS);
  eq(h.scans.at(-1)?.code, "T-777-A", "no suffix + exact catalog match accepted");
  // Cut-off scan: 7 digits then silence = rejected, nothing recorded.
  h.type("2000000", 100, null);
  h.advance(IDLE_MS);
  eq(h.scans.length, 2, "cut-off scan not recorded");
  eq(h.rejects.length, 1, "cut-off scan rejected with error");
  // 13 digits with a wrong check digit and no suffix = rejected.
  h.type("2000000000023", 100, null);
  h.advance(IDLE_MS);
  eq(h.rejects.length, 2, "bad check digit without suffix rejected");
}
{
  // Hebrew keyboard layout: letters come as Hebrew, the physical key decides.
  eq(charFromKey("ש", "KeyA"), "A", "Hebrew ש on KeyA = A");
  eq(charFromKey("5", "Digit5"), "5", "digits unchanged");
  eq(charFromKey("ת", "Comma"), ",", "Hebrew ת on Comma");
  const h = harness();
  for (const [k, c] of [["א", "KeyT"], ["-", "Minus"], ["7", "Digit7"], ["7", "Digit7"], ["7", "Digit7"], ["-", "Minus"], ["ש", "KeyA"]]) {
    h.a.key(k, c);
    h.advance(80);
  }
  h.a.key("Enter", "Enter");
  eq(h.scans.map((s) => s.code), ["T-777-A"], "key with letter typed in Hebrew layout");
}
{
  // Two channels: the same scan arriving as keys and as injected text is recorded once;
  // two real scans of the same code on one channel are both recorded.
  const h = harness();
  h.type("2000000000022", 5, "Enter");
  h.a.text("2000000000022\n");
  eq(h.scans.length, 1, "one scan on two channels recorded once");
  h.advance(1000);
  h.a.text("2000000000022\n");
  eq(h.scans.length, 2, "next real scan (text channel, later) recorded");
  h.a.text("2000000000022\n");
  eq(h.scans.length, 3, "back-to-back scans on the same channel both recorded");
}
{
  // 50 back-to-back scans: none lost, none doubled.
  const h = harness();
  for (let i = 0; i < 50; i++) {
    h.type("2000000000022", 20, "Enter");
    h.advance(300);
  }
  eq(h.scans.length, 50, "50 consecutive scans");
}
ok(eanValid("2000000000015") && !eanValid("2000000000016"), "EAN check digit");

// ------------------------------------------------------------------ local line state
{
  let n = 0;
  const id = () => `id-${++n}`;
  const at = () => new Date(Date.UTC(2026, 11, 21, 8, 0, n)).toISOString();
  const s = emptyState();
  const C = "count-1";
  const scan = (zone, item, bc) => {
    const op = { op: "scan", uid: id(), count_id: C, zone, item_key: item, barcode: bc, at: at() };
    op.id = op.uid;
    applyOp(s, op);
    return op;
  };
  const row = (zone, item, bc) => zoneRows(s, zone).find((r) => r.key === rowKey(item, bc));

  scan("1", "T-102", "2000000000022");
  eq(row("1", "T-102", "2000000000022").quantity, 1, "one shot = 1");
  scan("1", "T-102", "2000000000022");
  const third = scan("1", "T-102", "2000000000022");
  eq(row("1", "T-102", "2000000000022").quantity, 3, "three shots = 3");
  eq(row("1", "T-102", "2000000000022").scans, 3, "three scans");
  // Correction to 10 (total in the zone), then one more shot = 11.
  const setId = id();
  applyOp(s, { op: "set", uid: setId, id: setId, count_id: C, zone: "1", item_key: "T-102", barcode: "2000000000022", quantity: 10, at: at() });
  eq(row("1", "T-102", "2000000000022").quantity, 10, "corrected to 10");
  ok(row("1", "T-102", "2000000000022").edited, "row marked edited");
  eq(row("1", "T-102", "2000000000022").scans, 3, "correction does not add a scan");
  const last = scan("1", "T-102", "2000000000022");
  eq(row("1", "T-102", "2000000000022").quantity, 11, "correction then a shot = 11");
  eq(row("1", "T-102", "2000000000022").scans, 4, "four scans");
  // Undo last scan = 10.
  const u = undoOp(s, { lineId: last.id, zone: "1", item_key: "T-102", barcode: "2000000000022" }, C, id, at());
  eq(u.op, "void", "undo voids the last shot");
  applyOp(s, u);
  eq(row("1", "T-102", "2000000000022").quantity, 10, "undo back to 10");
  // Undo of a shot that a correction already replaced: total minus 1.
  const u2 = undoOp(s, { lineId: third.id, zone: "1", item_key: "T-102", barcode: "2000000000022" }, C, id, at());
  eq([u2.op, u2.quantity], ["set", 9], "undo after correction = total - 1");
  // Same item in another zone: separate row; most recent row first.
  scan("2", "T-102", "2000000000022");
  scan("1", "T-100", "2000000000015");
  eq(zoneRows(s, "1")[0].item_key, "T-100", "latest row on top");
  eq(row("2", "T-102", "2000000000022").quantity, 1, "other zone counted separately");
  // Unknown barcode rows add up by barcode.
  scan("1", null, "1234567890128");
  scan("1", null, "1234567890128");
  eq(row("1", null, "1234567890128").quantity, 2, "unknown barcode adds up");
  // Quantity 0 and 1.5 kept.
  const z = id();
  applyOp(s, { op: "set", uid: z, id: z, count_id: C, zone: "1", item_key: "T-100", barcode: "2000000000015", quantity: 0, at: at() });
  eq(row("1", "T-100", "2000000000015").quantity, 0, "quantity 0 kept");
  const h = id();
  applyOp(s, { op: "set", uid: h, id: h, count_id: C, zone: "1", item_key: "T-100", barcode: "2000000000015", quantity: 1.5, at: at() });
  eq(row("1", "T-100", "2000000000015").quantity, 1.5, "quantity 1.5 kept");
  // Applying an op whose line already exists (resend after reconnect) changes nothing.
  const before = JSON.stringify(zoneRows(s, "1"));
  applyOp(s, { op: "set", uid: h, id: h, count_id: C, zone: "1", item_key: "T-100", barcode: "2000000000015", quantity: 99, at: at() });
  eq(JSON.stringify(zoneRows(s, "1")), before, "re-applying an existing line id is a no-op");
}
{
  // Server has scan X replaced by correction S (both pushed, answer lost, both still queued).
  // Rebuild = server snapshot (S valid, X voided) + queue [X, S]: X must not come back.
  const s = emptyState();
  s.lines.set("S", { id: "S", zone: "1", item_key: "T-102", barcode: "2000000000022", quantity: 5, kind: "set", at: "2" });
  s.dead.add("X");
  applyOp(s, { op: "scan", uid: "X", id: "X", count_id: "c", zone: "1", item_key: "T-102", barcode: "2000000000022", at: "1" });
  applyOp(s, { op: "set", uid: "S", id: "S", count_id: "c", zone: "1", item_key: "T-102", barcode: "2000000000022", quantity: 5, at: "2" });
  eq(zoneRows(s, "1")[0].quantity, 5, "lost answer + rebuild does not double count");
}

// ------------------------------------------------------------------ catalog CSV
{
  const csv =
    "\ufeff" +
    ['"T-100","כרית, כחול","","2000000000015","10","דגם","כחול","45",NULL,"1",NULL',
     '"T-777-A","שם עם ""מירכאות""",NULL,NULL,"9999",NULL,NULL,NULL,NULL,NULL,NULL',
     '"T-200","שורה קצרה"',
     'NULL,"בלי מפתח",NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL',
     '"T-201","שם\nבשתי שורות",NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL',
     ""].join("\r\n");
  const p = parseCatalogFile(csv);
  eq(p.rows.length, 3, "csv rows");
  eq(p.rows[0][1], "כרית, כחול", "comma inside quotes");
  eq(p.rows[0][8], null, "NULL = empty");
  eq(p.rows[0][2], null, "empty string = empty");
  eq(p.rows[1][0], "T-777-A", "key stays text");
  eq(p.rows[1][1], 'שם עם "מירכאות"', "escaped quotes");
  eq(p.errors.map((e) => e.columns), [2], "short row reported");
  eq(p.emptyKeys, 1, "row without key skipped");
  eq(p.rows[2][1], "שם\nבשתי שורות", "newline inside quotes");
}

// ------------------------------------------------------------------ Excel
const exportData = {
  count: { id: "c", count_date: "2026-12-21", warehouse: 1, status: "closed", note: null },
  rows: [
    { zone: "1", item_key: "00123", barcode: null, quantity: 3, scans: 3, edited: false, counters: ["סופר א"], last_at: null, item_name: "פריט מפתח עם אפסים", custom_name: null, color: null, size: null, status: "active", item_barcode: "2000000000015", note: null },
    { zone: "2", item_key: "00123", barcode: null, quantity: 10.5, scans: 1, edited: true, counters: ["סופר ב"], last_at: null, item_name: "פריט מפתח עם אפסים", custom_name: null, color: null, size: null, status: "active", item_barcode: "2000000000015", note: null },
    { zone: "1", item_key: "T-777-A", barcode: null, quantity: 1.234, scans: 1, edited: true, counters: ["סופר א"], last_at: null, item_name: "שם בחשבשבת", custom_name: "שם בדקורית", color: null, size: null, status: "inactive", item_barcode: null, note: null },
    { zone: "3", item_key: null, barcode: "1234567890128", quantity: 2, scans: 2, edited: false, counters: ["סופר א"], last_at: null, item_name: null, custom_name: null, color: null, size: null, status: null, item_barcode: null, note: "כרית אפור" },
  ],
};
const totals = itemTotals(exportData.rows);
eq(totals.map((t) => [t.item_key, t.quantity]), [["00123", 13.5], ["T-777-A", 1.234]], "totals per item, zones summed, unknown excluded");
eq(totals[1].item_name, "שם בחשבשבת", "export uses the Hashavshevet name");
const sheets = exportSheets(exportData);
eq(sheets.map((s) => s.name), ["ספירה", "פירוט אזורים", "לא מזוהים"], "sheet names and order");
const bytes = buildXlsx(sheets);
ok(bytes[0] === 0x50 && bytes[1] === 0x4b, "xlsx is a zip");
const out = process.argv[2];
if (out) writeFileSync(out, bytes);

console.log(`inventory client tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
