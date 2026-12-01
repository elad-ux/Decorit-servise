import { ENDPOINTS } from "./config";
import { postAction, postJson } from "./api";

/**
 * Fleet module (ניהול רכבים). One webhook, action-multiplexed like cutting.
 * Session, permission keys (fleet.view / fleet.manage) and all business
 * rules are enforced server-side in Postgres (fleet_gateway → fleet_api);
 * the n8n workflow "Dashboard API — Fleet" only adds the Ministry of
 * Transport registry lookup on top.
 */
function call<T>(sessionToken: string, action: string, payload?: unknown): Promise<T> {
  return postAction<{ ok: true; data: T }>(ENDPOINTS.fleet, sessionToken, action, payload).then((res) => res.data);
}

export type VehicleKind = "car" | "van" | "forklift" | "equipment";
export type VehicleStatus = "active" | "out_of_service" | "sold";
export type DeadlineKind =
  | "test"
  | "insurance"
  | "insurance_mandatory"
  | "insurance_comprehensive"
  | "inspector_report"
  | "driver_license"
  | "other";

export interface FleetDeadline {
  id: string;
  kind: DeadlineKind;
  due_date: string | null;
  is_approximate: boolean;
  days_left: number | null;
  source: "registry" | "manual" | "document";
  provider: string | null;
  reference: string | null;
  status?: "open" | "done" | "superseded";
  notes?: string | null;
  done_at?: string | null;
  done_by?: string | null;
  created_at?: string;
}

export interface FleetVehicle {
  id: string;
  plate_number: string;
  kind: VehicleKind;
  make: string | null;
  model: string | null;
  year: number | null;
  nickname: string | null;
  ownership: "owned" | "leasing" | "rental";
  fuel_type: string | null;
  odometer_km: number | null;
  status: VehicleStatus;
  status_reason: string | null;
  status_since: string | null;
  registry_status: "found" | "not_found" | "error" | null;
  registry_synced_at: string | null;
  notes: string | null;
  deadlines: FleetDeadline[];
  registry_data?: Record<string, unknown> | null;
  /** Only present on vehicle_get (the card); the list view gets has_charge_code instead. */
  charge_code?: string | null;
  has_charge_code?: boolean;
  doc_count?: number;
  documents?: FleetDocument[];
  contacts?: FleetContact[];
}

export interface FleetOverview {
  today: string;
  settings: Record<string, string>;
  vehicles: FleetVehicle[];
}

export const KIND_LABEL: Record<VehicleKind, string> = {
  car: "רכב פרטי",
  van: "רכב מסחרי",
  forklift: "מלגזה",
  equipment: "ציוד",
};

export const DEADLINE_LABEL: Record<DeadlineKind, string> = {
  test: "רישיון רכב (טסט)",
  insurance: "ביטוח",
  insurance_mandatory: "ביטוח חובה",
  insurance_comprehensive: "ביטוח מקיף/צד ג׳",
  inspector_report: "תסקיר בודק מוסמך",
  driver_license: "רישיון נהיגה",
  other: "אחר",
};

export const STATUS_LABEL: Record<VehicleStatus, string> = {
  active: "פעיל",
  out_of_service: "מושבת",
  sold: "נמכר / הוצא משימוש",
};

export function getOverview(sessionToken: string): Promise<FleetOverview> {
  return call(sessionToken, "overview");
}

export function getVehicle(sessionToken: string, id: string): Promise<FleetVehicle> {
  return call(sessionToken, "vehicle_get", { id });
}

export function createVehicle(
  sessionToken: string,
  input: { plate_number: string; kind: VehicleKind; nickname?: string; make?: string; notes?: string },
): Promise<FleetVehicle> {
  return call(sessionToken, "vehicle_create", input);
}

export function updateVehicle(
  sessionToken: string,
  id: string,
  fields: Partial<Pick<FleetVehicle, "kind" | "make" | "model" | "year" | "nickname" | "ownership" | "notes" | "odometer_km">>,
): Promise<FleetVehicle> {
  return call(sessionToken, "vehicle_update", { id, ...fields });
}

export function setVehicleStatus(sessionToken: string, id: string, status: VehicleStatus, reason?: string): Promise<FleetVehicle> {
  return call(sessionToken, "vehicle_set_status", { id, status, reason });
}

export function setChargeCode(sessionToken: string, id: string, chargeCode: string): Promise<unknown> {
  return postAction(ENDPOINTS.fleet, sessionToken, "vehicle_set_code", { id, charge_code: chargeCode });
}

export function upsertDeadline(
  sessionToken: string,
  input: {
    vehicle_id: string;
    kind: DeadlineKind;
    due_date: string | null;
    is_approximate?: boolean;
    provider?: string;
    reference?: string;
    notes?: string;
  },
): Promise<FleetDeadline> {
  return call(sessionToken, "deadline_upsert", input);
}

export function registrySync(
  sessionToken: string,
  vehicleId?: string,
): Promise<{ updated: number; not_found: number; errors: number }> {
  return call(sessionToken, "registry_sync", vehicleId ? { vehicle_id: vehicleId } : {});
}

/* ---------- Traffic light ---------- */

export type Light = "red" | "orange" | "green" | "unknown" | "off";

export const LIGHT_RANK: Record<Light, number> = { red: 0, orange: 1, unknown: 2, green: 3, off: 4 };

export function lightForDays(days: number | null | undefined, settings: Record<string, string>): Light {
  if (days === null || days === undefined) return "unknown";
  const red = Number(settings.red_days ?? 7);
  const orange = Number(settings.orange_days ?? 30);
  if (days <= red) return "red";
  if (days <= orange) return "orange";
  return "green";
}

export function deadlineOf(v: FleetVehicle, kind: DeadlineKind): FleetDeadline | undefined {
  return v.deadlines.find((d) => d.kind === kind);
}

export function insuranceOf(v: FleetVehicle): FleetDeadline | undefined {
  const all = v.deadlines.filter((d) => d.kind.startsWith("insurance"));
  return all.sort((a, b) => (a.days_left ?? 1e9) - (b.days_left ?? 1e9))[0];
}

export function vehicleLight(v: FleetVehicle, settings: Record<string, string>): Light {
  if (v.status === "sold") return "off";
  const insLight = lightForDays(insuranceOf(v)?.days_left, settings);
  if (v.status === "out_of_service") {
    // Spec §3.1: an out-of-service vehicle is grey; only an insurance that is due soon still lights it up.
    return insLight === "red" || insLight === "orange" ? insLight : "off";
  }
  const testLight = lightForDays(deadlineOf(v, "test")?.days_left, settings);
  return LIGHT_RANK[testLight] < LIGHT_RANK[insLight] ? testLight : insLight;
}

const HE_MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

export function formatDate(iso: string | null | undefined, approximate = false): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  if (approximate) return `${HE_MONTHS[Number(m) - 1]} ${y}`;
  return `${d}.${m}.${y}`;
}

export function daysText(days: number | null | undefined, approximate = false): string {
  if (days === null || days === undefined) return "";
  const prefix = approximate ? "~" : "";
  if (days < 0) return `פג לפני ${prefix}${-days} ימים`;
  if (days === 0) return "פג היום";
  if (days === 1) return "מחר";
  return `עוד ${prefix}${days} ימים`;
}

export function vehicleTitle(v: FleetVehicle): string {
  const parts = [v.nickname || v.make, v.model, v.year ? String(v.year) : null].filter(Boolean);
  return parts.join(" · ") || v.plate_number;
}

/* ---------- Settings & notification recipients ---------- */

export interface FleetRecipient {
  id: string;
  name: string;
  phone: string;
  active: boolean;
  notify_deadlines: boolean;
  notify_out_of_service: boolean;
  notes: string | null;
}

export interface FleetSettingRow {
  key: string;
  value: string;
  description: string | null;
}

export function getSettings(sessionToken: string): Promise<{ settings: FleetSettingRow[]; recipients: FleetRecipient[] }> {
  return call(sessionToken, "settings_get");
}

export function setSetting(sessionToken: string, key: string, value: string): Promise<unknown> {
  return postAction(ENDPOINTS.fleet, sessionToken, "settings_set", { key, value });
}

export function upsertRecipient(
  sessionToken: string,
  input: Partial<FleetRecipient> & { name: string; phone: string },
): Promise<FleetRecipient> {
  return call(sessionToken, "recipient_upsert", input);
}

export function deleteRecipient(sessionToken: string, id: string): Promise<unknown> {
  return postAction(ENDPOINTS.fleet, sessionToken, "recipient_delete", { id });
}

/** 972544480122 → 054-448-0122 for display. */
export function formatPhone(p: string): string {
  const local = p.startsWith("972") ? "0" + p.slice(3) : p;
  return local.length === 10 ? `${local.slice(0, 3)}-${local.slice(3, 6)}-${local.slice(6)}` : local;
}

/* ---------- Documents & emergency contacts ---------- */

export type FleetDocType =
  | "vehicle_license"
  | "insurance_mandatory"
  | "insurance_comprehensive"
  | "insurance_third_party"
  | "other";

export const DOC_TYPE_LABEL: Record<FleetDocType, string> = {
  vehicle_license: "רישיון רכב",
  insurance_mandatory: "ביטוח חובה",
  insurance_comprehensive: "ביטוח מקיף",
  insurance_third_party: "ביטוח צד ג׳",
  other: "מסמך אחר",
};

export interface FleetDocument {
  id: string;
  doc_type: FleetDocType;
  original_name: string | null;
  mime_type: string | null;
  valid_from: string | null;
  valid_until: string | null;
  policy_number: string | null;
  insurer: string | null;
  agent: string | null;
  coverage: string | null;
  plate_mismatch: boolean;
  parse_status: "done" | "failed";
  status: "current" | "replaced" | "archived";
  uploaded_at: string;
}

export type ContactCategory =
  | "towing"
  | "roadside"
  | "claims"
  | "accident"
  | "glass"
  | "replacement_car"
  | "agent"
  | "insurer"
  | "other";

export const CONTACT_CATEGORY_LABEL: Record<ContactCategory, string> = {
  towing: "גרירה",
  roadside: "שירותי דרך",
  claims: "מוקד תביעות",
  accident: "תאונות",
  glass: "שמשות",
  replacement_car: "רכב חלופי",
  agent: "סוכן ביטוח",
  insurer: "חברת הביטוח",
  other: "אחר",
};

export interface FleetContact {
  id: string;
  vehicle_id: string | null;
  document_id: string | null;
  category: ContactCategory;
  label: string;
  phone: string;
  notes: string | null;
  source: "document" | "manual";
  verified: boolean;
}

export interface DocUploadResult {
  document_id: string;
  doc_type: FleetDocType;
  valid_until: string | null;
  mandatory_valid_until: string | null;
  policy_number: string | null;
  insurer: string | null;
  contacts_added: number;
  deadline_updated: string | null;
  plate_mismatch: boolean;
  plate_in_document: string | null;
  parse_ok: boolean;
}

/** Largest file we send; it travels as base64 (~4/3 of its size) inside one JSON request. */
export const DOC_MAX_BYTES = 8 * 1024 * 1024;

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Uploads a vehicle document; the server stores it, reads it with GPT and updates dates/phones. */
export async function uploadVehicleDoc(
  sessionToken: string,
  vehicleId: string,
  file: File,
  docType: FleetDocType | "auto",
): Promise<DocUploadResult> {
  const file_base64 = await fileToBase64(file);
  const res = await postJson<{ ok: true; data: DocUploadResult }>(ENDPOINTS.fleetDoc, {
    session_token: sessionToken,
    action: "doc_upload",
    payload: { vehicle_id: vehicleId, doc_type: docType, original_name: file.name },
    file_base64,
  });
  return res.data;
}

/** Signed URL valid for 10 minutes. */
export async function getVehicleDocUrl(sessionToken: string, id: string): Promise<string> {
  const res = await postJson<{ ok: true; data: { url: string } }>(ENDPOINTS.fleetDoc, {
    session_token: sessionToken,
    action: "doc_url",
    payload: { id },
  });
  return res.data.url;
}

export function archiveVehicleDoc(sessionToken: string, id: string): Promise<unknown> {
  return postAction(ENDPOINTS.fleet, sessionToken, "doc_archive", { id });
}

export function upsertContact(
  sessionToken: string,
  input: { id?: string; vehicle_id: string | null; category: ContactCategory; label: string; phone: string; notes?: string },
): Promise<unknown> {
  return postAction(ENDPOINTS.fleet, sessionToken, "contact_upsert", input);
}

export function verifyContact(sessionToken: string, id: string): Promise<unknown> {
  return postAction(ENDPOINTS.fleet, sessionToken, "contact_verify", { id });
}

export function deleteContact(sessionToken: string, id: string): Promise<unknown> {
  return postAction(ENDPOINTS.fleet, sessionToken, "contact_delete", { id });
}

/** A tel: link that keeps Israeli star-codes (*2626) dialable. */
export function telHref(phone: string): string {
  return "tel:" + phone.replace(/[^0-9*+#]/g, "").replace(/#/g, "%23");
}

export function formatContactPhone(phone: string): string {
  const d = phone.replace(/[^0-9*+#]/g, "");
  if (/^0\d{9}$/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (/^0\d{8}$/.test(d)) return `${d.slice(0, 2)}-${d.slice(2)}`;
  if (/^1[78]00\d{6}$/.test(d)) return `${d.slice(0, 1)}-${d.slice(1, 4)}-${d.slice(4, 7)}-${d.slice(7)}`;
  return d;
}
