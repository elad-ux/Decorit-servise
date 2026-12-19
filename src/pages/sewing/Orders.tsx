import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import Modal from "../../components/Modal";
import SortableTh from "../../components/SortableTh";
import { useSewing } from "../../components/SewingLayout";
import { type SortState, nextSort, sortRows } from "../../lib/tableSort";
import {
  type FactoryLoad,
  type SewingOrderRow,
  type SewingStatus,
  STATUS_FLOW,
  STATUS_LABEL,
  STATUS_PILL,
  createOrder,
  fmtDate,
  fmtNum,
  getFactoryLoad,
  listOrders,
  suggestCustomers,
} from "../../lib/sewing";

type SortKey = "number" | "customer" | "date" | "due" | "status" | "wall";
const SORT: Record<SortKey, (o: SewingOrderRow) => string | number | null> = {
  number: (o) => o.order_number,
  customer: (o) => o.customer_name,
  date: (o) => o.order_date,
  due: (o) => o.due_date,
  status: (o) => STATUS_FLOW.indexOf(o.status),
  wall: (o) => o.wall_m,
};

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });

export default function SewingOrders() {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const navigate = useNavigate();
  const { canEdit, isAdmin, lookups } = useSewing();

  const [rows, setRows] = useState<SewingOrderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"open" | "all" | SewingStatus>("open");
  const [q, setQ] = useState("");
  const [workshopId, setWorkshopId] = useState("");
  const [lateOnly, setLateOnly] = useState(false);
  const [sort, setSort] = useState<SortState<SortKey> | null>(null);
  const [load, setLoad] = useState<FactoryLoad | null>(null);

  const [creating, setCreating] = useState<null | {
    customer_name: string;
    customer_order_number: string;
    order_date: string;
    sewing_days: string;
    notes: string;
  }>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);

  const defaultDays = lookups?.settings.default_sewing_days ?? "14";

  async function reload() {
    setLoading(true);
    setError(null);
    try {
      const [list, fl] = await Promise.all([
        listOrders(token, { status: statusFilter, q: q.trim() || undefined, workshop_id: workshopId || undefined }),
        getFactoryLoad(token).catch(() => null),
      ]);
      setRows(list);
      setLoad(fl);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת ההזמנות");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const t = setTimeout(() => void reload(), q ? 300 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, q, workshopId]);

  const shown = useMemo(() => sortRows(lateOnly ? rows.filter((r) => r.is_late) : rows, sort, SORT), [rows, sort, lateOnly]);
  const lateCount = rows.filter((r) => r.is_late).length;
  const onSort = (k: SortKey) => setSort((cur) => nextSort(cur, k));

  function onCustomerChange(v: string) {
    setCreating((c) => (c ? { ...c, customer_name: v } : c));
    if (v.trim().length < 2) return setSuggestions([]);
    suggestCustomers(token, v.trim())
      .then(setSuggestions)
      .catch(() => setSuggestions([]));
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!creating) return;
    if (!creating.customer_name.trim()) return setFormError("חסר שם מזמין");
    const days = Number(creating.sewing_days);
    if (!Number.isInteger(days) || days < 1) return setFormError("ימי תפירה חייבים להיות מספר שלם");
    if (days < Number(defaultDays) && !isAdmin) return setFormError(`קיצור ימי תפירה מתחת ל-${defaultDays} דורש אישור מנהל`);
    setSaving(true);
    setFormError(null);
    try {
      const order = await createOrder(token, {
        customer_name: creating.customer_name.trim(),
        customer_order_number: creating.customer_order_number.trim() || undefined,
        order_date: creating.order_date,
        sewing_days: days,
        notes: creating.notes.trim() || undefined,
      });
      navigate(`/sewing/${order.id}`);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "שגיאה ביצירת ההזמנה");
    } finally {
      setSaving(false);
    }
  }

  const loadDays = load && load.daily_max > 0 ? load.wall_m / ((load.daily_min + load.daily_max) / 2) : null;

  return (
    <>
      <div className="broadcast-header">
        <h2 className="page-subtitle" style={{ margin: 0 }}>
          הזמנות תפירה
        </h2>
        {canEdit && (
          <button
            type="button"
            className="btn btn-sm"
            style={{ width: "auto" }}
            onClick={() => {
              setFormError(null);
              setSuggestions([]);
              setCreating({ customer_name: "", customer_order_number: "", order_date: todayIso(), sewing_days: defaultDays, notes: "" });
            }}
          >
            + הזמנה חדשה
          </button>
        )}
      </div>

      <div className="stat-row" style={{ margin: "0.75rem 0" }}>
        <div className="stat-tile">
          <div className="stat-value">{load ? fmtNum(load.wall_m) : "—"}</div>
          <div className="stat-label">מטר קיר פתוח במפעל</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value">{loadDays !== null ? `~${fmtNum(Math.round(loadDays * 10) / 10)}` : "—"}</div>
          <div className="stat-label">
            ימי עבודה במפעל ({load ? `${fmtNum(load.daily_min)}-${fmtNum(load.daily_max)}` : "40-50"} מטר קיר ליום)
          </div>
        </div>
        {load && load.sqm > 0 && (
          <div className="stat-tile">
            <div className="stat-value">{fmtNum(load.sqm)}</div>
            <div className="stat-label">מ"ר רומי פתוח במפעל</div>
          </div>
        )}
        <button
          type="button"
          className={`stat-tile stat-tile-btn${lateCount ? " stat-tile-danger" : ""}${lateOnly ? " stat-tile-active" : ""}`}
          onClick={() => setLateOnly((v) => !v)}
        >
          <div className="stat-value">{lateCount}</div>
          <div className="stat-label">עברו את תאריך היעד</div>
        </button>
      </div>

      <div className="chip-row" style={{ margin: "0.75rem 0" }}>
        {(["open", ...STATUS_FLOW, "on_hold", "cancelled", "all"] as const).map((s) => (
          <button
            key={s}
            type="button"
            className={`chip${statusFilter === s ? " chip-selected" : ""}`}
            onClick={() => setStatusFilter(s)}
          >
            {s === "open" ? "פתוחות" : s === "all" ? "הכל" : STATUS_LABEL[s]}
          </button>
        ))}
      </div>

      <div className="form-row" style={{ gap: "0.75rem", flexWrap: "wrap" }}>
        <div className="field" style={{ maxWidth: 320 }}>
          <input placeholder="חיפוש: מספר הזמנה, מזמין או מס' לקוח" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="field" style={{ maxWidth: 220 }}>
          <select value={workshopId} onChange={(e) => setWorkshopId(e.target.value)}>
            <option value="">כל המתפרות</option>
            {lookups?.workshops.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}

      {loading ? (
        <p className="muted">טוען...</p>
      ) : shown.length === 0 ? (
        <p className="muted">אין הזמנות להצגה</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <SortableTh label="מס' הזמנה" sortKey="number" sort={sort} onSort={onSort} />
                <SortableTh label="מזמין" sortKey="customer" sort={sort} onSort={onSort} />
                <SortableTh label="התקבלה" sortKey="date" sort={sort} onSort={onSort} />
                <SortableTh label="תאריך יעד" sortKey="due" sort={sort} onSort={onSort} />
                <SortableTh label="סטטוס" sortKey="status" sort={sort} onSort={onSort} />
                <th>שורות</th>
                <th>בד (מ')</th>
                <SortableTh label="תפירה" sortKey="wall" sort={sort} onSort={onSort} />
                <th>מתפרה</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => (
                <tr
                  key={o.id}
                  onClick={() => navigate(`/sewing/${o.id}`)}
                  style={{ cursor: "pointer" }}
                  className={o.is_late ? "fleet-row-red" : undefined}
                >
                  <td className="mono">{o.order_number}</td>
                  <td>
                    {o.customer_name}
                    {o.customer_order_number && <div className="muted mono">{o.customer_order_number}</div>}
                  </td>
                  <td>{fmtDate(o.order_date)}</td>
                  <td>
                    {fmtDate(o.due_date)}
                    {o.is_late && (
                      <div>
                        <span className="pill pill-danger">באיחור</span>
                      </div>
                    )}
                  </td>
                  <td>
                    <span className={`pill ${STATUS_PILL[o.status]}`}>{STATUS_LABEL[o.status]}</span>
                    {o.package_mismatch && (
                      <div>
                        <span className="pill pill-danger">פער חבילות</span>
                      </div>
                    )}
                  </td>
                  <td>{o.lines}</td>
                  <td>{fmtNum(o.fabric_qty)}</td>
                  <td>
                    {o.wall_m ? `${fmtNum(o.wall_m)} מ' קיר` : ""}
                    {o.wall_m && o.sqm ? <br /> : null}
                    {o.sqm ? `${fmtNum(o.sqm)} מ"ר` : ""}
                    {!o.wall_m && !o.sqm ? "—" : null}
                  </td>
                  <td>
                    {o.workshops.length ? o.workshops.join(", ") : <span className="muted">—</span>}
                    {o.unassigned_lines > 0 && o.lines > 0 && o.workshops.length > 0 && (
                      <div className="muted">{o.unassigned_lines} שורות לא שובצו</div>
                    )}
                    {o.out_at_workshop && (
                      <div>
                        <span className="chip chip-static chip-sm">בחוץ</span>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <Modal title="הזמנת תפירה חדשה" onClose={() => setCreating(null)}>
          <form onSubmit={handleCreate}>
            <p className="muted" style={{ marginTop: 0 }}>
              מספר ההזמנה נקבע אוטומטית בשמירה (ספרת שנה + המספר הרץ הבא).
            </p>
            <div className="field">
              <label>שם המזמין</label>
              <input
                list="sewing-customer-suggestions"
                value={creating.customer_name}
                onChange={(e) => onCustomerChange(e.target.value)}
                autoFocus
              />
              <datalist id="sewing-customer-suggestions">
                {suggestions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>
            <div className="field">
              <label>מס' הזמנה של הלקוח</label>
              <input
                value={creating.customer_order_number}
                onChange={(e) => setCreating({ ...creating, customer_order_number: e.target.value })}
              />
            </div>
            <div className="form-row" style={{ gap: "0.75rem" }}>
              <div className="field">
                <label>תאריך קבלת ההזמנה</label>
                <input type="date" value={creating.order_date} onChange={(e) => setCreating({ ...creating, order_date: e.target.value })} />
              </div>
              <div className="field">
                <label>ימי תפירה (ימי עסקים)</label>
                <input
                  type="number"
                  min={1}
                  value={creating.sewing_days}
                  onChange={(e) => setCreating({ ...creating, sewing_days: e.target.value })}
                />
              </div>
            </div>
            <div className="field">
              <label>הערות</label>
              <textarea rows={2} value={creating.notes} onChange={(e) => setCreating({ ...creating, notes: e.target.value })} />
            </div>
            {formError && <div className="error-box">{formError}</div>}
            <div className="button-row">
              <button type="submit" className="btn" disabled={saving}>
                {saving ? "שומר..." : "פתיחת הזמנה"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
