/**
 * Local view of the counter's lines: what the server returned (lines_list)
 * plus the operations still waiting in the device queue, applied in the same
 * way the server applies them (inventory_apply_op). Rows on the scan screen
 * are computed from this, so a reload or a lost connection shows the same
 * numbers.
 *
 * Pure (type-only imports), for scripts/inventory-client-test.mjs.
 */

export type LineKind = "scan" | "set" | "assign";

export interface Line {
  id: string;
  zone: string;
  item_key: string | null;
  barcode: string;
  quantity: number;
  kind: LineKind;
  at: string;
}

export type Op =
  | { op: "scan"; uid: string; id: string; count_id: string; zone: string; item_key: string | null; barcode: string; at: string }
  | { op: "set"; uid: string; id: string; count_id: string; zone: string; item_key: string | null; barcode: string; quantity: number; at: string }
  | { op: "void"; uid: string; line_id: string; reason?: "undo" | "deleted" }
  | { op: "note"; uid: string; count_id: string; barcode: string; note: string }
  | { op: "claim"; uid: string; count_id: string; zone: string };

/** Row identity inside a zone: the item, or the barcode for an unidentified scan. */
export function rowKey(item_key: string | null, barcode: string): string {
  return item_key ? `i:${item_key}` : `b:${barcode}`;
}

export interface LineState {
  lines: Map<string, Line>;
  /** Scans that a correction replaced still count as scans: zone|rowKey → number. */
  replacedScans: Map<string, number>;
  notes: Map<string, string>;
  /**
   * Ids the server already has as voided. A queued op whose push succeeded but
   * whose answer was lost is applied again on rebuild; this keeps a scan that
   * a correction already replaced on the server from coming back.
   */
  dead: Set<string>;
}

export function emptyState(): LineState {
  return { lines: new Map(), replacedScans: new Map(), notes: new Map(), dead: new Set() };
}

const zk = (zone: string, rk: string) => `${zone}|${rk}`;

export function applyOp(s: LineState, op: Op): void {
  if (op.op === "scan") {
    if (s.lines.has(op.id) || s.dead.has(op.id)) return;
    s.lines.set(op.id, { id: op.id, zone: op.zone, item_key: op.item_key, barcode: op.barcode, quantity: 1, kind: "scan", at: op.at });
  } else if (op.op === "set") {
    if (s.lines.has(op.id) || s.dead.has(op.id)) return;
    const rk = rowKey(op.item_key, op.barcode);
    let replaced = 0;
    for (const [id, l] of s.lines) {
      if (l.zone === op.zone && rowKey(l.item_key, l.barcode) === rk) {
        if (l.kind === "scan" || l.kind === "assign") replaced++;
        s.lines.delete(id);
      }
    }
    if (replaced) s.replacedScans.set(zk(op.zone, rk), (s.replacedScans.get(zk(op.zone, rk)) ?? 0) + replaced);
    s.lines.set(op.id, { id: op.id, zone: op.zone, item_key: op.item_key, barcode: op.barcode, quantity: op.quantity, kind: "set", at: op.at });
  } else if (op.op === "void") {
    s.lines.delete(op.line_id);
  } else if (op.op === "note") {
    if (op.note) s.notes.set(op.barcode, op.note);
    else s.notes.delete(op.barcode);
  }
}

export interface Row {
  key: string;
  zone: string;
  item_key: string | null;
  barcode: string;
  quantity: number;
  scans: number;
  edited: boolean;
  lastAt: string;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Rows of one zone, the most recently scanned first. */
export function zoneRows(s: LineState, zone: string): Row[] {
  const map = new Map<string, Row>();
  for (const l of s.lines.values()) {
    if (l.zone !== zone) continue;
    const k = rowKey(l.item_key, l.barcode);
    let r = map.get(k);
    if (!r) {
      r = { key: k, zone, item_key: l.item_key, barcode: l.barcode, quantity: 0, scans: s.replacedScans.get(zk(zone, k)) ?? 0, edited: false, lastAt: "" };
      map.set(k, r);
    }
    r.quantity = round3(r.quantity + l.quantity);
    if (l.kind === "scan" || l.kind === "assign") r.scans++;
    if (l.kind === "set") r.edited = true;
    if (l.at > r.lastAt) r.lastAt = l.at;
  }
  return [...map.values()].sort((a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0));
}

/** All zones' quantities of one row key, for "also counted in another zone". */
export function totalsByZone(s: LineState, rk: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of s.lines.values()) {
    if (rowKey(l.item_key, l.barcode) !== rk) continue;
    out.set(l.zone, round3((out.get(l.zone) ?? 0) + l.quantity));
  }
  return out;
}

/**
 * "Undo last scan" removes 1 from the row of the last shot: void that scan
 * line if it is still there, otherwise (a correction replaced it) set the
 * row to its total minus 1. Returns the op to queue, or null.
 */
export function undoOp(
  s: LineState,
  last: { lineId: string; zone: string; item_key: string | null; barcode: string } | null,
  countId: string,
  newId: () => string,
  nowIso: string,
): Op | null {
  if (!last) return null;
  if (s.lines.has(last.lineId)) return { op: "void", uid: newId(), line_id: last.lineId, reason: "undo" };
  const row = zoneRows(s, last.zone).find((r) => r.key === rowKey(last.item_key, last.barcode));
  if (!row || row.quantity <= 0) return null;
  const id = newId();
  return {
    op: "set",
    uid: id,
    id,
    count_id: countId,
    zone: last.zone,
    item_key: last.item_key,
    barcode: last.barcode,
    quantity: Math.max(0, round3(row.quantity - 1)),
    at: nowIso,
  };
}
