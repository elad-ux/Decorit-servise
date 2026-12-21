import { ENDPOINTS } from "./config";
import { postAction } from "./api";
import type { ItemTuple } from "./inventoryMatch";
import type { ExportData, SummaryRow } from "./inventoryExport";

/**
 * Inventory count module (ספירת מלאי). One n8n webhook; session, active user,
 * permissions (inventory.count / inventory.manage, plus a per-user grant) and
 * all logic live in the Postgres function inventory_gateway. See
 * supabase/migrations/…_inventory_count_stage1.sql.
 */
export function invCall<T>(sessionToken: string, action: string, payload?: unknown): Promise<T> {
  return postAction<{ ok: true; data: T }>(ENDPOINTS.inventory, sessionToken, action, payload).then((res) => res.data);
}

export type CountStatus = "open" | "closed" | "approved" | "queued" | "imported" | "updated" | "failed" | "unknown";

export const COUNT_STATUS_LABEL: Record<CountStatus, string> = {
  open: "פתוחה",
  closed: "סגורה",
  approved: "אושרה",
  queued: "ממתינה לשליחה",
  imported: "נקלטה, ממתינה לעדכון יתרות",
  updated: "יתרות עודכנו",
  failed: "הקליטה נכשלה",
  unknown: "מצב לא ידוע",
};

export interface InvMe {
  name: string;
  role: string;
  is_admin: boolean;
  can_count: boolean;
  can_manage: boolean;
}

export interface CountRow {
  id: string;
  count_date: string;
  warehouse: number;
  status: CountStatus;
  note: string | null;
  created_at: string;
  created_by_name: string | null;
  closed_at: string | null;
  closed_by_name: string | null;
  exported_at: string | null;
  lines: number;
  my_lines: number;
  zones_active: number;
  zones_done: number;
}

export interface ServerLine {
  id: string;
  zone: string;
  item_key: string | null;
  barcode: string;
  quantity: number;
  kind: "scan" | "set" | "assign";
  edited: boolean;
  at: string;
}

export interface ZoneInfo {
  zone: string;
  status: "active" | "done";
  claimed_by_name: string | null;
  mine: boolean;
}

export interface LinesList {
  count: { id: string; count_date: string; warehouse: number; status: CountStatus; note: string | null };
  mine: ServerLine[];
  voided_ids: string[];
  mine_replaced: { zone: string; item_key: string | null; barcode: string | null; scans: number }[];
  elsewhere: { zone: string; item_key: string | null; barcode: string | null; quantity: number }[];
  notes: { barcode: string; note: string }[];
  zones: ZoneInfo[];
}

export type ClaimResult =
  | { status: "claimed" | "mine" | "joined" }
  | { status: "conflict"; zone_status: "active" | "done"; claimed_by_name: string | null; claimed_at: string | null; done_at: string | null };

export interface CountSummary extends ExportData {
  count: ExportData["count"] & { closed_at: string | null; exported_at: string | null };
  rows: SummaryRow[];
  zones: { zone: string; status: "active" | "done"; claimed_by_name: string | null; claimed_at: string | null; done_at: string | null }[];
  active_without_barcode: number;
}

export interface ItemRow {
  item_key: string;
  item_name: string | null;
  custom_name: string | null;
  barcode: string | null;
  model: string | null;
  color: string | null;
  size: string | null;
  sort_group: string | null;
  item_status: "active" | "review" | "inactive";
  status_override: "active" | "review" | "inactive" | null;
  status: "active" | "review" | "inactive";
  status_reason: string | null;
  edited_by_name: string | null;
  edited_at: string | null;
  scanned: boolean;
}

export interface ImportSummary {
  expected_rows: number;
  received_rows: number;
  distinct_items: number;
  duplicate_rows: number;
  complete: boolean;
  active: number;
  active_with_barcode: number;
  active_without_barcode: number;
  review: number;
  inactive: number;
  new_items: number;
  kept_custom_name: number;
  kept_status_override: number;
  missing_to_inactivate: number;
}

export const getMe = (t: string) => invCall<InvMe>(t, "me");
export const listCounts = (t: string) => invCall<CountRow[]>(t, "counts_list");
export const itemsVersion = (t: string) => invCall<{ version: string; items: number; links: [string, string][] }>(t, "items_version");
export const itemsPage = (t: string, after: string | null) =>
  invCall<{ items: ItemTuple[]; next: string | null }>(t, "items_page", { after, limit: 5000 });
export const linesList = (t: string, countId: string) => invCall<LinesList>(t, "lines_list", { count_id: countId });
export const claimZone = (t: string, countId: string, zone: string, force = false) =>
  invCall<ClaimResult>(t, "zone_claim", { count_id: countId, zone, force });
export const zoneDone = (t: string, countId: string, zone: string) => invCall<unknown>(t, "zone_done", { count_id: countId, zone });

export const createCount = (t: string, p: { count_date: string; warehouse: number; note: string }) => invCall<{ id: string }>(t, "count_create", p);
export const closeCount = (t: string, id: string) => invCall<null>(t, "count_close", { count_id: id });
export const reopenCount = (t: string, id: string) => invCall<null>(t, "count_reopen", { count_id: id });
export const releaseZone = (t: string, id: string, zone: string) => invCall<null>(t, "zone_release", { count_id: id, zone });
export const setZoneItem = (t: string, p: { count_id: string; zone: string; item_key: string | null; barcode: string | null; quantity: number | null }) =>
  invCall<{ voided: number }>(t, "zone_item_set", p);
export const assignBarcode = (t: string, barcode: string, itemKey: string) =>
  invCall<{ relinked_lines: number }>(t, "line_assign_item", { barcode, item_key: itemKey });
export const countSummary = (t: string, id: string) => invCall<CountSummary>(t, "count_summary", { count_id: id });
export const exportData = (t: string, id: string) => invCall<CountSummary>(t, "export_data", { count_id: id });
export const searchItems = (t: string, p: { q?: string; status?: string; limit?: number; offset?: number }) => invCall<ItemRow[]>(t, "items_search", p);
export const editItem = (t: string, p: { item_key: string; custom_name?: string | null; status_override?: string | null }) =>
  invCall<null>(t, "item_edit", p);
export const importStep = <T,>(t: string, p: Record<string, unknown>) => invCall<T>(t, "items_import", p);
export const listGrants = (t: string) => invCall<{ user_id: string; feature_key: string }[]>(t, "user_grants_list");
export const setGrant = (t: string, userId: string, enabled: boolean) =>
  invCall<null>(t, "user_grant_set", { user_id: userId, feature_key: "inventory.count", enabled });

export const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  if (iso.length <= 10) return `${m[3]}/${m[2]}/${m[1]}`;
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric" })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value]),
  );
  return `${p.day}/${p.month}/${p.year}`;
};
/** dd/mm hh:mm in Asia/Jerusalem (the he-IL locale writes dd.mm; the dashboard shows slashes). */
export const fmtTime = (iso: string | null | undefined) => {
  if (!iso) return "";
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value]),
  );
  return `${p.day}/${p.month} ${p.hour}:${p.minute}`;
};
export const fmtQty = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(Math.round(Number(n) * 1000) / 1000));
export const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });

/** Feature keys of a user whose whole access is scanning: they live on the count screen. */
export function isCountOnly(keys: readonly string[]): boolean {
  return keys.includes("inventory.count") && !keys.includes("inventory.manage") && keys.every((k) => k.startsWith("inventory."));
}
