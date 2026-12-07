import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import { myPermissions } from "../../lib/permissions";
import TopBar from "../../components/TopBar";
import {
  CATEGORIES,
  type ProductDetail as Product,
  type ProductInput,
  applyTemplate,
  deleteProduct,
  formatDate,
  getProduct,
  removeCover,
  setArchived,
  summarize,
  uploadCover,
  upsertProduct,
  FILE_MAX_BYTES,
} from "../../lib/products";
import { CategoryIcon } from "./ProductsList";
import RouteSection from "./RouteSection";
import DocumentsSection from "./DocumentsSection";
import SuppliersSection from "./SuppliersSection";
import PricesSection from "./PricesSection";
import HistorySection from "./HistorySection";

type Tab = "overview" | "route" | "docs" | "suppliers" | "prices" | "history";

const TEMPLATE_CATEGORIES = ["מנועים", "שלטים", "משולב"];

export default function ProductDetail() {
  const { id = "" } = useParams();
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const isAdmin = session?.role === "admin";
  const navigate = useNavigate();

  const [canEdit, setCanEdit] = useState(isAdmin);
  const [p, setP] = useState<Product | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");

  useEffect(() => {
    if (isAdmin || !token) return;
    myPermissions(token)
      .then((keys) => setCanEdit(keys.includes("products.edit")))
      .catch(() => setCanEdit(false));
  }, [isAdmin, token]);

  async function load() {
    try {
      setP(await getProduct(token, id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת התיק");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const urls = p?.urls ?? {};
  const stepsDone = p?.route_steps.filter((s) => s.done).length ?? 0;

  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: "overview", label: "סקירה", show: true },
    { key: "route", label: `כרטיס מסלול${p?.route_steps.length ? ` (${stepsDone}/${p.route_steps.length})` : ""}`, show: true },
    { key: "docs", label: `מסמכים (${p?.documents.length ?? 0})`, show: true },
    { key: "suppliers", label: `ספקים (${p?.suppliers.length ?? 0})`, show: true },
    { key: "prices", label: "מחירים וניתוח", show: !!p?.can_see_prices },
    { key: "history", label: "היסטוריה", show: true },
  ];

  return (
    <>
      <TopBar>
        <span className="whoami-name">{session?.name}</span>
        <Link to="/products" className="btn-link">
          ↩ לכל התיקים
        </Link>
      </TopBar>
      <div className="broadcast-page">
        {error && <div className="error-box">{error}</div>}
        {!p ? (
          !error && <p className="muted">טוען...</p>
        ) : (
          <>
            <div className="pf-hero">
              <CoverImage p={p} url={p.cover_image_path ? urls[p.cover_image_path] : undefined} token={token} canEdit={canEdit} onChanged={load} />
              <div className="pf-hero-text">
                <div className="pf-hero-top">
                  {p.category && (
                    <span className="fleet-tag fleet-tag-off">
                      <CategoryIcon category={p.category} /> {p.category}
                    </span>
                  )}
                  {p.is_archived && <span className="fleet-tag fleet-tag-orange">בארכיון</span>}
                </div>
                <h1 className="page-title" style={{ margin: "0.3rem 0" }}>
                  {p.name}
                </h1>
                {p.sku && <div className="pf-sku mono">{p.sku}</div>}
                <p className="pf-hero-desc">{p.short_description || <span className="muted">אין תיאור מקוצר</span>}</p>
                <div className="fleet-days">
                  נוצר {formatDate(p.created_at)}
                  {p.created_by_name ? ` ע״י ${p.created_by_name}` : ""}
                  {p.updated_at ? ` · עודכן ${formatDate(p.updated_at)}` : ""}
                  {p.updated_by_name ? ` ע״י ${p.updated_by_name}` : ""}
                </div>
              </div>
            </div>

            <div className="tabs" role="tablist">
              {tabs
                .filter((t) => t.show)
                .map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.key}
                    className={`tab${tab === t.key ? " active" : ""}`}
                    onClick={() => setTab(t.key)}
                  >
                    {t.label}
                  </button>
                ))}
            </div>

            {tab === "overview" && (
              <Overview
                p={p}
                token={token}
                canEdit={canEdit}
                isAdmin={isAdmin}
                onChanged={load}
                onDeleted={() => navigate("/products")}
              />
            )}
            {tab === "route" && (
              <RouteSection
                p={p}
                token={token}
                canEdit={canEdit}
                hasTemplate={!!p.category && TEMPLATE_CATEGORIES.includes(p.category)}
                onApplyTemplate={async () => {
                  await applyTemplate(token, p.id);
                }}
                onChanged={load}
              />
            )}
            {tab === "docs" && <DocumentsSection p={p} token={token} canEdit={canEdit} isAdmin={isAdmin} onChanged={load} />}
            {tab === "suppliers" && <SuppliersSection p={p} token={token} canEdit={canEdit} isAdmin={isAdmin} onChanged={load} />}
            {tab === "prices" && p.can_see_prices && <PricesSection p={p} token={token} onChanged={load} />}
            {tab === "history" && <HistorySection p={p} />}
          </>
        )}
      </div>
    </>
  );
}

function CoverImage({
  p,
  url,
  token,
  canEdit,
  onChanged,
}: {
  p: Product;
  url?: string;
  token: string;
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    if (file.size > FILE_MAX_BYTES) {
      setError("התמונה גדולה מ-8MB");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await uploadCover(token, p.id, file);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "העלאת התמונה נכשלה");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="pf-cover">
      {url ? (
        <a href={url} target="_blank" rel="noreferrer">
          <img src={url} alt={p.name} />
        </a>
      ) : (
        <div className="pf-card-placeholder pf-cover-empty">
          <CategoryIcon category={p.category} />
        </div>
      )}
      {canEdit && (
        <div className="pf-cover-actions">
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
          <button type="button" className="btn-link" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? "מעלה..." : url ? "החלפת תמונה" : "+ תמונת מוצר"}
          </button>
          {url && !busy && (
            <button
              type="button"
              className="btn-link btn-link-danger"
              onClick={async () => {
                if (!confirm("להסיר את תמונת החזית?")) return;
                await removeCover(token, p.id);
                await onChanged();
              }}
            >
              הסרה
            </button>
          )}
        </div>
      )}
      {error && <div className="error-box">{error}</div>}
    </div>
  );
}

function Overview({
  p,
  token,
  canEdit,
  isAdmin,
  onChanged,
  onDeleted,
}: {
  p: Product;
  token: string;
  canEdit: boolean;
  isAdmin: boolean;
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ProductInput>(() => toInput(p));
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing) setDraft(toInput(p));
  }, [p, editing]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await upsertProduct(token, { ...draft, id: p.id });
      await onChanged();
      setEditing(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "השמירה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  async function makeSummary() {
    setAiBusy(true);
    setError(null);
    try {
      const r = await summarize(token, draft.name, draft.long_description);
      setDraft((d) => ({ ...d, short_description: r.summary }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "יצירת התקציר נכשלה");
    } finally {
      setAiBusy(false);
    }
  }

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    const set = (k: keyof ProductInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setDraft((d) => ({ ...d, [k]: e.target.value }));
    return (
      <form onSubmit={save} className="pf-panel">
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label htmlFor="pe-name">שם המוצר *</label>
          <input id="pe-name" value={draft.name} onChange={set("name")} required />
        </div>
        <div className="form-row">
          <div className="field">
            <label htmlFor="pe-sku">מק״ט יצרן (Item No.)</label>
            <input id="pe-sku" value={draft.sku} onChange={set("sku")} dir="ltr" />
          </div>
          <div className="field">
            <label htmlFor="pe-cat">קטגוריה</label>
            <select id="pe-cat" value={draft.category} onChange={set("category")}>
              <option value="">— ללא —</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="pe-long">פירוט מלא</label>
          <textarea id="pe-long" rows={8} value={draft.long_description} onChange={set("long_description")} />
        </div>
        <div className="field">
          <label htmlFor="pe-short" className="pf-label-row">
            <span>תיאור מקוצר (מוצג בכרטיסייה)</span>
            <button
              type="button"
              className="btn-link"
              disabled={aiBusy || draft.long_description.trim().length < 20}
              onClick={makeSummary}
              title="טיוטה מהפירוט המלא — אפשר לערוך לפני השמירה"
            >
              {aiBusy ? "מכין תקציר..." : "✨ צור תקציר מהפירוט"}
            </button>
          </label>
          <textarea id="pe-short" rows={2} maxLength={300} value={draft.short_description} onChange={set("short_description")} />
          <span className="fleet-days">{draft.short_description.length}/300 · התקציר הוא טיוטה — כדאי לקרוא לפני שמירה</span>
        </div>
        <div className="field">
          <label htmlFor="pe-notes">הערות</label>
          <textarea id="pe-notes" rows={3} value={draft.notes} onChange={set("notes")} />
        </div>
        <div className="pf-actions">
          <button type="submit" className="btn btn-sm" style={{ width: "auto" }} disabled={busy || !draft.name.trim()}>
            {busy ? "שומר..." : "שמירה"}
          </button>
          <button type="button" className="btn-link" onClick={() => setEditing(false)}>
            ביטול
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="pf-panel">
      {error && <div className="error-box">{error}</div>}
      <h2 className="section-title">פירוט</h2>
      {p.long_description ? <p className="pf-longtext">{p.long_description}</p> : <p className="muted">אין פירוט עדיין.</p>}
      {p.notes && (
        <>
          <h2 className="section-title">הערות</h2>
          <p className="pf-longtext">{p.notes}</p>
        </>
      )}
      {p.specs && Object.keys(p.specs).length > 0 && (
        <>
          <h2 className="section-title">מפרט</h2>
          <dl className="pf-specs">
            {Object.entries(p.specs).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{String(v)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {canEdit && (
        <div className="pf-actions" style={{ marginTop: "1.5rem" }}>
          <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => setEditing(true)}>
            ✏️ עריכת פרטי המוצר
          </button>
          <button
            type="button"
            className="btn-link"
            disabled={busy}
            onClick={() =>
              run(async () => {
                if (!p.is_archived && !confirm("להעביר את התיק לארכיון? אפשר להחזיר אותו בכל עת.")) return;
                await setArchived(token, p.id, !p.is_archived);
                await onChanged();
              })
            }
          >
            {p.is_archived ? "החזרה מהארכיון" : "העברה לארכיון"}
          </button>
          {isAdmin && (
            <button
              type="button"
              className="btn-link btn-link-danger"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  if (!confirm(`למחוק לצמיתות את התיק "${p.name}" כולל השלבים, רשימת המסמכים, הספקים וההיסטוריה שלו? אי אפשר לבטל.`)) return;
                  await deleteProduct(token, p.id);
                  onDeleted();
                })
              }
            >
              מחיקת התיק
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function toInput(p: Product): ProductInput {
  return {
    name: p.name,
    sku: p.sku ?? "",
    category: p.category ?? "",
    short_description: p.short_description ?? "",
    long_description: p.long_description ?? "",
    notes: p.notes ?? "",
  };
}
