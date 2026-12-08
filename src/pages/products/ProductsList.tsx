import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import { myPermissions } from "../../lib/permissions";
import TopBar from "../../components/TopBar";
import Modal from "../../components/Modal";
import { CategorySelect, useLookups } from "./lookups";
import {
  type ProductListItem,
  formatDate,
  formatMoney,
  listProducts,
  pctText,
  upsertProduct,
  PRICE_UNITS,
} from "../../lib/products";

type StatusFilter = "all" | "done" | "progress" | "not_started" | "no_route" | "no_docs";
type SortKey = "updated" | "name" | "created" | "progress" | "price_change";

const STATUS_LABEL: Record<StatusFilter, string> = {
  all: "כל הסטטוסים",
  done: "מסלול הושלם",
  progress: "בתהליך",
  not_started: "לא התחיל",
  no_route: "בלי כרטיס מסלול",
  no_docs: "בלי מסמכים",
};

const PREFS_KEY = "decorit_products_list_prefs";

function loadPrefs(): Partial<{ category: string; supplier: string; status: StatusFilter; sort: SortKey; archived: boolean }> {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
  } catch {
    return {};
  }
}

export function stepsState(p: { steps_total: number; steps_done: number }): "none" | "done" | "progress" | "not_started" {
  if (!p.steps_total) return "none";
  if (p.steps_done >= p.steps_total) return "done";
  return p.steps_done > 0 ? "progress" : "not_started";
}

export function CategoryIcon({ category }: { category: string | null }) {
  const icon = category === "מנועים" ? "⚙️" : category === "שלטים" ? "📡" : category === "משולב" ? "🔌" : category === "שטיחים" ? "🧶" : "📦";
  return <span aria-hidden="true">{icon}</span>;
}

export default function ProductsList() {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const isAdmin = session?.role === "admin";
  const navigate = useNavigate();
  const prefs = useMemo(loadPrefs, []);

  const [canEdit, setCanEdit] = useState(isAdmin);
  const [items, setItems] = useState<ProductListItem[] | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(prefs.category ?? "");
  const [supplier, setSupplier] = useState(prefs.supplier ?? "");
  const [status, setStatus] = useState<StatusFilter>(prefs.status ?? "all");
  const [sort, setSort] = useState<SortKey>(prefs.sort ?? "updated");
  const [showArchived, setShowArchived] = useState(prefs.archived ?? false);
  const [creating, setCreating] = useState(false);
  const { lookups } = useLookups(token);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ category, supplier, status, sort, archived: showArchived }));
    } catch {
      /* storage unavailable — filters just won't be remembered */
    }
  }, [category, supplier, status, sort, showArchived]);

  useEffect(() => {
    if (isAdmin || !token) return;
    myPermissions(token)
      .then((keys) => setCanEdit(keys.includes("products.edit")))
      .catch(() => setCanEdit(false));
  }, [isAdmin, token]);

  async function load() {
    setError(null);
    try {
      const r = await listProducts(token);
      setItems(r.products);
      setUrls(r.urls ?? {});
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת התיקים");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const supplierNames = useMemo(() => {
    const s = new Set<string>();
    for (const p of items ?? []) for (const x of p.suppliers) s.add(x.name);
    return Array.from(s).sort((a, b) => a.localeCompare(b, "he"));
  }, [items]);

  const rows = useMemo(() => {
    if (!items) return [];
    const q = search.trim().toLowerCase();
    const list = items.filter((p) => {
      if (!showArchived && p.is_archived) return false;
      if (showArchived && !p.is_archived) return false;
      if (category && p.category !== category) return false;
      if (supplier && !p.suppliers.some((s) => s.name === supplier)) return false;
      const st = stepsState(p);
      if (status === "done" && st !== "done") return false;
      if (status === "progress" && st !== "progress") return false;
      if (status === "not_started" && st !== "not_started") return false;
      if (status === "no_route" && st !== "none") return false;
      if (status === "no_docs" && p.doc_count > 0) return false;
      if (!q) return true;
      return [p.name, p.sku, p.short_description, p.category, ...p.suppliers.map((s) => s.name)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
    const progress = (p: ProductListItem) => (p.steps_total ? p.steps_done / p.steps_total : -1);
    const change = (p: ProductListItem) => p.price?.trend_12m?.change_pct ?? -1e9;
    list.sort((a, b) => {
      switch (sort) {
        case "name":
          return a.name.localeCompare(b.name, "he");
        case "created":
          return b.created_at.localeCompare(a.created_at);
        case "progress":
          return progress(b) - progress(a);
        case "price_change":
          return change(b) - change(a);
        default:
          return (b.updated_at || "").localeCompare(a.updated_at || "");
      }
    });
    return list;
  }, [items, search, category, supplier, status, sort, showArchived]);

  const archivedCount = items?.filter((p) => p.is_archived).length ?? 0;

  return (
    <>
      <TopBar>
        <span className="whoami-name">{session?.name}</span>
        <Link to="/" className="btn-link">
          ↩ חזרה לתפריט
        </Link>
      </TopBar>
      <div className="broadcast-page">
        <div className="broadcast-header">
          <h1 className="page-title">תיקי מוצר</h1>
          <div className="pf-actions">
            {isAdmin && (
              <Link to="/products/settings" className="btn-link">
                ⚙️ קטגוריות וסוגי מסמכים
              </Link>
            )}
            {canEdit && (
              <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => setCreating(true)}>
                + תיק חדש
              </button>
            )}
          </div>
        </div>
        <p className="page-subtitle">מפרט, מסמכים, ספקים וכרטיס מסלול רגולטורי לכל מוצר מיובא</p>

        {error && <div className="error-box">{error}</div>}

        <div className="toolbar pf-toolbar">
          <input
            className="input-inline pf-search"
            placeholder="חיפוש לפי שם, מק״ט, תיאור או ספק..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select className="input-inline" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="קטגוריה">
            <option value="">כל הקטגוריות</option>
            {(lookups?.categories ?? [])
              .filter((c) => c.is_active || c.product_count > 0)
              .map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
          </select>
          <select className="input-inline" value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label="ספק">
            <option value="">כל הספקים</option>
            {supplierNames.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select className="input-inline" value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)} aria-label="סטטוס">
            {(Object.keys(STATUS_LABEL) as StatusFilter[]).map((k) => (
              <option key={k} value={k}>
                {STATUS_LABEL[k]}
              </option>
            ))}
          </select>
          <select className="input-inline" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="מיון">
            <option value="updated">מיון: עודכן לאחרונה</option>
            <option value="name">מיון: שם</option>
            <option value="created">מיון: נוצר לאחרונה</option>
            <option value="progress">מיון: התקדמות מסלול</option>
            {isAdmin && <option value="price_change">מיון: שינוי מחיר (12 ח׳)</option>}
          </select>
          <label className="pf-check">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            ארכיון{archivedCount ? ` (${archivedCount})` : ""}
          </label>
        </div>

        {!items && !error ? (
          <p className="muted">טוען...</p>
        ) : (
          <>
            <p className="muted" style={{ margin: "0 0 0.75rem" }}>
              {rows.length} תיקים
            </p>
            <div className="pf-grid">
              {rows.map((p) => (
                <ProductCard key={p.id} p={p} imageUrl={p.cover_image_path ? urls[p.cover_image_path] : undefined} isAdmin={isAdmin} />
              ))}
            </div>
            {rows.length === 0 && (
              <p className="muted">{items && items.length === 0 ? "עדיין אין תיקים. לחצו על ״תיק חדש״ כדי להתחיל." : "אין תיקים שמתאימים לסינון."}</p>
            )}
          </>
        )}
      </div>

      {creating && (
        <NewProductModal
          token={token}
          onClose={() => setCreating(false)}
          onCreated={(id) => navigate(`/products/${id}`)}
        />
      )}
    </>
  );
}

function ProductCard({ p, imageUrl, isAdmin }: { p: ProductListItem; imageUrl?: string; isAdmin: boolean }) {
  const st = stepsState(p);
  const primary = p.suppliers.find((s) => s.is_primary) ?? p.suppliers[0];
  const trend = p.price?.trend_12m;
  return (
    <Link to={`/products/${p.id}`} className={`pf-card${p.is_archived ? " pf-card-archived" : ""}`}>
      <div className="pf-card-img">
        {imageUrl ? (
          <img src={imageUrl} alt={p.name} loading="lazy" />
        ) : (
          <div className="pf-card-placeholder">
            <CategoryIcon category={p.category} />
          </div>
        )}
        {p.category && <span className="pf-card-cat">{p.category}</span>}
      </div>
      <div className="pf-card-body">
        <div className="pf-card-name">{p.name}</div>
        {p.sku && <div className="pf-sku mono">{p.sku}</div>}
        <p className="pf-card-desc">{p.short_description || <span className="muted">אין תיאור מקוצר</span>}</p>
        <div className="pf-card-meta">
          {st !== "none" ? (
            <span className={`pf-progress pf-progress-${st}`} title="כרטיס מסלול">
              <span className="pf-progress-bar" style={{ width: `${Math.round((p.steps_done / p.steps_total) * 100)}%` }} />
              <span className="pf-progress-text">
                {st === "done" ? "✓ " : ""}
                {p.steps_done}/{p.steps_total}
              </span>
            </span>
          ) : (
            <span className="fleet-tag fleet-tag-off">אין מסלול</span>
          )}
          <span className="fleet-days">📎 {p.doc_count}</span>
          {primary && <span className="fleet-days">🏭 {primary.name}{p.suppliers.length > 1 ? ` +${p.suppliers.length - 1}` : ""}</span>}
        </div>
        {isAdmin && p.price && (
          <div className="pf-card-price">
            <span>
              {formatMoney(p.price.price, p.price.currency)} {PRICE_UNITS[p.price.price_unit] ?? ""}
              {p.price.incoterm ? ` · ${p.price.incoterm}` : ""}
            </span>
            {trend?.status === "ok" && trend.change_pct !== null && trend.change_pct !== undefined && (
              <span
                className={`pf-trend ${trend.change_pct > 0 ? "pf-trend-up" : trend.change_pct < 0 ? "pf-trend-down" : ""}`}
                title="שינוי ב-12 החודשים האחרונים"
              >
                {trend.change_pct > 0 ? "▲" : trend.change_pct < 0 ? "▼" : "■"} {pctText(trend.change_pct)}
              </span>
            )}
          </div>
        )}
        <div className="pf-card-updated">עודכן {formatDate(p.updated_at)}</div>
      </div>
    </Link>
  );
}

function NewProductModal({ token, onClose, onCreated }: { token: string; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [sku, setSku] = useState("");
  const [category, setCategory] = useState<string>("");
  const [shortDesc, setShortDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await upsertProduct(token, {
        name,
        sku,
        category,
        short_description: shortDesc,
        long_description: "",
        notes: "",
      });
      onCreated(r.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "יצירת התיק נכשלה");
      setBusy(false);
    }
  }

  return (
    <Modal title="תיק מוצר חדש" onClose={onClose}>
      <form onSubmit={save}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label htmlFor="np-name">שם המוצר *</label>
          <input id="np-name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </div>
        <div className="form-row">
          <div className="field">
            <label htmlFor="np-sku">מק״ט יצרן (Item No.)</label>
            <input id="np-sku" value={sku} onChange={(e) => setSku(e.target.value)} dir="ltr" />
          </div>
          <div className="field">
            <label htmlFor="np-cat">קטגוריה</label>
            <CategorySelect id="np-cat" token={token} value={category} onChange={setCategory} canAdd />
          </div>
        </div>
        <div className="field">
          <label htmlFor="np-short">תיאור מקוצר</label>
          <textarea id="np-short" rows={2} maxLength={300} value={shortDesc} onChange={(e) => setShortDesc(e.target.value)} />
        </div>
        <p className="muted">
          לקטגוריה שיש לה תבנית שלבים (למשל מנועים / שלטים / משולב) נוצר אוטומטית כרטיס מסלול. תמונה, פירוט ארוך, מסמכים וספקים מוסיפים בתוך התיק.
        </p>
        <button type="submit" className="btn" disabled={busy || !name.trim()}>
          {busy ? "יוצר..." : "צור תיק"}
        </button>
      </form>
    </Modal>
  );
}
