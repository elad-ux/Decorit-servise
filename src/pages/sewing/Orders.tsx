import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import Modal from "../../components/Modal";
import SortableTh from "../../components/SortableTh";
import { useSewing } from "../../components/SewingLayout";
import OrdererPicker from "./OrdererPicker";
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
  exportItems,
  panelsText,
  SEWING_TYPE_OPTIONS,
} from "../../lib/sewing";
import { downloadXlsx } from "../../lib/xlsx";

type SortKey = "number" | "customer" | "date" | "due" | "status" | "lines" | "fabric" | "wall" | "workshop";
const SORT: Record<SortKey, (o: SewingOrderRow) => string | number | null> = {
  number: (o) => o.order_number,
  customer: (o) => o.customer_name,
  date: (o) => o.order_date,
  due: (o) => o.due_date,
  status: (o) => STATUS_FLOW.indexOf(o.status),
  lines: (o) => o.lines,
  fabric: (o) => o.fabric_qty,
  // wall metres first; an order measured only in m² sorts by its m² (all-m² orders still sort among themselves)
  wall: (o) => o.wall_m ?? o.sqm,
  workshop: (o) => (o.workshops.length ? o.workshops.join(", ") : null),
};

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });

type DateField = "order_date" | "due_date" | "delivered_at";
const DATE_FIELDS: { value: DateField; label: string }[] = [
  { value: "order_date", label: "תאריך קבלה" },
  { value: "due_date", label: "תאריך יעד" },
  { value: "delivered_at", label: "תאריך מסירה" },
];
/** YYYY-MM-DD of a date or timestamp, in Israel time. */
const dayOf = (v: string | null | undefined) =>
  !v ? null : v.length === 10 ? v : new Date(v).toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
const TYPE_LABEL = Object.fromEntries(SEWING_TYPE_OPTIONS.map((o) => [o.value, o.label])) as Record<string, string>;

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
  const [dateField, setDateField] = useState<DateField>("order_date");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [exporting, setExporting] = useState(false);

  const [creating, setCreating] = useState<null | {
    customer_name: string;
    customer_contact_id: string | null;
    customer_order_number: string;
    order_date: string;
    sewing_days: string;
    notes: string;
  }>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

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

  const shown = useMemo(() => {
    const byDate = (r: SewingOrderRow) => {
      if (!dateFrom && !dateTo) return true;
      const d = dayOf(r[dateField]);
      if (!d) return false;
      return (!dateFrom || d >= dateFrom) && (!dateTo || d <= dateTo);
    };
    return sortRows(rows.filter((r) => (!lateOnly || r.is_late) && byDate(r)), sort, SORT);
  }, [rows, sort, lateOnly, dateField, dateFrom, dateTo]);
  const lateCount = rows.filter((r) => r.is_late).length;
  const onSort = (k: SortKey) => setSort((cur) => nextSort(cur, k));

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
        customer_contact_id: creating.customer_contact_id ?? undefined,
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

  async function handleExport() {
    if (shown.length === 0) return;
    setExporting(true);
    setError(null);
    try {
      const items = await exportItems(token, shown.map((o) => o.id));
      const statusOf = (o: SewingOrderRow) => STATUS_LABEL[o.status] ?? o.status;
      downloadXlsx(`הזמנות_תפירה_${todayIso()}.xlsx`, [
        {
          name: "הזמנות",
          headers: [
            "מס' הזמנה", "מזמין", "מס' הזמנה של הלקוח", "תאריך קבלה", "ימי תפירה", "תאריך יעד", "סטטוס",
            "שורות", "בד (מ')", "מטר קיר", 'מ"ר', "מתפרות", "שורות לא משובצות", "באיחור", "נמסרה", "הערות",
          ],
          widths: [11, 28, 16, 12, 10, 12, 20, 8, 10, 10, 8, 22, 12, 8, 12, 40],
          rows: shown.map((o) => [
            o.order_number, o.customer_name, o.customer_order_number, { date: o.order_date }, o.sewing_days, { date: o.due_date },
            statusOf(o), o.lines, o.fabric_qty, o.wall_m, o.sqm, o.workshops.join(", "), o.unassigned_lines,
            o.is_late ? "כן" : "", o.delivered_at ? { date: dayOf(o.delivered_at) ?? "" } : null, o.notes,
          ]),
        },
        {
          name: "שורות תפירה",
          headers: [
            "מס' הזמנה", "מזמין", "שורה", "סוג תפירה", "בד", "צבע", "מידות (רוחב × גובה)", "פולט", "חצוי",
            "בד (מ')", "בטנה", "צבע בטנה", "פולט בטנה", "בטנה (מ')", "כמות תפירה", "יחידה", "טבעות", "מתפרה", "תיקון", "הערות",
          ],
          widths: [11, 28, 7, 16, 24, 14, 30, 7, 7, 10, 24, 14, 10, 10, 11, 9, 8, 14, 7, 40],
          rows: items.map((i) => [
            i.order_number, i.customer_name, i.line_no, TYPE_LABEL[i.sewing_type] ?? i.sewing_type,
            i.customer_fabric ? `בד לקוח${i.fabric_text ? `: ${i.fabric_text}` : ""}` : i.fabric_name ?? i.fabric_text,
            i.color_name, panelsText(i.panels ?? []), i.fullness, i.split === "split" ? "כן" : "",
            i.fabric_qty, i.is_double ? i.lining_fabric_name ?? null : null, i.is_double ? i.lining_color_name ?? null : null,
            i.is_double ? i.lining_fullness ?? null : null, i.is_double ? i.lining_qty ?? null : null, i.sewing_qty, i.sewing_unit === "sqm" ? 'מ"ר' : "מטר קיר", i.rings, i.workshop_name,
            i.is_repair ? "כן" : "", i.notes,
          ]),
        },
      ]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הייצוא נכשל");
    } finally {
      setExporting(false);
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
              setCreating({ customer_name: "", customer_contact_id: null, customer_order_number: "", order_date: todayIso(), sewing_days: defaultDays, notes: "" });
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
        <div className="field" style={{ maxWidth: 160 }}>
          <select value={dateField} onChange={(e) => setDateField(e.target.value as DateField)} aria-label="לפי תאריך">
            {DATE_FIELDS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field" style={{ maxWidth: 170 }}>
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} aria-label="מתאריך" title="מתאריך" />
        </div>
        <div className="field" style={{ maxWidth: 170 }}>
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} aria-label="עד תאריך" title="עד תאריך" />
        </div>
        {(dateFrom || dateTo) && (
          <button type="button" className="btn-link" style={{ marginBottom: "1rem" }} onClick={() => { setDateFrom(""); setDateTo(""); }}>
            ניקוי תאריכים
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm"
          style={{ width: "auto", marginBottom: "1rem", marginInlineStart: "auto" }}
          disabled={exporting || loading || shown.length === 0}
          onClick={() => void handleExport()}
          title="מייצא את ההזמנות שמוצגות כרגע, לפי הסינון"
        >
          {exporting ? "מייצא..." : `ייצוא לאקסל (${shown.length})`}
        </button>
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
                <SortableTh label="שורות" sortKey="lines" sort={sort} onSort={onSort} />
                <SortableTh label="בד (מ')" sortKey="fabric" sort={sort} onSort={onSort} />
                <SortableTh label="תפירה" sortKey="wall" sort={sort} onSort={onSort} />
                <SortableTh label="מתפרה" sortKey="workshop" sort={sort} onSort={onSort} />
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
              <OrdererPicker
                token={token}
                value={{ name: creating.customer_name, contactId: creating.customer_contact_id }}
                onChange={(v) => setCreating((c) => (c ? { ...c, customer_name: v.name, customer_contact_id: v.contactId } : c))}
                autoFocus
              />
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
