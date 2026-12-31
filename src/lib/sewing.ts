import { ENDPOINTS } from "./config";
import { postAction } from "./api";
import type { Panel, SewingType } from "./sewingCalc";

/**
 * Sewing module (מודול תפירות). One n8n webhook; session, permissions
 * (sewing.view / sewing.edit; numbering settings admin-only) and all logic
 * live in the Postgres function sewing_gateway. See
 * supabase/migrations/…_sewing_module_stage1.sql.
 */
function call<T>(sessionToken: string, action: string, payload?: unknown): Promise<T> {
  return postAction<{ ok: true; data: T }>(ENDPOINTS.sewing, sessionToken, action, payload).then((res) => res.data);
}

export type SewingStatus =
  | "draft"
  | "awaiting_approval"
  | "approved"
  | "waiting_fabric"
  | "cutting"
  | "cut"
  | "assigned"
  | "delivered"
  | "cancelled"
  | "on_hold";

/** The flow in order (1-8), then the two side states. */
export const STATUS_FLOW: SewingStatus[] = [
  "draft",
  "awaiting_approval",
  "approved",
  "waiting_fabric",
  "cutting",
  "cut",
  "assigned",
  "delivered",
];

export const STATUS_LABEL: Record<SewingStatus, string> = {
  draft: "טיוטה",
  awaiting_approval: "ממתינה לאישור לקוח",
  approved: "אושרה",
  waiting_fabric: "ממתינה לבד",
  cutting: "בחיתוך",
  cut: "נחתך, ממתין לשיבוץ",
  assigned: "שובץ",
  delivered: "נמסרה",
  cancelled: "בוטלה",
  on_hold: "מוקפאת",
};

/** Reuses the pill colours the rest of the dashboard already defines. */
export const STATUS_PILL: Record<SewingStatus, string> = {
  draft: "pill-status-draft",
  awaiting_approval: "pill-status-pending",
  approved: "pill-status-approved",
  waiting_fabric: "pill-status-blocked",
  cutting: "pill-status-sending",
  cut: "pill-status-queued",
  assigned: "pill-status-scheduled",
  delivered: "pill-status-delivered",
  cancelled: "pill-status-cancelled",
  on_hold: "pill-status-rejected",
};

export const SEWING_TYPE_OPTIONS: { value: SewingType; label: string }[] = [
  { value: "banana", label: "פלדים בננה" },
  { value: "regular", label: "פלדים רגיל" },
  { value: "flat", label: "פלד שטוח" },
  { value: "ring", label: "רינג" },
  { value: "gather_tape", label: "סרט כיווץ" },
  { value: "roman", label: "רומי" },
  { value: "roman_soft", label: "רומי רך" },
  { value: "roman_double", label: "רומי כפול" },
  { value: "faux_roman", label: "דמוי רומי" },
  { value: "austrian", label: "אוסטרי" },
  { value: "london", label: "לונדוני" },
];
export const SEWING_TYPE_LABEL: Record<string, string> = Object.fromEntries(SEWING_TYPE_OPTIONS.map((o) => [o.value, o.label]));

export const HEADING_OPTIONS = [
  { value: "10", label: 'שטייף 10 ס"מ' },
  { value: "12", label: 'שטייף 12 ס"מ' },
  { value: "15", label: 'שטייף 15 ס"מ' },
  { value: "no_wrap", label: "לא לעטוף" },
] as const;

export const HEM_OPTIONS = [
  { value: "10", label: 'מכפלת 10 ס"מ' },
  { value: "5", label: 'מכפלת 5 ס"מ' },
  { value: "min", label: "מכפלת מינימום" },
  { value: "none", label: "בלי מכפלת" },
] as const;

export const GATHER_SIDE_OPTIONS = [
  { value: "right", label: "ימין" },
  { value: "left", label: "שמאל" },
  { value: "center", label: "אמצע" },
] as const;

export const CHANNEL_OPTIONS = [
  { value: "whatsapp", label: "וואטסאפ" },
  { value: "email", label: "מייל" },
  { value: "other", label: "אחר" },
] as const;
export const CHANNEL_LABEL: Record<string, string> = Object.fromEntries(CHANNEL_OPTIONS.map((o) => [o.value, o.label]));

export const UNIT_LABEL: Record<string, string> = { wall_m: "מטר קיר", sqm: 'מ"ר' };

export interface SewingWorkshop {
  id: string;
  name: string;
  kind: "internal" | "external";
  active: boolean;
  sort_order: number;
  notes: string | null;
}

export interface SewingHoliday {
  day: string;
  name: string;
  /** chag / erev / chol_hamoed / national (יום העצמאות) are generated from the Hebrew calendar; manual = added by hand. */
  kind?: "chag" | "erev" | "chol_hamoed" | "national" | "manual";
  source?: "auto" | "manual";
}

const WEEKDAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
/** "יום רביעי" for a YYYY-MM-DD date. */
export function weekdayName(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
export const isWeekend = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() >= 5;
};

export interface SewingFabric {
  id: string;
  name: string;
  roll_width_m: number | null;
  effective_width_m: number | null;
  colors: { id: string; color_name: string; in_stock: boolean }[];
}

export interface SewingLookups {
  workshops: SewingWorkshop[];
  holidays: SewingHoliday[];
  settings: Record<string, string>;
  fabrics: SewingFabric[];
}

export interface SewingItem {
  id: string;
  order_id: string;
  line_no: number;
  fabric_id: string | null;
  fabric_color_id: string | null;
  customer_fabric: boolean;
  fabric_text: string | null;
  roll_width_m: number | null;
  fullness: number;
  sewing_type: SewingType;
  ring_color: string | null;
  heading: string | null;
  hem: string | null;
  split: "whole" | "split";
  gather_side: string | null;
  panels: Panel[];
  is_repair: boolean;
  fabric_qty_calc: number | null;
  fabric_qty_final: number | null;
  sewing_qty_calc: number | null;
  sewing_qty_final: number | null;
  sewing_unit: "wall_m" | "sqm";
  rings_calc: number | null;
  calc_note: string | null;
  workshop_id: string | null;
  notes: string | null;
  fabric_name?: string | null;
  color_name?: string | null;
  color_in_stock?: boolean | null;
  /** וילון כפול: a second fabric (בטנה) sewn to the first at the head, with its own fullness. */
  is_double?: boolean;
  lining_fabric_id?: string | null;
  lining_color_id?: string | null;
  lining_fullness?: number | null;
  lining_hem?: string | null;
  lining_qty_calc?: number | null;
  lining_qty_final?: number | null;
  lining_fabric_name?: string | null;
  lining_color_name?: string | null;
  lining_color_in_stock?: boolean | null;
  workshop_name?: string | null;
  workshop_kind?: "internal" | "external" | null;
  factory_only?: boolean;
}

export interface SewingHandoff {
  id: string;
  order_id: string;
  workshop_id: string;
  handed_at: string | null;
  expected_return: string | null;
  returned_at: string | null;
  packages_declared: number | null;
  packages_counted: number | null;
  received_by: string | null;
  notes: string | null;
  workshop_name: string;
  workshop_kind: "internal" | "external";
  package_mismatch: boolean;
  wall_m: number | null;
  sqm: number | null;
  created_by_name?: string | null;
}

export interface SewingStatusLogEntry {
  /** status = a status change; assign = a line moved between workshops (reason holds "שורה 2: יבגני ← מפעל"). */
  event?: "status" | "assign";
  from_status: SewingStatus | null;
  to_status: SewingStatus;
  reason: string | null;
  actor_name: string | null;
  created_at: string;
}

export interface SewingOrder {
  id: string;
  order_number: number;
  customer_name: string;
  /** The distribution-list contact this order is for (orderers list). */
  customer_contact_id?: string | null;
  customer_order_number: string | null;
  order_date: string;
  sewing_days: number;
  due_date: string;
  status: SewingStatus;
  status_reason: string | null;
  approval_sent_at: string | null;
  approval_sent_channel: string | null;
  approved_at: string | null;
  approved_channel: string | null;
  approval_note: string | null;
  notes: string | null;
  delivered_at: string | null;
  created_by: string;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
  created_by_name?: string | null;
  updated_by_name?: string | null;
}

export interface SewingOrderDetail extends SewingOrder {
  items: SewingItem[];
  handoffs: SewingHandoff[];
  status_log: SewingStatusLogEntry[];
  /** Present after an edit that sent an approved order back for the customer's approval. */
  approval_reset?: boolean;
  /** After a move between workshops: handoffs still out to a workshop that no longer has lines of this order. */
  stale_handoffs?: { id: string; workshop_name: string; handed_at: string | null; packages_declared: number | null }[];
}

export interface SewingOrderRow extends SewingOrder {
  lines: number;
  fabric_qty: number | null;
  wall_m: number | null;
  sqm: number | null;
  unassigned_lines: number;
  workshops: string[];
  package_mismatch: boolean;
  out_at_workshop: boolean;
  is_late: boolean;
}

export interface FactoryLoad {
  wall_m: number;
  sqm: number;
  daily_min: number;
  daily_max: number;
}

export const getLookups = (t: string) => call<SewingLookups>(t, "lookups");
export const listOrders = (t: string, filter: { status?: string; q?: string; workshop_id?: string } = {}) =>
  call<SewingOrderRow[]>(t, "list", filter);
export const getOrder = (t: string, id: string) => call<SewingOrderDetail>(t, "get", { id });
export const suggestCustomers = (t: string, q: string) => call<string[]>(t, "customers_suggest", { q });
/** One orderer: a distribution-list contact (decorators, sewing-added, or already on an order). */
export interface Orderer {
  id: string;
  name: string;
  contact_name: string | null;
  city: string | null;
  active: boolean;
  has_phone: boolean;
  from_sewing: boolean;
  orders: number;
}
export const listOrderers = (t: string) => call<Orderer[]>(t, "orderers");

/** Case- and space-insensitive name key, matching the server's lookup. */
export const ordererKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** One sewing line for the Excel export. */
export interface ExportItem {
  order_id: string;
  order_number: number;
  customer_name: string;
  line_no: number;
  sewing_type: SewingType;
  fabric_name: string | null;
  color_name: string | null;
  fabric_text: string | null;
  customer_fabric: boolean;
  fullness: number;
  panels: Panel[];
  is_repair: boolean;
  split: "whole" | "split";
  fabric_qty: number | null;
  is_double?: boolean;
  lining_fabric_name?: string | null;
  lining_color_name?: string | null;
  lining_fullness?: number | null;
  lining_qty?: number | null;
  sewing_qty: number | null;
  sewing_unit: "wall_m" | "sqm";
  rings: number | null;
  workshop_name: string | null;
  notes: string | null;
}
export const exportItems = (t: string, ids: string[]) => call<ExportItem[]>(t, "export_items", { ids });

export const getFactoryLoad = (t: string) => call<FactoryLoad>(t, "factory_load");

export interface OrderHeaderInput {
  id?: string;
  customer_name?: string;
  customer_contact_id?: string;
  customer_order_number?: string;
  order_date?: string;
  sewing_days?: number;
  notes?: string;
  approval_sent_channel?: string;
  approved_channel?: string;
  approval_note?: string;
}
export const createOrder = (t: string, input: OrderHeaderInput) => call<SewingOrderDetail>(t, "create", input);
export const updateOrder = (t: string, input: OrderHeaderInput & { id: string }) => call<SewingOrderDetail>(t, "update", input);
export const deleteOrder = (t: string, id: string) => call<{ id: string }>(t, "delete", { id });

export interface ItemInput {
  id?: string;
  order_id: string;
  fabric_id?: string | null;
  fabric_color_id?: string | null;
  customer_fabric: boolean;
  fabric_text?: string;
  roll_width_m?: number | null;
  fullness: number;
  sewing_type: SewingType;
  ring_color?: string;
  heading?: string;
  hem?: string;
  split: "whole" | "split";
  gather_side?: string;
  panels: Panel[];
  is_repair: boolean;
  fabric_qty_final?: number | null;
  is_double: boolean;
  lining_fabric_id?: string | null;
  lining_color_id?: string | null;
  lining_fullness?: number | null;
  lining_hem?: string;
  lining_qty_final?: number | null;
  sewing_qty_final?: number | null;
  workshop_id?: string | null;
  notes?: string;
}
export const upsertItem = (t: string, input: ItemInput) => call<SewingOrderDetail>(t, "item_upsert", input);
export const deleteItem = (t: string, id: string) => call<SewingOrderDetail>(t, "item_delete", { id });

export const assignItems = (t: string, orderId: string, itemIds: string[], workshopId: string | null) =>
  call<SewingOrderDetail>(t, "assign", { order_id: orderId, item_ids: itemIds, workshop_id: workshopId });

export const setStatus = (
  t: string,
  id: string,
  status: SewingStatus,
  extra: { reason?: string; channel?: string; confirm_mismatch?: boolean } = {},
) => call<SewingOrderDetail>(t, "set_status", { id, status, ...extra });

export interface HandoffInput {
  id?: string;
  order_id: string;
  workshop_id: string;
  handed_at?: string | null;
  expected_return?: string | null;
  returned_at?: string | null;
  packages_declared?: number | null;
  packages_counted?: number | null;
  received_by?: string;
  notes?: string;
}
export const upsertHandoff = (t: string, input: HandoffInput) => call<SewingOrderDetail>(t, "handoff_upsert", input);
export const deleteHandoff = (t: string, id: string) => call<SewingOrderDetail>(t, "handoff_delete", { id });

export const upsertWorkshop = (t: string, input: Partial<SewingWorkshop> & { name: string }) =>
  call<SewingWorkshop>(t, "workshop_upsert", input);
export const addHoliday = (t: string, day: string, name: string) => call<{ day: string }>(t, "holiday_add", { day, name });
export const deleteHoliday = (t: string, day: string) => call<{ day: string }>(t, "holiday_delete", { day });
export const setFabricWidth = (t: string, fabricId: string, rollWidth: number | null, effectiveWidth: number | null) =>
  call<unknown>(t, "fabric_width_set", { fabric_id: fabricId, roll_width_m: rollWidth, effective_width_m: effectiveWidth });
export const setSetting = (t: string, key: string, value: string) => call<Record<string, string>>(t, "settings_set", { key, value });

/** "12/01/2027" from an ISO date or timestamp; "—" when empty. */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00`) : new Date(iso);
  return d.toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/** "2.5" / "12" — at most two decimals, no trailing zeros. */
export function fmtNum(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return String(Math.round(Number(n) * 100) / 100);
}

/** The quantity that counts: the manual value when set, else the computed one. */
export const finalFabric = (i: SewingItem) => i.fabric_qty_final ?? i.fabric_qty_calc;
/** Quantity of the lining of a double curtain; null on a regular one. */
export const finalLining = (i: SewingItem) => (i.is_double ? (i.lining_qty_final ?? i.lining_qty_calc ?? null) : null);
export const finalSewing = (i: SewingItem) => i.sewing_qty_final ?? i.sewing_qty_calc;

/** "2.75"; "(ימין 2.75 / אמצע 2.73 / שמאל 2.74)" for three heights; "(אלכסון: ימין 2.75 / שמאל 2.4)" for a slant. */
export function panelHeightText(p: Panel): string {
  if (!p.heights) return fmtNum(p.height);
  const { right, center, left } = p.heights;
  return center === undefined
    ? `(אלכסון: ימין ${fmtNum(right)} / שמאל ${fmtNum(left)})`
    : `(ימין ${fmtNum(right)} / אמצע ${fmtNum(center)} / שמאל ${fmtNum(left)})`;
}

export function panelsText(panels: Panel[]): string {
  return panels.map((p) => `${p.qty > 1 ? `${p.qty} × ` : ""}${fmtNum(p.width)} × ${panelHeightText(p)}${p.lining_height ? ` (בטנה ${fmtNum(p.lining_height)})` : ""}`).join(" + ");
}
