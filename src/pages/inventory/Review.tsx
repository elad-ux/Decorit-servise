import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import Modal from "../../components/Modal";
import {
  COUNT_STATUS_LABEL,
  assignBarcode,
  closeCount,
  countSummary,
  fmtDate,
  fmtQty,
  fmtTime,
  releaseZone,
  reopenCount,
  searchItems,
  setZoneItem,
  type CountSummary,
  type ItemRow,
} from "../../lib/inventory";
import { STATUS_LABEL } from "../../lib/inventoryMatch";
import type { SummaryRow } from "../../lib/inventoryExport";
import { allQueued } from "../../lib/inventoryStore";
import { InvHeader } from "./InvHeader";
import { downloadCountExcel } from "./InventoryHome";

type Tab = "items" | "zones" | "unknown" | "flagged";

const displayName = (r: SummaryRow) => r.custom_name || r.item_name || r.item_key || "";

export default function Review() {
  const { id = "" } = useParams();
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const [data, setData] = useState<CountSummary | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<Tab>("items");
  const [busy, setBusy] = useState(false);
  const [assign, setAssign] = useState<SummaryRow | null>(null);
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await countSummary(token, id));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token, id]);
  useEffect(() => {
    void load();
    // A count is usually watched while it runs: refresh every 30 seconds while the tab is visible.
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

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

  const rows = data?.rows ?? [];
  const f = filter.trim().toLowerCase();
  const match = (r: SummaryRow) =>
    !f || [r.item_key, r.item_name, r.custom_name, r.barcode, r.zone, r.note].some((v) => v && v.toLowerCase().includes(f));

  const byItem = useMemo(() => {
    const m = new Map<string, { row: SummaryRow; qty: number; scans: number; zones: string[]; edited: boolean }>();
    for (const r of rows) {
      if (!r.item_key) continue;
      const t = m.get(r.item_key) ?? { row: r, qty: 0, scans: 0, zones: [], edited: false };
      t.qty = Math.round((t.qty + Number(r.quantity)) * 1000) / 1000;
      t.scans += r.scans;
      t.zones.push(r.zone);
      t.edited ||= r.edited;
      m.set(r.item_key, t);
    }
    return [...m.values()].sort((a, b) => displayName(a.row).localeCompare(displayName(b.row), "he"));
  }, [rows]);
  const unknown = rows.filter((r) => !r.item_key);
  const flagged = rows.filter((r) => r.item_key && r.status && r.status !== "active");
  const open = data?.count.status === "open";

  const correct = (r: SummaryRow) => {
    const v = window.prompt(`כמות כוללת ל"${displayName(r) || r.barcode}" באזור ${r.zone} (כל הסופרים). 0 ומעלה, עד 3 ספרות אחרי הנקודה:`, fmtQty(r.quantity));
    if (v === null) return;
    const s = v.trim().replace(",", ".");
    if (!/^\d{1,9}(\.\d{1,3})?$/.test(s)) return setError("כמות לא תקינה.");
    void run(() => setZoneItem(token, { count_id: id, zone: r.zone, item_key: r.item_key, barcode: r.item_key ? null : r.barcode, quantity: Number(s) }));
  };
  const remove = (r: SummaryRow) => {
    if (!window.confirm(`למחוק את "${displayName(r) || r.barcode}" מאזור ${r.zone}? השורות מבוטלות ונשמרות בהיסטוריה.`)) return;
    void run(() => setZoneItem(token, { count_id: id, zone: r.zone, item_key: r.item_key, barcode: r.item_key ? null : r.barcode, quantity: null }));
  };

  return (
    <>
      <InvHeader title={data ? `ספירה ${fmtDate(data.count.count_date)} · מחסן ${data.count.warehouse}` : "סיכום ספירה"} />
      <div className="broadcast-page inv-page">
        {error && <div className="error-box">{error}</div>}
        {notice && <div className="notice-box">{notice}</div>}
        {data && (
          <>
            <div className="inv-count-head">
              <span className={`pill ${open ? "pill-ok" : "pill-neutral"}`}>{COUNT_STATUS_LABEL[data.count.status as keyof typeof COUNT_STATUS_LABEL]}</span>
              {data.count.note && <span className="muted">{data.count.note}</span>}
              {data.count.exported_at && <span className="muted">אקסל ירד {fmtTime(data.count.exported_at)}</span>}
            </div>
            <div className="stat-row">
              <div className="stat-tile">
                <span className="stat-value">{byItem.length}</span>
                <span className="stat-label">פריטים שנספרו</span>
              </div>
              <div className="stat-tile">
                <span className="stat-value">{data.zones.length}</span>
                <span className="stat-label">אזורים ({data.zones.filter((z) => z.status === "done").length} הסתיימו)</span>
              </div>
              <div className="stat-tile">
                <span className="stat-value">{unknown.length}</span>
                <span className="stat-label">ברקודים לא מזוהים</span>
              </div>
              <div className="stat-tile">
                <span className="stat-value">{data.active_without_barcode.toLocaleString("he-IL")}</span>
                <span className="stat-label">פריטים פעילים בלי ברקוד: לא נספרים בספירה הזו</span>
              </div>
            </div>
            <div className="inv-actions">
              {open && (
                <Link className="chip" to={`/inventory/count/${id}`}>
                  למסך הסריקה
                </Link>
              )}
              <button type="button" className="chip" disabled={busy} onClick={() => void run(async () => setNotice((await downloadCountExcel(token, id)) ?? ""))}>
                הורד אקסל לקליטה
              </button>
              {open && (
                <button
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const pending = (await allQueued()).filter((q) => q.countId === id).length;
                      if (pending) throw new Error(`יש ${pending} שורות שממתינות לשליחה במכשיר הזה. אי אפשר לסגור עד שיישלחו.`);
                      if (window.confirm("לסגור את הספירה?")) await closeCount(token, id);
                    })
                  }
                >
                  סגור ספירה
                </button>
              )}
              {data.count.status === "closed" && (
                <button type="button" className="chip" disabled={busy} onClick={() => void run(() => reopenCount(token, id))}>
                  פתח מחדש
                </button>
              )}
              <button type="button" className="chip" disabled={busy} onClick={() => void load()}>
                רענן
              </button>
            </div>

            <h2 className="section-title">אזורים</h2>
            {data.zones.length === 0 ? (
              <p className="muted">אף אזור לא נתפס עדיין.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>אזור</th>
                      <th>מצב</th>
                      <th>סופר</th>
                      <th>התחיל</th>
                      <th>הסתיים</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.zones.map((z) => (
                      <tr key={z.zone}>
                        <td>{z.zone}</td>
                        <td>{z.status === "done" ? "הסתיים" : "בספירה"}</td>
                        <td>{z.claimed_by_name}</td>
                        <td>{fmtTime(z.claimed_at)}</td>
                        <td>{fmtTime(z.done_at)}</td>
                        <td>
                          {open && (
                            <button
                              type="button"
                              className="btn-link"
                              disabled={busy}
                              onClick={() => window.confirm(`לשחרר את אזור ${z.zone}? השורות נשארות; האזור יחזור ל"טרם התחיל".`) && void run(() => releaseZone(token, id, z.zone))}
                            >
                              שחרר
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <nav className="tabs inv-tabs">
              {(
                [
                  ["items", `לפי פריט (${byItem.length})`],
                  ["zones", `לפי אזור (${rows.length})`],
                  ["unknown", `לא מזוהים (${unknown.length})`],
                  ["flagged", `לבירור ולא פעילים (${flagged.length})`],
                ] as [Tab, string][]
              ).map(([k, label]) => (
                <button key={k} type="button" className={`tab${tab === k ? " active" : ""}`} onClick={() => setTab(k)}>
                  {label}
                </button>
              ))}
            </nav>
            <div className="field inv-filter">
              <input placeholder="סינון: שם, מפתח, ברקוד, אזור" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>

            {tab === "items" && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>מפתח</th>
                      <th>שם</th>
                      <th>כמות</th>
                      <th>אזורים</th>
                      <th>סריקות</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byItem
                      .filter((t) => match(t.row))
                      .map((t) => (
                        <tr key={t.row.item_key}>
                          <td className="mono">{t.row.item_key}</td>
                          <td>
                            {displayName(t.row)}
                            {t.row.custom_name && <div className="muted">בחשבשבת: {t.row.item_name}</div>}
                            {t.row.status && t.row.status !== "active" && <span className="inv-chip-warn">{STATUS_LABEL[t.row.status]}</span>}
                          </td>
                          <td>
                            <b>{fmtQty(t.qty)}</b>
                            {t.edited && <div className="muted">כולל תיקון ידני</div>}
                          </td>
                          <td>{t.zones.join(", ")}</td>
                          <td>{t.scans}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {(tab === "zones" || tab === "flagged") && (
              <ZoneTable rows={(tab === "zones" ? rows : flagged).filter(match)} open={open} busy={busy} onCorrect={correct} onRemove={remove} />
            )}

            {tab === "unknown" && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>ברקוד</th>
                      <th>אזור</th>
                      <th>כמות</th>
                      <th>הערת הסופר</th>
                      <th>סופרים</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {unknown.filter(match).map((r) => (
                      <tr key={`${r.zone}|${r.barcode}`}>
                        <td className="mono" dir="ltr">
                          {r.barcode}
                        </td>
                        <td>{r.zone}</td>
                        <td>{fmtQty(r.quantity)}</td>
                        <td>{r.note}</td>
                        <td>{(r.counters ?? []).join(", ")}</td>
                        <td className="inv-cell-actions">
                          <button type="button" className="btn-link" onClick={() => setAssign(r)}>
                            שייך לפריט
                          </button>
                          {open && (
                            <>
                              <button type="button" className="btn-link" disabled={busy} onClick={() => correct(r)}>
                                תקן כמות
                              </button>
                              <button type="button" className="btn-link btn-link-danger" disabled={busy} onClick={() => remove(r)}>
                                מחק
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
      {assign && (
        <AssignModal
          token={token}
          row={assign}
          onClose={() => setAssign(null)}
          onDone={(n, item) => {
            setAssign(null);
            setNotice(`הברקוד שויך ל-${item}. ${n} שורות בספירות פתוחות עודכנו, והשיוך יחול גם בספירות הבאות.`);
            void load();
          }}
        />
      )}
    </>
  );
}

function ZoneTable(props: { rows: SummaryRow[]; open: boolean; busy: boolean; onCorrect: (r: SummaryRow) => void; onRemove: (r: SummaryRow) => void }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>אזור</th>
            <th>מפתח</th>
            <th>שם</th>
            <th>כמות</th>
            <th>סריקות</th>
            <th>סופרים</th>
            <th>אחרונה</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {props.rows.map((r) => (
            <tr key={`${r.zone}|${r.item_key ?? r.barcode}`}>
              <td>{r.zone}</td>
              <td className="mono">{r.item_key ?? <span dir="ltr">{r.barcode}</span>}</td>
              <td>
                {r.item_key ? displayName(r) : "לא מזוהה"}
                {r.status && r.status !== "active" && <span className="inv-chip-warn">{STATUS_LABEL[r.status]}</span>}
              </td>
              <td>
                <b>{fmtQty(r.quantity)}</b>
                {r.edited && <div className="muted">תוקנה ידנית</div>}
              </td>
              <td>{r.scans}</td>
              <td>{(r.counters ?? []).join(", ")}</td>
              <td>{fmtTime(r.last_at)}</td>
              <td className="inv-cell-actions">
                {props.open && (
                  <>
                    <button type="button" className="btn-link" disabled={props.busy} onClick={() => props.onCorrect(r)}>
                      תקן
                    </button>
                    <button type="button" className="btn-link btn-link-danger" disabled={props.busy} onClick={() => props.onRemove(r)}>
                      מחק
                    </button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AssignModal(props: { token: string; row: SummaryRow; onClose: () => void; onDone: (n: number, item: string) => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ItemRow[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) {
      setItems([]);
      return;
    }
    const t = setTimeout(() => {
      searchItems(props.token, { q: q.trim(), status: "all", limit: 30 })
        .then(setItems)
        .catch((e) => setError((e as Error).message));
    }, 250);
    return () => clearTimeout(t);
  }, [q, props.token]);
  return (
    <Modal title={`שיוך ברקוד ${props.row.barcode}`} onClose={props.onClose}>
      {props.row.note && <p className="notice-box">הערת הסופר: {props.row.note}</p>}
      <p className="muted">
        השיוך נשמר בדקורית בלבד, ויחול גם על ספירות הבאות. ברקוד של קרטון: שייך למוצר ותקן את הכמות ידנית; הכמות לא מוכפלת אוטומטית.
      </p>
      {error && <div className="error-box">{error}</div>}
      <div className="field">
        <input autoFocus placeholder="חפש פריט: שם, מפתח, דגם, צבע" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="inv-pick">
        {items.map((it) => (
          <button
            type="button"
            key={it.item_key}
            className="inv-pick-item"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await assignBarcode(props.token, props.row.barcode!, it.item_key);
                props.onDone(r.relinked_lines, it.custom_name || it.item_name || it.item_key);
              } catch (e) {
                setError((e as Error).message);
                setBusy(false);
              }
            }}
          >
            <b>{it.custom_name || it.item_name || "ללא שם"}</b>
            <small>
              מפתח <bdi>{it.item_key}</bdi>
              {it.color ? ` · ${it.color}` : ""}
              {it.size ? ` · ${it.size}` : ""}
              {it.barcode ? ` · ברקוד ${it.barcode}` : ""}
              {it.status !== "active" ? ` · ${STATUS_LABEL[it.status]}` : ""}
            </small>
          </button>
        ))}
      </div>
    </Modal>
  );
}
