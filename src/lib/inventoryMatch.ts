/**
 * Barcode → catalog item, in the order the owner decided:
 * manual link > barcode of an active item > of a "review" item > of an
 * inactive item > item key. Several items at the first level that matches =
 * the counter must choose, every time; never pick one automatically.
 *
 * Pure (no imports), so scripts/inventory-client-test.mjs can run it in Node.
 */

export type ItemStatus = "active" | "review" | "inactive";

/** Compact catalog row as items_page returns it. */
export type ItemTuple = [
  key: string,
  name: string | null,
  barcode: string | null,
  color: string | null,
  size: string | null,
  status: ItemStatus,
  originalName: string | null,
  model: string | null,
];

export interface Catalog {
  byKey: Map<string, ItemTuple>;
  byBarcode: Map<string, ItemTuple[]>;
  links: Map<string, string>;
  size: number;
}

export function buildCatalog(items: ItemTuple[], links: [string, string][]): Catalog {
  const byKey = new Map<string, ItemTuple>();
  const byBarcode = new Map<string, ItemTuple[]>();
  for (const it of items) {
    byKey.set(it[0], it);
    const bc = it[2];
    if (bc) {
      const list = byBarcode.get(bc);
      if (list) list.push(it);
      else byBarcode.set(bc, [it]);
    }
  }
  return { byKey, byBarcode, links: new Map(links), size: items.length };
}

export type MatchVia = "link" | "active" | "review" | "inactive" | "key";

export type Match =
  | { kind: "one"; item: ItemTuple; via: MatchVia }
  | { kind: "many"; items: ItemTuple[]; via: MatchVia }
  | { kind: "none" };

/**
 * @param lastPick item key the counter chose last time for this barcode; it is
 * listed first, but the choice is still shown.
 */
export function matchBarcode(cat: Catalog, code: string, lastPick?: string | null): Match {
  const linked = cat.links.get(code);
  if (linked) {
    const it = cat.byKey.get(linked);
    if (it) return { kind: "one", item: it, via: "link" };
  }
  const all = cat.byBarcode.get(code) ?? [];
  for (const level of ["active", "review", "inactive"] as const) {
    const hit = all.filter((x) => x[5] === level);
    if (hit.length === 1) return { kind: "one", item: hit[0], via: level };
    if (hit.length > 1) {
      const sorted = [...hit].sort((a, b) => Number(b[0] === lastPick) - Number(a[0] === lastPick) || a[0].localeCompare(b[0]));
      return { kind: "many", items: sorted, via: level };
    }
  }
  const byKey = cat.byKey.get(code);
  if (byKey) return { kind: "one", item: byKey, via: "key" };
  return { kind: "none" };
}

/** Exact match in the catalog by any route (used to accept a scan that arrived without Enter/Tab). */
export function isKnownCode(cat: Catalog, code: string): boolean {
  return cat.links.has(code) || cat.byBarcode.has(code) || cat.byKey.has(code);
}

export const STATUS_LABEL: Record<ItemStatus, string> = {
  active: "פעיל",
  review: "לבירור",
  inactive: "לא פעיל",
};
