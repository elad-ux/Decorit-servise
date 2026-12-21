import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../lib/auth";
import { editItem, fmtTime, searchItems, type ItemRow } from "../../lib/inventory";
import { STATUS_LABEL } from "../../lib/inventoryMatch";
import Modal from "../../components/Modal";
import { InvHeader } from "./InvHeader";

const suggestName = (r: ItemRow) => [r.model, r.color, r.size].filter(Boolean).join(" ");

/**
 * Items under review (sort group 9999) and inactive items: a name of our own
 * and a status override, kept in Decorit only. A catalog import never
 * overwrites them, and the Excel for Hashavshevet keeps the original name.
 */
export default function Items() {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("nonactive");
  const [rows, setRows] = useState<ItemRow[]>([]);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ key: string; name: string; status: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (off = 0) => {
      try {
        const r = await searchItems(token, { q: q.trim() || undefined, status, limit: 100, offset: off });
        setRows(off ? (prev) => [...prev, ...r] : r);
        setOffset(off);
        setError("");
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [token, q, status],
  );
  useEffect(() => {
    const t = setTimeout(() => void load(0), 250);
    return () => clearTimeout(t);
  }, [load]);

  const save = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      await editItem(token, { item_key: editing.key, custom_name: editing.name.trim() || null, status_override: editing.status || null });
      setEditing(null);
      await load(0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <InvHeader title="פריטים לבירור ולא פעילים" />
      <div className="broadcast-page inv-page">
        <p className="notice-box">
          השם והמצב שנקבעים כאן נשמרים רק במערכת דקורית ולא בחשבשבת. הסופר רואה את השם החדש; באקסל לקליטה נשאר השם המקורי, והזיהוי הוא לפי מפתח הפריט.
          ייבוא קטלוג חדש לא דורס אותם. מתן שם לבדו לא הופך פריט לפעיל.
        </p>
        {error && <div className="error-box">{error}</div>}
        <div className="form-row">
          <div className="field">
            <label htmlFor="it-q">חיפוש</label>
            <input id="it-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="מפתח, שם, ברקוד, דגם, צבע" />
          </div>
          <div className="field">
            <label htmlFor="it-s">מצב</label>
            <select id="it-s" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="nonactive">לבירור ולא פעילים</option>
              <option value="review">לבירור</option>
              <option value="inactive">לא פעיל</option>
              <option value="active">פעיל</option>
              <option value="all">הכול</option>
            </select>
          </div>
        </div>
        <p className="muted">פריטים שנסרקו בספירה מופיעים ראשונים.</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>מפתח</th>
                <th>שם</th>
                <th>ברקוד</th>
                <th>דגם / צבע / מידה</th>
                <th>מצב</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.item_key}>
                  <td className="mono">{r.item_key}</td>
                  <td>
                    {r.custom_name ? (
                      <>
                        <b>{r.custom_name}</b>
                        <div className="muted">בחשבשבת: {r.item_name ?? "—"}</div>
                      </>
                    ) : (
                      r.item_name ?? <span className="muted">ללא שם</span>
                    )}
                    {r.scanned && <span className="inv-chip-warn">נסרק</span>}
                  </td>
                  <td className="mono">{r.barcode}</td>
                  <td>{[r.model, r.color, r.size].filter(Boolean).join(" · ")}</td>
                  <td>
                    {STATUS_LABEL[r.status]}
                    {r.status_override && <div className="muted">נקבע ידנית (בחשבשבת: {STATUS_LABEL[r.item_status]})</div>}
                    {!r.status_override && r.status_reason && <div className="muted">{r.status_reason}</div>}
                    {r.edited_at && (
                      <div className="muted">
                        נערך {fmtTime(r.edited_at)} ע״י {r.edited_by_name ?? "—"}
                      </div>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => setEditing({ key: r.item_key, name: r.custom_name ?? "", status: r.status_override ?? "" })}
                    >
                      ערוך
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length > 0 && rows.length % 100 === 0 && (
          <button type="button" className="btn-link" onClick={() => void load(offset + 100)}>
            הצג עוד
          </button>
        )}
      </div>

      {editing &&
        (() => {
          const r = rows.find((x) => x.item_key === editing.key)!;
          const suggestion = suggestName(r);
          return (
            <Modal title={`פריט ${r.item_key}`} onClose={() => setEditing(null)}>
                  <p className="muted">
                    בחשבשבת: {r.item_name ?? "ללא שם"} · ברקוד {r.barcode ?? "—"} · {[r.model, r.color, r.size].filter(Boolean).join(" · ") || "אין דגם/צבע/מידה"}
                  </p>
                  <div className="field">
                    <label htmlFor="ed-name">שם בדקורית</label>
                    <input id="ed-name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} maxLength={200} />
                  </div>
                  {suggestion && !editing.name && (
                    <button type="button" className="btn-link" onClick={() => setEditing({ ...editing, name: suggestion })}>
                      הצעה: {suggestion}
                    </button>
                  )}
                  {r.custom_name && (
                    <button type="button" className="btn-link" onClick={() => setEditing({ ...editing, name: "" })}>
                      חזרה לשם המקורי
                    </button>
                  )}
                  <div className="field">
                    <label htmlFor="ed-status">מצב</label>
                    <select id="ed-status" value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
                      <option value="">לפי חשבשבת ({STATUS_LABEL[r.item_status]})</option>
                      <option value="active">פעיל</option>
                      <option value="review">לבירור</option>
                      <option value="inactive">לא פעיל</option>
                    </select>
                  </div>
                  <p className="muted">השינוי נשמר בדקורית בלבד ולא בחשבשבת.</p>
                  <div className="button-row">
                    <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
                      שמור
                    </button>
                  </div>
            </Modal>
          );
        })()}
    </>
  );
}
