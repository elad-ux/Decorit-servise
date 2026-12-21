/**
 * Reads the catalog file saved from SSMS: UTF-8 with BOM, commas, values in
 * double quotes, no header row, the word NULL for an empty value. Columns:
 * item_key, item_name, foreign_name, barcode, sort_group, model, color, size,
 * stop_buying, show_in_app, defective.
 *
 * Nothing here is sent anywhere until the manager confirms the summary.
 * Pure, for scripts/inventory-client-test.mjs.
 */

export const IMPORT_COLUMNS = [
  "item_key",
  "item_name",
  "foreign_name",
  "barcode",
  "sort_group",
  "model",
  "color",
  "size",
  "stop_buying",
  "show_in_app",
  "defective",
] as const;

export type ImportRow = (string | null)[];

export interface ParsedCatalog {
  rows: ImportRow[];
  /** 1-based line numbers with the wrong number of columns, with what was found. */
  errors: { line: number; columns: number }[];
  emptyKeys: number;
}

/** RFC-4180 style split; a quoted field may contain commas, quotes ("") and newlines. */
export function parseCsv(text: string): { fields: { v: string; quoted: boolean }[]; line: number }[] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const out: { fields: { v: string; quoted: boolean }[]; line: number }[] = [];
  let fields: { v: string; quoted: boolean }[] = [];
  let cur = "";
  let quoted = false;
  let inQ = false;
  let line = 1;
  let rowLine = 1;
  const endField = () => {
    fields.push({ v: cur, quoted });
    cur = "";
    quoted = false;
  };
  const endRow = () => {
    endField();
    if (!(fields.length === 1 && fields[0].v === "" && !fields[0].quoted)) out.push({ fields, line: rowLine });
    fields = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQ = false;
      } else {
        if (c === "\n") line++;
        cur += c;
      }
    } else if (c === '"') {
      inQ = true;
      quoted = true;
    } else if (c === ",") {
      endField();
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
      line++;
      rowLine = line;
    } else {
      cur += c;
    }
  }
  if (cur !== "" || fields.length) endRow();
  return out;
}

export function parseCatalogFile(text: string): ParsedCatalog {
  const rows: ImportRow[] = [];
  const errors: { line: number; columns: number }[] = [];
  let emptyKeys = 0;
  for (const r of parseCsv(text)) {
    if (r.fields.length !== IMPORT_COLUMNS.length) {
      errors.push({ line: r.line, columns: r.fields.length });
      continue;
    }
    const vals = r.fields.map((f) => {
      const v = f.v.trim();
      return v === "" || v.toUpperCase() === "NULL" ? null : v;
    });
    if (!vals[0]) {
      emptyKeys++;
      continue;
    }
    rows.push(vals);
  }
  return { rows, errors, emptyKeys };
}
