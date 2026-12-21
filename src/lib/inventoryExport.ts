/**
 * The Excel for Hashavshevet ("יבוא ספירת מלאי"): first sheet "ספירה", one row
 * per item, all zones summed; then "פירוט אזורים" and "לא מזוהים". Unidentified
 * barcodes are never in the first sheet. The item name in the import sheet is
 * always the Hashavshevet name (a name edited in Decorit stays in Decorit);
 * Hashavshevet matches by item key, which is written as text.
 *
 * Pure (type-only import), for scripts/inventory-client-test.mjs.
 */
import type { XlsxSheet } from "./xlsx.ts";

export interface SummaryRow {
  zone: string;
  item_key: string | null;
  barcode: string | null;
  quantity: number;
  scans: number;
  edited: boolean;
  counters: string[] | null;
  last_at: string | null;
  item_name: string | null;
  custom_name: string | null;
  color: string | null;
  size: string | null;
  status: "active" | "review" | "inactive" | null;
  item_barcode: string | null;
  note: string | null;
}

export interface ExportData {
  count: { id: string; count_date: string; warehouse: number; status: string; note: string | null };
  rows: SummaryRow[];
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export interface ItemTotal {
  item_key: string;
  item_name: string;
  quantity: number;
}

export function itemTotals(rows: SummaryRow[]): ItemTotal[] {
  const m = new Map<string, ItemTotal>();
  for (const r of rows) {
    if (!r.item_key) continue;
    const t = m.get(r.item_key) ?? { item_key: r.item_key, item_name: r.item_name ?? "", quantity: 0 };
    t.quantity = round3(t.quantity + Number(r.quantity));
    m.set(r.item_key, t);
  }
  return [...m.values()].sort((a, b) => a.item_key.localeCompare(b.item_key));
}

export function exportSheets(d: ExportData): XlsxSheet[] {
  const date = { date: d.count.count_date };
  const sheets: XlsxSheet[] = [
    {
      name: "ספירה",
      headers: ["תאריך הספירה", "מחסן", "מפתח פריט", "שם פריט", "כמות"],
      rows: itemTotals(d.rows).map((t) => [date, d.count.warehouse, t.item_key, t.item_name, { qty: t.quantity }]),
      widths: [14, 8, 16, 44, 10],
    },
    {
      name: "פירוט אזורים",
      headers: ["אזור", "מפתח פריט", "שם פריט", "שם בדקורית", "כמות", "סריקות", "כמות תוקנה", "סופרים", "ברקוד"],
      rows: d.rows
        .filter((r) => r.item_key)
        .map((r) => [
          r.zone,
          r.item_key,
          r.item_name ?? "",
          r.custom_name ?? "",
          { qty: Number(r.quantity) },
          r.scans,
          r.edited ? "כן" : "",
          (r.counters ?? []).join(", "),
          r.item_barcode ?? "",
        ]),
      widths: [8, 16, 40, 30, 10, 9, 11, 24, 16],
    },
  ];
  const unknown = d.rows.filter((r) => !r.item_key);
  if (unknown.length)
    sheets.push({
      name: "לא מזוהים",
      headers: ["אזור", "ברקוד", "כמות", "סריקות", "הערת הסופר", "סופרים"],
      rows: unknown.map((r) => [r.zone, r.barcode ?? "", { qty: Number(r.quantity) }, r.scans, r.note ?? "", (r.counters ?? []).join(", ")]),
      widths: [8, 18, 10, 9, 40, 24],
    });
  return sheets;
}
