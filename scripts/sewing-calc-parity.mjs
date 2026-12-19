// Compares the client-side fabric calculation (src/lib/sewingCalc.ts) with the
// server function sewing_calc_item on random cases.
//
//   PSQL="psql postgres://…" node --experimental-strip-types scripts/sewing-calc-parity.mjs
//
// Needs a database where the sewing migrations were applied (a local scratch
// database is enough). Cases without params use the calc_* settings, so run it
// where those are still the defaults.
import { execFileSync } from "node:child_process";
import { calcItem } from "../src/lib/sewingCalc.ts";

const psql = (process.env.PSQL || "psql").split(" ");
const TYPES = ["banana", "regular", "flat", "ring", "gather_tape", "roman", "roman_soft", "roman_double", "faux_roman", "austrian", "london"];
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const dim = (lo, hi) => Math.round((lo + rnd() * (hi - lo)) * 100) / 100;

const cases = [];
for (let i = 0; i < 400; i++) {
  const panels = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ({ width: dim(0.3, 6), height: dim(0.5, 3.2), qty: 1 + Math.floor(rnd() * 3) }));
  cases.push({
    sewing_type: pick(TYPES),
    fullness: pick([1, 1.5, 2, 2.5, 3, 4]),
    roll_width_m: pick([null, 1.4, 1.5, 2.8, 2.9, 3.0, 3.2]),
    split: pick(["whole", "split"]),
    is_repair: rnd() < 0.05,
    panels,
    // Half the cases use other allowances, as an admin could set them; the rest use the defaults.
    ...(rnd() < 0.5 ? {} : { params: {
      curtain_height_add: pick([0.2, 0.3, 0.35, 0.4]),
      roman_height_add: pick([0.2, 0.25, 0.3]),
      roman_width_add: pick([0.2, 0.3, 0.35]),
      faux_roman_width_add: pick([0.1, 0.18, 0.25]),
      ring_spacing: pick([0.12, 0.15, 0.2]),
    } }),
  });
}
// Fixed cases from real orders.
cases.push({ sewing_type: "roman", fullness: 1, roll_width_m: 2.9, split: "whole", is_repair: false,
  panels: [{ width: 0.7, height: 1.9, qty: 2 }, { width: 2.13, height: 2.3, qty: 1 }] }); // 7019 → 4.50

const sql = `select coalesce(json_agg(sewing_calc_item(c) order by n), '[]') from jsonb_array_elements($$${JSON.stringify(cases)}$$::jsonb) with ordinality as t(c, n)`;
const out = execFileSync(psql[0], [...psql.slice(1), "-At", "-c", sql], { encoding: "utf8" });
const server = JSON.parse(out);

let bad = 0;
cases.forEach((c, i) => {
  const a = calcItem(c);
  const b = server[i];
  for (const k of ["fabric_qty", "sewing_qty", "sewing_unit", "rings", "note"]) {
    const x = a[k] ?? null;
    const y = b[k] ?? null;
    const same = typeof x === "number" || typeof y === "number" ? Math.abs(Number(x) - Number(y)) < 1e-9 && (x === null) === (y === null) : x === y;
    if (!same) {
      bad++;
      if (bad <= 10) console.log("MISMATCH", k, JSON.stringify(c), "client", x, "server", y);
    }
  }
});
const last = server[server.length - 1];
console.log(`cases: ${cases.length}, mismatches: ${bad}, order 7019 → ${last.fabric_qty}`);
process.exit(bad ? 1 : 0);
