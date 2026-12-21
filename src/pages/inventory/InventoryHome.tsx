import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import {
  COUNT_STATUS_LABEL,
  closeCount,
  createCount,
  exportData,
  fmtDate,
  fmtTime,
  listCounts,
  reopenCount,
  todayIso,
  type CountRow,
} from "../../lib/inventory";
import { exportSheets } from "../../lib/inventoryExport";
import { downloadXlsx } from "../../lib/xlsx";
import { allQueued } from "../../lib/inventoryStore";
import { InvHeader } from "./InvHeader";
import { useInventoryAccess } from "./useInventoryAccess";

/** Downloads the Excel for Hashavshevet. Warns first when there are unidentified barcodes (they are not in the first sheet). */
export async function downloadCountExcel(token: string, countId: string): Promise<string | null> {
  const d = await exportData(token, countId);
  const unknown = d.rows.filter((r) => !r.item_key);
  if (unknown.length) {
    const units = unknown.reduce((n, r) => n + Number(r.quantity), 0);
    const ok = window.confirm(
      `יש ${unknown.length} ברקודים לא מזוהים (${units} יחידות). הם לא ייכללו בגיליון "ספירה" שנקלט בחשבשבת, אלא בגיליון נפרד. להוריד בכל זאת?`,
    );
    if (!ok) return null;
  }
  downloadXlsx(`ספירת-מלאי-מחסן${d.count.warehouse}-${d.count.count_date}.xlsx`, exportSheets(d));
  return `הקובץ ירד. בחשבשבת: כללי ← ממשקים – יבוא נתוני מלאי ← יבוא ספירת מלאי. אחרי הקליטה מפיקים ידנית "עדכון בעקבות ספירה".`;
}

export default function InventoryHome() {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const access = useInventoryAccess();
  const navigate = useNavigate();
  const [counts, setCounts] = useState<CountRow[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState({ count_date: todayIso(), warehouse: 1, note: "" });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setCounts(await listCounts(token));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  if (access.loaded && access.countOnly) return <Navigate to="/inventory/count" replace />;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const close = (c: CountRow) =>
    run(async () => {
      const pending = (await allQueued()).filter((q) => q.countId === c.id).length;
      if (pending) throw new Error(`יש ${pending} שורות שממתינות לשליחה במכשיר הזה. חבר לרשת ופתח את מסך הספירה כדי לשלוח אותן, ורק אז סגור.`);
      if (!window.confirm("לסגור את הספירה? אחרי הסגירה אי אפשר לסרוק בה (אפשר לפתוח מחדש).")) return;
      await closeCount(token, c.id);
    });

  return (
    <>
      <InvHeader title="ספירת מלאי" />
      <div className="broadcast-page inv-page">
        {error && <div className="error-box">{error}</div>}
        {notice && <div className="notice-box">{notice}</div>}
        {access.loaded && !access.canCount && !access.canManage && <div className="error-box">אין לך הרשאה למודול ספירת המלאי</div>}

        {access.canManage && (
          <div className="inv-tools">
            <Link className="chip" to="/inventory/items">
              פריטים לבירור ולא פעילים
            </Link>
            <Link className="chip" to="/inventory/import">
              ייבוא קטלוג
            </Link>
            <Link className="chip" to="/inventory/scanner-test">
              בדיקת סורק
            </Link>
          </div>
        )}

        {access.canManage && (
          <form
            className="card inv-new"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const r = await createCount(token, form);
                setForm({ ...form, note: "" });
                setNotice("הספירה נפתחה.");
                navigate(`/inventory/review/${r.id}`);
              });
            }}
          >
            <h2 className="section-title">ספירה חדשה</h2>
            <div className="form-row">
              <div className="field">
                <label htmlFor="inv-date">תאריך</label>
                <input id="inv-date" type="date" value={form.count_date} onChange={(e) => setForm({ ...form, count_date: e.target.value })} required />
              </div>
              <div className="field">
                <label htmlFor="inv-wh">מחסן</label>
                <input id="inv-wh" type="number" min={1} value={form.warehouse} onChange={(e) => setForm({ ...form, warehouse: Number(e.target.value) || 1 })} />
              </div>
              <div className="field">
                <label htmlFor="inv-note">הערה</label>
                <input id="inv-note" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={500} />
              </div>
            </div>
            <button type="submit" className="btn inv-btn-auto" disabled={busy}>
              פתח ספירה
            </button>
          </form>
        )}

        <h2 className="section-title">{access.canManage ? "ספירות" : "ספירות פתוחות"}</h2>
        {counts && counts.length === 0 && <p className="muted">{access.canManage ? "אין ספירות עדיין." : "אין כרגע ספירה פתוחה. פנה למנהל."}</p>}
        <div className="inv-counts">
          {counts?.map((c) => (
            <div key={c.id} className="card inv-count-card">
              <div className="inv-count-head">
                <b>
                  {fmtDate(c.count_date)} · מחסן {c.warehouse}
                </b>
                <span className={`pill ${c.status === "open" ? "pill-ok" : "pill-neutral"}`}>{COUNT_STATUS_LABEL[c.status]}</span>
              </div>
              {c.note && <p className="muted">{c.note}</p>}
              <p className="muted">
                {c.lines} שורות · {c.zones_active} אזורים בספירה · {c.zones_done} הסתיימו
                {c.my_lines ? ` · ${c.my_lines} שלך` : ""}
              </p>
              {access.canManage && (
                <p className="muted">
                  נפתחה ע״י {c.created_by_name ?? "—"}
                  {c.closed_at ? ` · נסגרה ${fmtTime(c.closed_at)} ע״י ${c.closed_by_name ?? "—"}` : ""}
                  {c.exported_at ? ` · אקסל ירד ${fmtTime(c.exported_at)}` : ""}
                </p>
              )}
              <div className="inv-actions">
                {c.status === "open" && (
                  <Link className="btn btn-sm inv-btn-auto" to={`/inventory/count/${c.id}`}>
                    לספירה
                  </Link>
                )}
                {access.canManage && (
                  <>
                    <Link className="chip" to={`/inventory/review/${c.id}`}>
                      סיכום וטיפול
                    </Link>
                    <button type="button" className="chip" disabled={busy} onClick={() => void run(async () => setNotice((await downloadCountExcel(token, c.id)) ?? ""))}>
                      הורד אקסל לקליטה
                    </button>
                    {c.status === "open" && (
                      <button type="button" className="chip" disabled={busy} onClick={() => void close(c)}>
                        סגור ספירה
                      </button>
                    )}
                    {c.status === "closed" && (
                      <button type="button" className="chip" disabled={busy} onClick={() => void run(() => reopenCount(token, c.id))}>
                        פתח מחדש
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

/** /inventory/count without an id: straight into the only open count, or a short list. */
export function CountPicker() {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const [counts, setCounts] = useState<CountRow[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    listCounts(token)
      .then((c) => setCounts(c.filter((x) => x.status === "open")))
      .catch((e) => setError((e as Error).message));
  }, [token]);
  if (counts && counts.length === 1) return <Navigate to={`/inventory/count/${counts[0].id}`} replace />;
  return (
    <>
      <InvHeader title="ספירת מלאי" />
      <div className="inv-wrap">
        {error && <div className="error-box">{error}</div>}
        {counts && counts.length === 0 && <p className="notice-box">אין כרגע ספירה פתוחה. פנה למנהל.</p>}
        {counts?.map((c) => (
          <Link key={c.id} className="inv-btn inv-btn-block" to={`/inventory/count/${c.id}`}>
            {fmtDate(c.count_date)} · מחסן {c.warehouse}
            {c.note ? ` · ${c.note}` : ""}
          </Link>
        ))}
        <p className="inv-foot">
          <Link to="/inventory/scanner-test">בדיקת סורק</Link>
        </p>
      </div>
    </>
  );
}
