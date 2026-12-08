import { useState } from "react";
import { type ActivityEntry, type ProductDetail, formatDate, formatDateTime, formatMoney } from "../../lib/products";

const ACTION_LABEL: Record<string, string> = {
  product_created: "יצר/ה את התיק",
  product_updated: "עדכן/ה פרטי מוצר",
  product_archived: "העביר/ה לארכיון",
  product_restored: "החזיר/ה מהארכיון",
  product_deleted: "מחק/ה את התיק",
  route_template_applied: "טען/ה תבנית שלבים",
  route_step_added: "הוסיף/ה שלב",
  route_step_done: "סימן/ה שלב כהושלם",
  route_step_undone: "ביטל/ה סימון שלב",
  route_step_renamed: "שינה/תה שם שלב",
  route_step_deleted: "מחק/ה שלב",
  document_added: "הוסיף/ה מסמך",
  document_updated: "עדכן/ה מסמך",
  document_deleted: "מחק/ה מסמך",
  cover_changed: "עדכן/ה תמונת חזית",
  cover_removed: "הסיר/ה תמונת חזית",
  supplier_linked: "קישר/ה ספק",
  supplier_unlinked: "הסיר/ה ספק",
  price_added: "רשם/ה מחיר",
  price_deleted: "מחק/ה מחיר",
};

const FIELD_LABEL: Record<string, string> = {
  name: "שם",
  sku: "מק״ט",
  category: "קטגוריה",
  short_description: "תיאור מקוצר",
  long_description: "פירוט",
  notes: "הערות",
  specs: "מפרט",
};

const ICON: Record<string, string> = {
  product: "📦",
  route: "☑️",
  document: "📎",
  cover: "🖼",
  supplier: "🏭",
  price: "💲",
};

function short(v: unknown): string {
  if (v === null || v === undefined || v === "") return "(ריק)";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 80 ? s.slice(0, 80) + "…" : s;
}

function describe(a: ActivityEntry, docLabel: (k: string) => string): string[] {
  const d = a.details ?? {};
  const s = (k: string) => (d[k] === null || d[k] === undefined ? "" : String(d[k]));
  switch (a.action) {
    case "product_updated":
      return Object.entries(d).map(([k, v]) => {
        const c = v as { from: unknown; to: unknown };
        return `${FIELD_LABEL[k] ?? k}: ${short(c?.from)} ← ${short(c?.to)}`;
      });
    case "product_created":
      return [[s("name"), s("sku"), s("category")].filter(Boolean).join(" · ")];
    case "route_template_applied":
      return [`קטגוריה ${s("category")}${d.steps ? ` · ${s("steps")} שלבים` : ""}`];
    case "route_step_added":
    case "route_step_done":
    case "route_step_undone":
    case "route_step_renamed":
    case "route_step_deleted":
      return [s("title")];
    case "document_added":
    case "document_deleted":
      return [`${s("title")}${d.doc_type ? ` (${docLabel(s("doc_type"))})` : ""}`];
    case "document_updated":
      return [s("old_title") && s("old_title") !== s("title") ? `${s("old_title")} ← ${s("title")}` : s("title")];
    case "cover_changed":
      return d.file ? [s("file")] : [];
    case "supplier_linked":
      return [`${s("supplier")}${d.supplier_item_no ? ` · מק״ט ${s("supplier_item_no")}` : ""}${d.is_primary ? " · עיקרי" : ""}`];
    case "supplier_unlinked":
      return [s("supplier")];
    case "price_added":
    case "price_deleted":
      return [`${s("supplier")} · ${d.price !== undefined ? formatMoney(Number(d.price), s("currency")) : ""}${d.valid_from ? ` · מ-${formatDate(s("valid_from"))}` : ""}`];
    default:
      return [];
  }
}

export default function HistorySection({ p, docLabel }: { p: ProductDetail; docLabel: (k: string) => string }) {
  const [kind, setKind] = useState("");
  const kinds = Array.from(new Set(p.activity.map((a) => a.action.split("_")[0])));
  const rows = kind ? p.activity.filter((a) => a.action.startsWith(kind)) : p.activity;
  return (
    <div className="pf-panel">
      {kinds.length > 1 && (
        <div className="chip-row" style={{ marginBottom: "0.75rem" }}>
          <button type="button" className={`chip chip-sm${kind === "" ? " chip-selected" : ""}`} onClick={() => setKind("")}>
            הכל
          </button>
          {kinds.map((k) => (
            <button key={k} type="button" className={`chip chip-sm${kind === k ? " chip-selected" : ""}`} onClick={() => setKind(k)}>
              {ICON[k] ?? "•"} {{ product: "פרטים", route: "מסלול", document: "מסמכים", cover: "תמונה", supplier: "ספקים", price: "מחירים" }[k] ?? k}
            </button>
          ))}
        </div>
      )}
      {rows.length === 0 && <p className="muted">אין עדיין פעולות רשומות.</p>}
      <ul className="pf-timeline">
        {rows.map((a) => (
          <li key={a.id}>
            <span className="pf-timeline-icon">{ICON[a.action.split("_")[0]] ?? "•"}</span>
            <div>
              <div>
                <strong>{a.actor_name || "מערכת"}</strong> {ACTION_LABEL[a.action] ?? a.action}
                {a.sensitive && <span className="fleet-days"> · 🔒</span>}
              </div>
              {describe(a, docLabel).map((line, i) => (
                <div key={i} className="fleet-days pf-timeline-detail">
                  {line}
                </div>
              ))}
              <div className="fleet-days">{formatDateTime(a.created_at)}</div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
