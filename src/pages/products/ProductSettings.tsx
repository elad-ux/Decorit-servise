import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import TopBar from "../../components/TopBar";
import { type CategoryDef, type DocTypeDef, addCategory, addDocType, updateCategory, updateDocType } from "../../lib/products";
import { useLookups } from "./lookups";

/** Admin-only management of the product-file categories (with their route templates) and document types. */
export default function ProductSettings() {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const isAdmin = session?.role === "admin";
  const { lookups, reload } = useLookups(token);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await reload();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <TopBar>
        <span className="whoami-name">{session?.name}</span>
        <Link to="/products" className="btn-link">
          ↩ לתיקי המוצר
        </Link>
      </TopBar>
      <div className="broadcast-page">
        <h1 className="page-title">קטגוריות וסוגי מסמכים</h1>
        <p className="page-subtitle">הרשימות שמופיעות בתיקי המוצר. ערך שמוסתר לא יופיע לבחירה, אבל תיקים ומסמכים שכבר משתמשים בו לא משתנים.</p>
        {!isAdmin ? (
          <div className="error-box">המסך הזה זמין רק למנהל מערכת.</div>
        ) : !lookups ? (
          <p className="muted">טוען...</p>
        ) : (
          <>
            {error && <div className="error-box">{error}</div>}

            <div className="pf-panel" style={{ marginBottom: "1.25rem" }}>
              <div className="broadcast-header">
                <h2 className="section-title" style={{ margin: 0 }}>
                  קטגוריות
                </h2>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ width: "auto" }}
                  disabled={busy}
                  onClick={() => {
                    const name = prompt("שם הקטגוריה החדשה")?.trim();
                    if (name) void run(() => addCategory(token, name));
                  }}
                >
                  + קטגוריה
                </button>
              </div>
              <div className="pf-settings-list">
                {lookups.categories.map((c) => (
                  <CategoryRow key={c.id} c={c} busy={busy} run={run} token={token} />
                ))}
              </div>
            </div>

            <div className="pf-panel">
              <div className="broadcast-header">
                <h2 className="section-title" style={{ margin: 0 }}>
                  סוגי מסמכים
                </h2>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ width: "auto" }}
                  disabled={busy}
                  onClick={() => {
                    const label = prompt("שם סוג המסמך החדש")?.trim();
                    if (label) void run(() => addDocType(token, label));
                  }}
                >
                  + סוג מסמך
                </button>
              </div>
              <p className="fleet-days">🔒 סוג מסמך רגיש — קבצים מהסוג הזה גלויים רק למנהל מערכת (כמו חשבוניות והצעות מחיר).</p>
              <div className="pf-settings-list">
                {lookups.doc_types.map((d) => (
                  <DocTypeRow key={d.key} d={d} busy={busy} run={run} token={token} />
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}

type Run = (fn: () => Promise<unknown>) => Promise<boolean>;

function CategoryRow({ c, busy, run, token }: { c: CategoryDef; busy: boolean; run: Run; token: string }) {
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState(c.route_template.join("\n"));
  return (
    <div className={`pf-settings-row${c.is_active ? "" : " pf-settings-off"}`}>
      <div className="pf-settings-head">
        <span className="fleet-title">{c.name}</span>
        {!c.is_active && <span className="fleet-tag fleet-tag-off">מוסתרת</span>}
        <span className="fleet-days">
          {c.product_count} תיקים · {c.route_template.length ? `תבנית ${c.route_template.length} שלבים` : "בלי תבנית שלבים"}
        </span>
        <span className="pf-step-actions">
          <button
            type="button"
            className="btn-link"
            disabled={busy}
            onClick={() => {
              const name = prompt("שם הקטגוריה", c.name)?.trim();
              if (name && name !== c.name) void run(() => updateCategory(token, c.id, { name }));
            }}
          >
            ✏️ שם
          </button>
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              setSteps(c.route_template.join("\n"));
              setOpen((o) => !o);
            }}
          >
            {open ? "סגירה" : "תבנית שלבים"}
          </button>
          <button type="button" className="btn-link" disabled={busy} onClick={() => void run(() => updateCategory(token, c.id, { is_active: !c.is_active }))}>
            {c.is_active ? "הסתרה" : "החזרה"}
          </button>
        </span>
      </div>
      {open && (
        <div className="field" style={{ marginTop: "0.5rem" }}>
          <label>שלבי כרטיס המסלול — שלב בכל שורה. נטען אוטומטית לתיק חדש בקטגוריה הזו.</label>
          <textarea rows={Math.max(4, steps.split("\n").length + 1)} value={steps} onChange={(e) => setSteps(e.target.value)} />
          <div className="pf-actions" style={{ marginTop: "0.5rem" }}>
            <button
              type="button"
              className="btn btn-sm"
              style={{ width: "auto" }}
              disabled={busy}
              onClick={async () => {
                const list = steps
                  .split("\n")
                  .map((x) => x.trim())
                  .filter(Boolean);
                if (await run(() => updateCategory(token, c.id, { route_template: list }))) setOpen(false);
              }}
            >
              שמירת תבנית
            </button>
            <span className="fleet-days">שינוי התבנית לא משנה תיקים קיימים — בתיק קיים אפשר ללחוץ ״טעינת תבנית שלבים״.</span>
          </div>
        </div>
      )}
    </div>
  );
}

function DocTypeRow({ d, busy, run, token }: { d: DocTypeDef; busy: boolean; run: Run; token: string }) {
  return (
    <div className={`pf-settings-row${d.is_active ? "" : " pf-settings-off"}`}>
      <div className="pf-settings-head">
        <span className="fleet-title">{d.label}</span>
        {d.sensitive && <span className="fleet-tag fleet-tag-orange">🔒 רגיש</span>}
        {!d.is_active && <span className="fleet-tag fleet-tag-off">מוסתר</span>}
        <span className="fleet-days">{d.doc_count} קבצים</span>
        <span className="pf-step-actions">
          <button
            type="button"
            className="btn-link"
            disabled={busy}
            onClick={() => {
              const label = prompt("שם סוג המסמך", d.label)?.trim();
              if (label && label !== d.label) void run(() => updateDocType(token, d.key, { label }));
            }}
          >
            ✏️ שם
          </button>
          <button
            type="button"
            className="btn-link"
            disabled={busy}
            onClick={() => {
              if (!d.sensitive && d.doc_count > 0 && !confirm(`לסמן "${d.label}" כרגיש? ${d.doc_count} הקבצים הקיימים מהסוג הזה יוסתרו מכל מי שאינו מנהל מערכת.`)) return;
              if (d.sensitive && !confirm(`לבטל את הסימון הרגיש? קבצים חדשים מהסוג הזה יהיו גלויים לכל מי שרואה את התיק. קבצים קיימים נשארים מוסתרים — אפשר לפתוח כל אחד בנפרד עם 🔓.`)) return;
              void run(() => updateDocType(token, d.key, { sensitive: !d.sensitive }));
            }}
          >
            {d.sensitive ? "🔓 ביטול רגיש" : "🔒 סימון כרגיש"}
          </button>
          <button type="button" className="btn-link" disabled={busy} onClick={() => void run(() => updateDocType(token, d.key, { is_active: !d.is_active }))}>
            {d.is_active ? "הסתרה" : "החזרה"}
          </button>
        </span>
      </div>
    </div>
  );
}
