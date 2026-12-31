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
 * The allowances (0.30, 0.25, 0.30, 0.18, 0.15 above) are admin settings
 * (sewing_settings calc_*); pass them as `params`, the defaults are used otherwise.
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
  /** The height the calculation uses. With several heights it is the tallest of them. */
  height: number;
  qty: number;
  /** Set only when the curtain's height differs along its width (uneven floor or ceiling). Shown, not calculated. */
  heights?: PanelHeights;
  /** Double curtain only: the lining's height when it differs from the fabric's. */
  lining_height?: number;
}

export interface PanelHeights {
  right: number;
  /** Absent on a slanted curtain (אלכסון), which has only the two side heights. */
  center?: number;
  left: number;
}

/** Allowances in metres. Server keys: sewing_settings calc_* (see calcParamsFromSettings). */
export interface CalcParams {
  curtain_height_add: number;
  roman_height_add: number;
  roman_width_add: number;
  faux_roman_width_add: number;
  ring_spacing: number;
}

export const DEFAULT_CALC_PARAMS: CalcParams = {
  curtain_height_add: 0.3,
  roman_height_add: 0.25,
  roman_width_add: 0.3,
  faux_roman_width_add: 0.18,
  ring_spacing: 0.15,
};

export const CALC_SETTING_KEYS: Record<keyof CalcParams, string> = {
  curtain_height_add: "calc_curtain_height_add_m",
  roman_height_add: "calc_roman_height_add_m",
  roman_width_add: "calc_roman_width_add_m",
  faux_roman_width_add: "calc_faux_roman_width_add_m",
  ring_spacing: "calc_ring_spacing_m",
};

/** Reads the allowances from the module settings (lookups.settings), falling back to the defaults. */
export function calcParamsFromSettings(settings: Record<string, string> | undefined): CalcParams {
  const out = { ...DEFAULT_CALC_PARAMS };
  for (const k of Object.keys(CALC_SETTING_KEYS) as (keyof CalcParams)[]) {
    const v = Number(settings?.[CALC_SETTING_KEYS[k]]);
    if (settings?.[CALC_SETTING_KEYS[k]] !== undefined && settings[CALC_SETTING_KEYS[k]] !== "" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

export interface CalcInput {
  sewing_type: SewingType;
  fullness: number;
  roll_width_m: number | null;
  split: "whole" | "split";
  is_repair: boolean;
  panels: Panel[];
  params?: Partial<CalcParams>;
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
/** Two decimals, half up like Postgres numeric (58.845 → 58.85, which plain Math.round gets wrong). */
const r2 = (n: number) => Math.round(Number((n * 100).toFixed(6))) / 100;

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
  const P = { ...DEFAULT_CALC_PARAMS, ...(input.params ?? {}) };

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
      let partRings = Math.ceil(r4(w / parts / P.ring_spacing));
      if (partRings % 2 === 1) partRings += 1;
      rings += partRings * parts * q;
    }

    if (input.is_repair) continue;

    if (t === "austrian" || t === "london") {
      fabric += w * f * q;
    } else if (t === "faux_roman") {
      fabric += (w + P.faux_roman_width_add) * q;
    } else if (ROMAN_TYPES.includes(t)) {
      if (wRoll === null) needWidth = true;
      else if (wRoll >= h + P.roman_height_add) fabric += (w + P.roman_width_add) * q;
      else fabric += (h + P.roman_height_add) * Math.ceil(r4((w + P.roman_width_add) / wRoll)) * q;
    } else {
      if (wRoll === null) needWidth = true;
      else if (wRoll >= h + P.curtain_height_add) fabric += w * f * q;
      else fabric += (h + P.curtain_height_add) * Math.ceil(r4((w * f) / wRoll)) * q;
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
