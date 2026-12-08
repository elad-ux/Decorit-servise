import { ENDPOINTS } from "./config";
import { postAction, postJson } from "./api";

/**
 * Product files module (תיק מוצר). One webhook, action-multiplexed.
 * Session, permission keys (products.view / products.edit) and every
 * business rule live in Postgres (products_gateway → products_api); the
 * n8n workflow "Dashboard API — Product Files" only adds storage uploads,
 * signed URLs and the AI short-description draft.
 *
 * Prices, price analysis, invoices/quotes and price log entries are
 * admin-only — the server never sends them to anyone else, so the UI only
 * decides what to render, never what is allowed.
 */
function call<T>(sessionToken: string, action: string, payload?: unknown): Promise<T> {
  return postAction<{ ok: true; data: T }>(ENDPOINTS.productFiles, sessionToken, action, payload).then((r) => r.data);
}

/** Categories and document types are managed lists (product_categories / product_doc_types). */
export type DocType = string;

export interface CategoryDef {
  id: string;
  name: string;
  is_active: boolean;
  sort_order: number;
  route_template: string[];
  product_count: number;
}

export interface DocTypeDef {
  key: string;
  label: string;
  sensitive: boolean;
  is_active: boolean;
  sort_order: number;
  doc_count: number;
}

export interface Lookups {
  categories: CategoryDef[];
  doc_types: DocTypeDef[];
}

export function getLookups(t: string) {
  return call<Lookups>(t, "lookups");
}
export function addCategory(t: string, name: string) {
  return call<CategoryDef>(t, "category_add", { name });
}
export function addDocType(t: string, label: string, sensitive = false) {
  return call<DocTypeDef>(t, "doc_type_add", { label, sensitive });
}
/** admin only */
export function updateCategory(t: string, id: string, patch: Partial<Pick<CategoryDef, "name" | "is_active" | "sort_order" | "route_template">>) {
  return call<CategoryDef>(t, "category_update", { id, ...patch });
}
/** admin only */
export function updateDocType(t: string, key: string, patch: Partial<Pick<DocTypeDef, "label" | "sensitive" | "is_active" | "sort_order">>) {
  return call<DocTypeDef>(t, "doc_type_update", { key, ...patch });
}

export const CURRENCIES = ["USD", "EUR", "CNY", "ILS"] as const;
export const CURRENCY_SYMBOL: Record<string, string> = { USD: "$", EUR: "€", CNY: "¥", ILS: "₪" };
export const PRICE_UNITS: Record<string, string> = { unit: "ליחידה", meter: "למטר", carton: "לקרטון", set: "לסט", kg: "לק״ג" };
export const INCOTERMS = ["EXW", "FOB", "CIF", "DAP", "DDP"] as const;

export interface PricePoint {
  date: string;
  price: number;
  currency: string;
  price_unit: string;
  incoterm: string | null;
}

export interface PriceChange {
  status: "ok" | "single_price" | "not_comparable" | "no_data";
  start?: PricePoint;
  end?: PricePoint;
  start_fallback?: boolean;
  change_abs?: number | null;
  change_pct?: number | null;
  min?: { price: number; date: string };
  max?: { price: number; date: string };
  updates?: number;
  breaks?: { date: string; from: string; to: string }[];
  series?: PricePoint[];
}

export interface ProductListItem {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  short_description: string | null;
  cover_image_path: string | null;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  steps_total: number;
  steps_done: number;
  doc_count: number;
  suppliers: { id: string; name: string; is_primary: boolean }[];
  /** admin only */
  price?: {
    price: number;
    currency: string;
    price_unit: string;
    incoterm: string | null;
    valid_from: string;
    supplier: string;
    trend_12m: PriceChange;
  } | null;
}

export interface RouteStep {
  id: string;
  title: string;
  done: boolean;
  done_by: string | null;
  done_by_name: string | null;
  done_at: string | null;
  sort_order: number;
}

export interface ProductDocument {
  id: string;
  doc_type: DocType;
  title: string;
  original_name: string | null;
  file_path: string;
  mime_type: string | null;
  size_kb: number | null;
  sensitive: boolean;
  uploaded_at: string;
  uploaded_by_name: string | null;
  source: string | null;
}

export interface Supplier {
  id: string;
  name: string;
  country: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  notes: string | null;
  product_count?: number;
}

export interface PriceRow {
  id: string;
  price: number;
  currency: string;
  price_unit: string;
  incoterm: string | null;
  moq: number | null;
  valid_from: string;
  source_document_id: string | null;
  notes: string | null;
  created_by_name: string | null;
  created_at: string;
}

export interface ProductSupplierLink {
  id: string;
  supplier: Supplier;
  supplier_item_no: string | null;
  is_primary: boolean;
  notes: string | null;
  /** admin only */
  prices?: PriceRow[];
}

export interface ActivityEntry {
  id: string;
  action: string;
  details: Record<string, unknown>;
  actor_name: string | null;
  created_at: string;
  sensitive: boolean;
}

export interface ProductDetail {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  short_description: string | null;
  long_description: string | null;
  notes: string | null;
  specs: Record<string, unknown> | null;
  cover_image_path: string | null;
  is_archived: boolean;
  created_at: string;
  updated_at: string | null;
  created_by_name: string | null;
  updated_by_name: string | null;
  route_steps: RouteStep[];
  documents: ProductDocument[];
  suppliers: ProductSupplierLink[];
  activity: ActivityEntry[];
  can_see_prices: boolean;
  /** storage path → signed URL (valid ~1h), for the cover and image documents */
  urls?: Record<string, string>;
}

export interface ProductInput {
  id?: string;
  name: string;
  sku: string;
  category: string;
  short_description: string;
  long_description: string;
  notes: string;
}

export function listProducts(t: string) {
  return call<{ products: ProductListItem[]; categories: string[]; urls?: Record<string, string> }>(t, "list");
}
export function getProduct(t: string, id: string) {
  return call<ProductDetail>(t, "get", { id });
}
export function upsertProduct(t: string, input: ProductInput) {
  return call<{ id: string }>(t, "upsert", input);
}
export function setArchived(t: string, id: string, archived: boolean) {
  return call(t, "set_archived", { id, archived });
}
export function deleteProduct(t: string, id: string) {
  return call(t, "delete", { id });
}
export function summarize(t: string, name: string, text: string) {
  return call<{ summary: string }>(t, "summarize", { name, text });
}

export function addStep(t: string, productId: string, title: string) {
  return call(t, "route_add", { product_id: productId, title });
}
export function updateStep(t: string, id: string, patch: { done?: boolean; title?: string; move?: "up" | "down" }) {
  return call(t, "route_update", { id, ...patch });
}
export function deleteStep(t: string, id: string) {
  return call(t, "route_delete", { id });
}
export function applyTemplate(t: string, productId: string) {
  return call(t, "route_apply_template", { product_id: productId });
}

/** Largest file we send; it travels as base64 (~4/3 of its size) inside one JSON request. */
export const FILE_MAX_BYTES = 8 * 1024 * 1024;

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

export async function uploadDocument(
  t: string,
  productId: string,
  file: File,
  meta: { title: string; doc_type: DocType; sensitive?: boolean },
) {
  const file_base64 = await fileToBase64(file);
  return postJson<{ ok: true; data: { id: string; sensitive: boolean } }>(ENDPOINTS.productFiles, {
    session_token: t,
    action: "doc_upload",
    payload: { product_id: productId, original_name: file.name, ...meta },
    file_base64,
  }).then((r) => r.data);
}

export async function uploadCover(t: string, productId: string, file: File) {
  const file_base64 = await fileToBase64(file);
  return postJson<{ ok: true }>(ENDPOINTS.productFiles, {
    session_token: t,
    action: "cover_upload",
    payload: { product_id: productId, original_name: file.name },
    file_base64,
  });
}
export function removeCover(t: string, productId: string) {
  return call(t, "cover_remove", { product_id: productId });
}
/** Signed URL valid for 10 minutes. */
export function getDocUrl(t: string, id: string) {
  return postJson<{ ok: true; data: { url: string } }>(ENDPOINTS.productFiles, { session_token: t, action: "doc_url", payload: { id } }).then(
    (r) => r.data.url,
  );
}
export function updateDocument(t: string, id: string, patch: { title?: string; doc_type?: DocType; sensitive?: boolean }) {
  return call(t, "doc_update", { id, ...patch });
}
export function deleteDocument(t: string, id: string) {
  return call(t, "doc_delete", { id });
}

export function listSuppliers(t: string) {
  return call<{ suppliers: Supplier[] }>(t, "supplier_list").then((r) => r.suppliers);
}
export function upsertSupplier(t: string, s: Partial<Supplier> & { name: string }) {
  return call<Supplier>(t, "supplier_upsert", s);
}
export function linkSupplier(
  t: string,
  input: { product_id: string; supplier_id: string; supplier_item_no?: string; is_primary?: boolean; notes?: string },
) {
  return call<{ id: string }>(t, "product_supplier_upsert", input);
}
export function unlinkSupplier(t: string, id: string) {
  return call(t, "product_supplier_remove", { id });
}

export function addPrice(
  t: string,
  input: {
    product_supplier_id: string;
    price: number;
    currency: string;
    price_unit: string;
    incoterm?: string;
    moq?: number | null;
    valid_from: string;
    source_document_id?: string;
    notes?: string;
  },
) {
  return call(t, "price_add", input);
}
export function deletePrice(t: string, id: string) {
  return call(t, "price_delete", { id });
}
export function priceAnalysis(t: string, productId: string, from: string, to: string) {
  return call<{
    from: string;
    to: string;
    suppliers: { product_supplier_id: string; supplier: string; is_primary: boolean; analysis: PriceChange }[];
  }>(t, "price_analysis", { product_id: productId, from, to });
}

/* ---------- formatting helpers ---------- */

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? iso + "T00:00:00" : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit", year: "numeric" });
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("he-IL", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function formatMoney(price: number, currency: string): string {
  const n = Number(price).toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${CURRENCY_SYMBOL[currency] ?? currency}${n}`;
}

export function pctText(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return "—";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toLocaleString("he-IL", { maximumFractionDigits: 1 })}%`;
}

export function todayIso(): string {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

export function shiftDays(iso: string, days: number): string {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
