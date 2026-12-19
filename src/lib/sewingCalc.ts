/**
 * Fabric / sewing quantity for one sewing line — the live preview in the
 * line editor. The stored values are computed by the server function
 * `sewing_calc_item` (supabase/migrations/…_sewing_module_stage1.sql); this
 * file mirrors it line for line. Change both together:
 * `node scripts/sewing-calc-parity.mjs` compares them on a set of cases.
 *
 * Rules (from the planning doc, section "חישוב כמות בד"):
 *  - פלדים / שטוח / רינג / סרט כיווץ: tall fabric (roll >= height + 0.30) → width × fullness;
 *    narrow fabric → ceil(width × fullness / roll) widths × (height + 0.30).
 *  - אוסטרי / לונדוני: width × fullness.
 *  - רומי / רומי רך / רומי כפול: roll >= height + 0.25 → width + 0.30 per unit;
 *    narrow → ceil((width + 0.30) / roll) widths × (height + 0.25). No fullness.
 *  - דמוי רומי: width + 0.18 per unit (pending the user's check).
 *  - Line total rounded: fraction <= 0.10 down, <= 0.50 to .50, above .50 up.
 *  - Sewing quantity: m² for the roman family and faux roman, wall metres otherwise.
 *  - Rings: one per 15 cm of curtain width, even count per part (חצוי = two parts).
 */

export type SewingType =
  | "banana"
  | "regular"
  | "flat"
  | "ring"
  | "gather_tape"
  | "roman"
  | "roman_soft"
  | "roman_double"
  | "faux_roman"
  | "austrian"
  | "london";

export interface Panel {
  width: number;
  height: number;
  qty: number;
}

export interface CalcInput {
  sewing_type: SewingType;
  fullness: number;
  roll_width_m: number | null;
  split: "whole" | "split";
  is_repair: boolean;
  panels: Panel[];
}

export interface CalcResult {
  fabric_qty: number | null;
  fabric_raw: number | null;
  sewing_qty: number | null;
  sewing_unit: "wall_m" | "sqm";
  rings: number | null;
  note: string | null;
}

const SQM_TYPES: SewingType[] = ["roman", "roman_soft", "roman_double", "faux_roman"];
const ROMAN_TYPES: SewingType[] = ["roman", "roman_soft", "roman_double"];
export const FACTORY_ONLY_TYPES: SewingType[] = ["ring", "roman", "roman_soft", "roman_double", "faux_roman"];

/** Avoids 3.10 reading as 3.1000000000000014 before a threshold check. */
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function roundFabric(p: number): number {
  const i = Math.floor(p);
  const frac = r4(p - i);
  if (frac <= 0.1) return i;
  if (frac <= 0.5) return i + 0.5;
  return i + 1;
}

export function calcItem(input: CalcInput): CalcResult {
  const t = input.sewing_type;
  const f = input.fullness || 1;
  const wRoll = input.roll_width_m && input.roll_width_m > 0 ? input.roll_width_m : null;
  const parts = input.split === "split" ? 2 : 1;
  const isSqm = SQM_TYPES.includes(t);
  const unit = isSqm ? "sqm" : "wall_m";

  if (!input.panels || input.panels.length === 0) {
    return { fabric_qty: null, fabric_raw: null, sewing_qty: null, sewing_unit: unit, rings: null, note: "אין מידות" };
  }

  let fabric = 0;
  let sew = 0;
  let rings = 0;
  let needWidth = false;

  for (const p of input.panels) {
    const w = Number(p.width);
    const h = Number(p.height);
    const q = p.qty ? Math.trunc(Number(p.qty)) : 1;
    if (!(w > 0) || !(h > 0) || !(q >= 1)) {
      return { fabric_qty: null, fabric_raw: null, sewing_qty: null, sewing_unit: unit, rings: null, note: "מידה חסרה או לא תקינה" };
    }

    sew += isSqm ? w * h * q : w * q;

    if (t === "ring") {
      let partRings = Math.ceil(r4(w / parts / 0.15));
      if (partRings % 2 === 1) partRings += 1;
      rings += partRings * parts * q;
    }

    if (input.is_repair) continue;

    if (t === "austrian" || t === "london") {
      fabric += w * f * q;
    } else if (t === "faux_roman") {
      fabric += (w + 0.18) * q;
    } else if (ROMAN_TYPES.includes(t)) {
      if (wRoll === null) needWidth = true;
      else if (wRoll >= h + 0.25) fabric += (w + 0.3) * q;
      else fabric += (h + 0.25) * Math.ceil(r4((w + 0.3) / wRoll)) * q;
    } else {
      if (wRoll === null) needWidth = true;
      else if (wRoll >= h + 0.3) fabric += w * f * q;
      else fabric += (h + 0.3) * Math.ceil(r4((w * f) / wRoll)) * q;
    }
  }

  const notes: string[] = [];
  if (input.is_repair) notes.push("תיקון: בלי בד חדש");
  if (needWidth) notes.push("חסר רוחב גליל");
  if (t === "roman_double") notes.push("רומי כפול: הכמות היא לכל אחד משני הבדים");
  if (t === "faux_roman") notes.push("דמוי רומי: נוסחה ממתינה לבדיקה");

  return {
    fabric_qty: input.is_repair ? 0 : needWidth ? null : roundFabric(r4(fabric)),
    fabric_raw: input.is_repair || needWidth ? null : r2(fabric),
    sewing_qty: r2(sew),
    sewing_unit: unit,
    rings: t === "ring" ? rings : null,
    note: notes.length ? notes.join(" · ") : null,
  };
}
