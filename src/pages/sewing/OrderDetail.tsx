import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import Modal from "../../components/Modal";
import SortableTh from "../../components/SortableTh";
import { type SortState, nextSort, sortRows } from "../../lib/tableSort";
import { PencilIcon, TrashIcon } from "../../components/icons";
import { useSewing } from "../../components/SewingLayout";
import ItemEditor from "./ItemEditor";
import {
  CHANNEL_LABEL,
  CHANNEL_OPTIONS,
  GATHER_SIDE_OPTIONS,
  HEADING_OPTIONS,
  HEM_OPTIONS,
  SEWING_TYPE_LABEL,
  STATUS_FLOW,
  STATUS_LABEL,
  STATUS_PILL,
  type HandoffInput,
  type ItemInput,
  type SewingHandoff,
  type SewingItem,
  type SewingOrderDetail,
  type SewingStatus,
  UNIT_LABEL,
  assignItems,
  deleteHandoff,
  deleteItem,
  deleteOrder,
  finalFabric,
  finalLining,
  finalSewing,
  fmtDate,
  fmtNum,
  getOrder,
  panelsText,
  setStatus,
  updateOrder,
  upsertHandoff,
  upsertItem,
} from "../../lib/sewing";

const POST_APPROVAL: SewingStatus[] = ["approved", "waiting_fabric", "cutting", "cut", "assigned"];
const label = (opts: readonly { value: string; label: string }[], v: string | null) => opts.find((o) => o.value === v)?.label ?? "";

/** ISO timestamp → value for <input type="datetime-local"> in local time. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const fromLocalInput = (v: string): string | null => (v ? new Date(v).toISOString() : null);
const fmtDateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("he-IL", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

/** The next step the office usually takes from each status. */
const NEXT_STEP: Partial<Record<SewingStatus, { to: SewingStatus; label: string }>> = {
  draft: { to: "awaiting_approval", label: "נשלחה ללקוח לאישור" },
  awaiting_approval: { to: "approved", label: "הלקוח אישר" },
  approved: { to: "cutting", label: "עברה לחיתוך" },
  waiting_fabric: { to: "cutting", label: "הבד הגיע, עברה לחיתוך" },
  cutting: { to: "cut", label: "הבד נחתך" },
  assigned: { to: "delivered", label: "סימון נמסרה" },
};

type ItemSortKey = "line" | "fabric" | "type" | "size" | "fabricQty" | "sewingQty" | "workshop";
const ITEM_SORT: Record<ItemSortKey, (i: SewingItem) => string | number | null> = {
  line: (i) => i.line_no,
  fabric: (i) =>
    i.customer_fabric ? `בד לקוח ${i.fabric_text ?? ""}` : i.is_repair && !i.fabric_name ? "תיקון" : `${i.fabric_name ?? ""} ${i.color_name ?? ""}`.trim() || null,
  type: (i) => SEWING_TYPE_LABEL[i.sewing_type],
  // total width of all panels (qty × width)
  size: (i) => (i.panels.length ? i.panels.reduce((t, p) => t + p.qty * p.width, 0) : null),
  fabricQty: (i) => (finalFabric(i) === null && finalLining(i) === null ? null : (finalFabric(i) ?? 0) + (finalLining(i) ?? 0)),
  sewingQty: (i) => finalSewing(i),
  workshop: (i) => i.workshop_name ?? null,
};

type HandoffSortKey = "workshop" | "handed" | "expected" | "returned" | "packages" | "wall";
const HANDOFF_SORT: Record<HandoffSortKey, (h: SewingHandoff) => string | number | null> = {
  workshop: (h) => h.workshop_name,
  handed: (h) => h.handed_at,
  expected: (h) => h.expected_return,
  returned: (h) => h.returned_at,
  packages: (h) => h.packages_declared ?? h.packages_counted,
  wall: (h) => h.wall_m ?? h.sqm,
};

interface StatusDialog {
  to: SewingStatus;
  channel: string;
  reason: string;
  confirmMismatch: boolean;
  mismatch: boolean;
}

export default function SewingOrderDetail() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const { canEdit, isAdmin, lookups } = useSewing();

  const [order, setOrder] = useState<SewingOrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [staleHandoffs, setStaleHandoffs] = useState<SewingOrderDetail["stale_handoffs"] | null>(null);
  const [busy, setBusy] = useState(false);

  const [editingItem, setEditingItem] = useState<SewingItem | "new" | null>(null);
  const [headerForm, setHeaderForm] = useState<null | Record<string, string>>(null);
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [statusDialog, setStatusDialog] = useState<StatusDialog | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [handoffForm, setHandoffForm] = useState<null | (Record<string, string> & { id?: string })>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [itemSort, setItemSort] = useState<SortState<ItemSortKey> | null>(null);
  const [handoffSort, setHandoffSort] = useState<SortState<HandoffSortKey> | null>(null);
  const onItemSort = (k: ItemSortKey) => setItemSort((cur) => nextSort(cur, k));
  const onHandoffSort = (k: HandoffSortKey) => setHandoffSort((cur) => nextSort(cur, k));

  async function reload() {
    try {
      setOrder(await getOrder(token, id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת ההזמנה");
    }
  }

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  function applyResult(next: SewingOrderDetail) {
    setOrder(next);
    if (next.approval_reset) setNotice('השינוי נשמר וההזמנה חזרה ל"ממתינה לאישור לקוח". צריך לשלוח ללקוח את הגרסה המעודכנת.');
  }

  async function run(fn: () => Promise<SewingOrderDetail>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      applyResult(await fn());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  if (error && !order) return <div className="error-box">{error}</div>;
  if (!order || !lookups) return <p className="muted">טוען...</p>;

  const closed = order.status === "delivered" || order.status === "cancelled";
  const editable = canEdit && !closed;
  const workshops = lookups.workshops;
  const activeWorkshops = workshops.filter((w) => w.active);
  const totalFabric = order.items.reduce((s, i) => s + (finalFabric(i) ?? 0) + (finalLining(i) ?? 0), 0);
  const totalWall = order.items.filter((i) => i.sewing_unit === "wall_m").reduce((s, i) => s + (finalSewing(i) ?? 0), 0);
  const totalSqm = order.items.filter((i) => i.sewing_unit === "sqm").reduce((s, i) => s + (finalSewing(i) ?? 0), 0);
  const isLate = order.due_date < new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" }) && !closed;
  const next = NEXT_STEP[order.status];
  const hasMismatch = order.handoffs.some((h) => h.package_mismatch);

  function openStatus(to: SewingStatus) {
    setStatusError(null);
    setStatusDialog({
      to,
      channel: to === "approved" ? (order!.approval_sent_channel ?? "whatsapp") : "whatsapp",
      reason: "",
      confirmMismatch: false,
      mismatch: to === "delivered" && hasMismatch,
    });
  }

  async function submitStatus(e: React.FormEvent) {
    e.preventDefault();
    if (!statusDialog) return;
    const d = statusDialog;
    if ((d.to === "cancelled" || d.to === "on_hold") && !d.reason.trim()) return setStatusError("נדרשת סיבה");
    if (d.mismatch && !d.confirmMismatch) return setStatusError("יש לאשר את פער החבילות לפני סימון נמסרה");
    setStatusError(null);
    setBusy(true);
    try {
      applyResult(
        await setStatus(token, order!.id, d.to, {
          reason: d.reason.trim() || undefined,
          channel: d.to === "awaiting_approval" || d.to === "approved" ? d.channel : undefined,
          confirm_mismatch: d.confirmMismatch || undefined,
        }),
      );
      setStatusDialog(null);
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.message : "שגיאה בעדכון הסטטוס");
    } finally {
      setBusy(false);
    }
  }

  async function saveItem(input: ItemInput) {
    const res = await upsertItem(token, input);
    applyResult(res);
    setEditingItem(null);
  }

  async function removeItem(item: SewingItem) {
    if (!confirm(`למחוק את שורה ${item.line_no}?`)) return;
    await run(() => deleteItem(token, item.id));
  }

  async function assign(itemIds: string[], workshopId: string) {
    const o = order!;
    const target = workshopId ? lookups?.workshops.find((w) => w.id === workshopId)?.name ?? "" : "לא שובץ";
    // A line that is out at a workshop right now: make sure the move is meant.
    for (const item of o.items.filter((i) => itemIds.includes(i.id))) {
      if (!item.workshop_id || item.workshop_id === workshopId) continue;
      const open = o.handoffs.find((h) => h.workshop_id === item.workshop_id && h.handed_at && !h.returned_at);
      if (open && !confirm(`שורה ${item.line_no} נמסרה ל${open.workshop_name} ב-${fmtDate(open.handed_at)} ועדיין לא חזרה. להעביר אותה ל${target}?`)) return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await assignItems(token, o.id, itemIds, workshopId || null);
      applyResult(res);
      setStaleHandoffs(res.stale_handoffs?.length ? res.stale_handoffs : null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  /** A handoff left open after its lines moved away: mark it returned now, delete it, or keep it. */
  async function settleStale(id: string, how: "returned" | "delete" | "keep") {
    const rest = (staleHandoffs ?? []).filter((x) => x.id !== id);
    if (how !== "keep") {
      const h = order!.handoffs.find((x) => x.id === id);
      if (!h) return setStaleHandoffs(rest.length ? rest : null);
      if (how === "delete" && !confirm(`למחוק את המסירה ל${h.workshop_name}?`)) return;
      await run(() =>
        how === "delete"
          ? deleteHandoff(token, id)
          : upsertHandoff(token, {
              id: h.id,
              order_id: h.order_id,
              workshop_id: h.workshop_id,
              handed_at: h.handed_at,
              expected_return: h.expected_return,
              returned_at: new Date().toISOString(),
              packages_declared: h.packages_declared,
              packages_counted: h.packages_counted,
              received_by: h.received_by ?? undefined,
              notes: h.notes ?? undefined,
            }),
      );
    }
    setStaleHandoffs(rest.length ? rest : null);
  }

  function openHeader() {
    setHeaderError(null);
    setHeaderForm({
      customer_name: order!.customer_name,
      customer_order_number: order!.customer_order_number ?? "",
      order_date: order!.order_date,
      sewing_days: String(order!.sewing_days),
      notes: order!.notes ?? "",
      approval_sent_channel: order!.approval_sent_channel ?? "",
      approved_channel: order!.approved_channel ?? "",
      approval_note: order!.approval_note ?? "",
    });
  }

  async function saveHeader(e: React.FormEvent) {
    e.preventDefault();
    if (!headerForm) return;
    const days = Number(headerForm.sewing_days);
    if (!headerForm.customer_name.trim()) return setHeaderError("חסר שם מזמין");
    if (!Number.isInteger(days) || days < 1) return setHeaderError("ימי תפירה חייבים להיות מספר שלם");
    setBusy(true);
    try {
      applyResult(
        await updateOrder(token, {
          id: order!.id,
          customer_name: headerForm.customer_name.trim(),
          customer_order_number: headerForm.customer_order_number,
          order_date: headerForm.order_date,
          sewing_days: days,
          notes: headerForm.notes,
          approval_sent_channel: headerForm.approval_sent_channel,
          approved_channel: headerForm.approved_channel,
          approval_note: headerForm.approval_note,
        }),
      );
      setHeaderForm(null);
    } catch (err) {
      setHeaderError(err instanceof ApiError ? err.message : "שגיאה בשמירה");
    } finally {
      setBusy(false);
    }
  }

  function openHandoff(h?: SewingHandoff) {
    setHandoffError(null);
    const assigned = Array.from(new Set(order!.items.map((i) => i.workshop_id).filter(Boolean))) as string[];
    const defaultWs = assigned.find((w) => !order!.handoffs.some((x) => x.workshop_id === w)) ?? assigned[0] ?? "";
    setHandoffForm(
      h
        ? {
            id: h.id,
            workshop_id: h.workshop_id,
            handed_at: toLocalInput(h.handed_at),
            expected_return: h.expected_return ?? "",
            returned_at: toLocalInput(h.returned_at),
            packages_declared: h.packages_declared != null ? String(h.packages_declared) : "",
            packages_counted: h.packages_counted != null ? String(h.packages_counted) : "",
            received_by: h.received_by ?? "",
            notes: h.notes ?? "",
          }
        : {
            workshop_id: defaultWs,
            handed_at: toLocalInput(new Date().toISOString()),
            expected_return: "",
            returned_at: "",
            packages_declared: "",
            packages_counted: "",
            received_by: "",
            notes: "",
          },
    );
  }

  async function saveHandoff(e: React.FormEvent) {
    e.preventDefault();
    if (!handoffForm) return;
    if (!handoffForm.workshop_id) return setHandoffError("יש לבחור מתפרה");
    const int = (s: string) => (s.trim() === "" ? null : Number(s));
    const declared = int(handoffForm.packages_declared);
    const counted = int(handoffForm.packages_counted);
    if ((declared !== null && !Number.isInteger(declared)) || (counted !== null && !Number.isInteger(counted)))
      return setHandoffError("מספר חבילות חייב להיות מספר שלם");
    const input: HandoffInput = {
      id: handoffForm.id,
      order_id: order!.id,
      workshop_id: handoffForm.workshop_id,
      handed_at: fromLocalInput(handoffForm.handed_at),
      expected_return: handoffForm.expected_return || null,
      returned_at: fromLocalInput(handoffForm.returned_at),
      packages_declared: declared,
      packages_counted: counted,
      received_by: handoffForm.received_by,
      notes: handoffForm.notes,
    };
    setBusy(true);
    try {
      applyResult(await upsertHandoff(token, input));
      setHandoffForm(null);
    } catch (err) {
      setHandoffError(err instanceof ApiError ? err.message : "שגיאה בשמירת המסירה");
    } finally {
      setBusy(false);
    }
  }

  async function removeOrder() {
    if (!confirm(`למחוק את טיוטת הזמנה ${order!.order_number}? המספר לא יחזור לשימוש.`)) return;
    setBusy(true);
    try {
      await deleteOrder(token, order!.id);
      navigate("/sewing");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה במחיקה");
      setBusy(false);
    }
  }

  const statusOptions: SewingStatus[] = [
    ...STATUS_FLOW.filter((s) => s !== order.status && (s !== "delivered" || order.status === "assigned")),
    ...(["on_hold", "cancelled"] as SewingStatus[]).filter((s) => s !== order.status),
  ];

  return (
    <>
      <div className="broadcast-header">
        <Link to="/sewing" className="btn-link">
          → כל ההזמנות
        </Link>
      </div>

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="notice-box">{notice}</div>}

      <div className="card" style={{ marginBottom: "1rem" }}>
        <div className="broadcast-header">
          <h2 style={{ margin: 0 }}>
            הזמנה <span className="mono">{order.order_number}</span> · {order.customer_name}
          </h2>
          <div className="pf-actions">
            <Link to={`/sewing-print/${order.id}`} className="btn btn-sm" style={{ width: "auto" }}>
              טופס הזמנה להדפסה
            </Link>
            {editable && (
              <button type="button" className="icon-btn" title="עריכת פרטי הזמנה" onClick={openHeader}>
                <PencilIcon />
              </button>
            )}
            {canEdit && order.status === "draft" && (
              <button type="button" className="icon-btn icon-btn-danger" title="מחיקת טיוטה" onClick={() => void removeOrder()}>
                <TrashIcon />
              </button>
            )}
          </div>
        </div>
        <div className="stat-row" style={{ marginTop: "0.75rem" }}>
          <div className="stat-tile">
            <div className="stat-label">מס' הזמנה לקוח</div>
            <div className="stat-value mono" style={{ fontSize: "1rem" }}>{order.customer_order_number || "—"}</div>
          </div>
          <div className="stat-tile">
            <div className="stat-label">התקבלה</div>
            <div className="stat-value" style={{ fontSize: "1rem" }}>{fmtDate(order.order_date)}</div>
          </div>
          <div className={`stat-tile${isLate ? " stat-tile-danger" : ""}`}>
            <div className="stat-label">תאריך יעד ({order.sewing_days} ימי עסקים)</div>
            <div className="stat-value" style={{ fontSize: "1rem" }}>
              {fmtDate(order.due_date)}
              {isLate ? " · באיחור" : ""}
            </div>
          </div>
          <div className="stat-tile">
            <div className="stat-label">סה"כ</div>
            <div className="stat-value" style={{ fontSize: "1rem" }}>
              {fmtNum(totalFabric)} מ' בד
              {totalWall ? ` · ${fmtNum(totalWall)} מ' קיר` : ""}
              {totalSqm ? ` · ${fmtNum(totalSqm)} מ"ר` : ""}
            </div>
          </div>
        </div>
        {order.notes && <p style={{ whiteSpace: "pre-wrap" }}>{order.notes}</p>}
        <p className="muted" style={{ fontSize: "0.8rem", marginBottom: 0 }}>
          נפתחה ע"י {order.created_by_name ?? order.created_by} · {fmtDateTime(order.created_at)}
          {order.updated_by && order.updated_at !== order.created_at
            ? ` · עודכנה ע"י ${order.updated_by_name ?? order.updated_by} · ${fmtDateTime(order.updated_at)}`
            : ""}
        </p>
      </div>

      {/* ---- status */}
      <div className="card" style={{ marginBottom: "1rem" }}>
        <div className="broadcast-header" style={{ flexWrap: "wrap", gap: "0.5rem" }}>
          <div>
            <span className={`pill ${STATUS_PILL[order.status]}`}>{STATUS_LABEL[order.status]}</span>
            {order.status_reason && <span className="muted"> · {order.status_reason}</span>}
          </div>
          {canEdit && (!closed || isAdmin) && (
            <div className="button-row" style={{ margin: 0, gap: "0.5rem" }}>
              {next && !closed && (
                <button type="button" className="btn btn-sm" style={{ width: "auto" }} disabled={busy} onClick={() => openStatus(next.to)}>
                  {next.label}
                </button>
              )}
              {order.status === "approved" && (
                <button type="button" className="btn btn-sm" style={{ width: "auto" }} disabled={busy} onClick={() => openStatus("waiting_fabric")}>
                  חסר בד
                </button>
              )}
              <select
                value=""
                disabled={busy}
                onChange={(e) => e.target.value && openStatus(e.target.value as SewingStatus)}
                style={{ width: "auto" }}
                aria-label="שינוי סטטוס"
              >
                <option value="">שינוי סטטוס…</option>
                {statusOptions.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="muted" style={{ fontSize: "0.85rem", marginTop: "0.5rem" }}>
          {order.approval_sent_at
            ? `נשלחה לאישור ${fmtDateTime(order.approval_sent_at)}${order.approval_sent_channel ? ` ב${CHANNEL_LABEL[order.approval_sent_channel]}` : ""}`
            : "עוד לא נשלחה לאישור לקוח"}
          {order.approved_at
            ? ` · אושרה ${fmtDateTime(order.approved_at)}${order.approved_channel ? ` ב${CHANNEL_LABEL[order.approved_channel]}` : ""}`
            : ""}
          {order.approval_note ? ` · ${order.approval_note}` : ""}
        </div>
      </div>

      {/* ---- lines */}
      <div className="broadcast-header">
        <h3 className="section-title" style={{ margin: 0 }}>
          שורות תפירה
        </h3>
        <div className="button-row" style={{ margin: 0, gap: "0.5rem" }}>
          {editable && order.items.length > 1 && (
            <select
              value=""
              style={{ width: "auto" }}
              disabled={busy}
              aria-label="שיבוץ כל השורות"
              onChange={(e) => {
                const ws = workshops.find((w) => w.id === e.target.value);
                if (!ws) return;
                const ids = order.items.filter((i) => !(ws.kind === "external" && i.factory_only)).map((i) => i.id);
                const skipped = order.items.length - ids.length;
                if (skipped && !confirm(`${skipped} שורות רינג/רומי יישארו במקומן, כי הן נתפרות רק במפעל. להמשיך?`)) return;
                void assign(ids, ws.id);
              }}
            >
              <option value="">שיבוץ כל השורות ל…</option>
              {activeWorkshops.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          )}
          {editable && (
            <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => setEditingItem("new")}>
              + שורה
            </button>
          )}
        </div>
      </div>

      {order.items.length === 0 ? (
        <p className="muted">אין עדיין שורות. כל שורה היא פריט תפירה אחד.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <SortableTh label="#" sortKey="line" sort={itemSort} onSort={onItemSort} />
                <SortableTh label="בד" sortKey="fabric" sort={itemSort} onSort={onItemSort} />
                <SortableTh label="תפירה" sortKey="type" sort={itemSort} onSort={onItemSort} />
                <SortableTh label="מידות" sortKey="size" sort={itemSort} onSort={onItemSort} />
                <SortableTh label="כמות בד" sortKey="fabricQty" sort={itemSort} onSort={onItemSort} />
                <SortableTh label="כמות תפירה" sortKey="sewingQty" sort={itemSort} onSort={onItemSort} />
                <SortableTh label="מתפרה" sortKey="workshop" sort={itemSort} onSort={onItemSort} />
                <th></th>
              </tr>
            </thead>
            <tbody>
              {sortRows(order.items, itemSort, ITEM_SORT).map((i) => (
                <tr key={i.id}>
                  <td>{i.line_no}</td>
                  <td>
                    {i.customer_fabric ? (
                      <>
                        בד לקוח{i.fabric_text ? `: ${i.fabric_text}` : ""}
                      </>
                    ) : i.is_repair && !i.fabric_name ? (
                      "תיקון"
                    ) : (
                      <>
                        {i.fabric_name ?? "—"} / {i.color_name ?? "—"}
                      </>
                    )}
                    {i.is_double && (
                      <div>
                        בטנה: {i.lining_fabric_name ?? "—"} / {i.lining_color_name ?? "—"}
                        {i.lining_color_in_stock === false && <span className="chip chip-static chip-sm">בטנה חסרה במלאי</span>}
                      </div>
                    )}
                    {i.color_in_stock === false && (
                      <div>
                        <span className="chip chip-static chip-sm">חסר במלאי</span>
                      </div>
                    )}
                    {i.roll_width_m != null && <div className="muted">גליל {fmtNum(i.roll_width_m)}</div>}
                  </td>
                  <td>
                    {SEWING_TYPE_LABEL[i.sewing_type]}
                    {i.is_repair ? " · תיקון" : ""}
                    <div className="muted">
                      {i.is_double ? `כפול · בד פ' ${fmtNum(i.fullness)} · בטנה פ' ${fmtNum(i.lining_fullness)}` : `פ' ${fmtNum(i.fullness)}`}
                      {i.heading ? ` · ${label(HEADING_OPTIONS, i.heading)}` : ""}
                      {i.hem ? ` · ${label(HEM_OPTIONS, i.hem)}` : ""}
                      {i.split === "split" ? " · חצוי" : ""}
                      {i.gather_side ? ` · איסוף ${label(GATHER_SIDE_OPTIONS, i.gather_side)}` : ""}
                      {i.ring_color ? ` · רינג ${i.ring_color}` : ""}
                    </div>
                    {i.notes && <div className="muted">{i.notes}</div>}
                  </td>
                  <td className="mono">{panelsText(i.panels)}</td>
                  <td>
                    <strong>{fmtNum(finalFabric(i))}</strong>
                    {i.fabric_qty_final != null && i.fabric_qty_final !== i.fabric_qty_calc && (
                      <div className="muted">מחושב {fmtNum(i.fabric_qty_calc)}</div>
                    )}
                    {i.is_double && (
                      <div>
                        בטנה <strong>{fmtNum(finalLining(i))}</strong>
                      </div>
                    )}
                    {i.calc_note && <div className="muted">{i.calc_note}</div>}
                  </td>
                  <td>
                    {fmtNum(finalSewing(i))} {UNIT_LABEL[i.sewing_unit]}
                    {i.sewing_qty_final != null && i.sewing_qty_final !== i.sewing_qty_calc && (
                      <div className="muted">מחושב {fmtNum(i.sewing_qty_calc)}</div>
                    )}
                    {i.rings_calc != null && <div className="muted">{i.rings_calc} רינגים</div>}
                  </td>
                  <td>
                    {editable ? (
                      <select
                        value={i.workshop_id ?? ""}
                        disabled={busy}
                        onChange={(e) => void assign([i.id], e.target.value)}
                        aria-label="מתפרה"
                      >
                        <option value="">לא שובץ</option>
                        {workshops
                          .filter((w) => w.active || w.id === i.workshop_id)
                          .map((w) => (
                            <option key={w.id} value={w.id} disabled={i.factory_only && w.kind === "external"}>
                              {w.name}
                              {i.factory_only && w.kind === "external" ? " (רק במפעל)" : ""}
                            </option>
                          ))}
                      </select>
                    ) : (
                      (i.workshop_name ?? <span className="muted">לא שובץ</span>)
                    )}
                  </td>
                  <td>
                    {editable && (
                      <div className="pf-actions">
                        <button type="button" className="icon-btn" title="עריכה" onClick={() => setEditingItem(i)}>
                          <PencilIcon />
                        </button>
                        <button type="button" className="icon-btn icon-btn-danger" title="מחיקה" onClick={() => void removeItem(i)}>
                          <TrashIcon />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ---- handoffs */}
      <div className="broadcast-header" style={{ marginTop: "1.5rem" }}>
        <h3 className="section-title" style={{ margin: 0 }}>
          מסירה למתפרה וחזרה
        </h3>
        {canEdit && order.status !== "cancelled" && (
          <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => openHandoff()}>
            + מסירה
          </button>
        )}
      </div>
      {order.handoffs.length === 0 ? (
        <p className="muted">עוד לא נרשמה מסירה. כל מתפרה בהזמנה מקבלת רשומת מסירה משלה.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <SortableTh label="מתפרה" sortKey="workshop" sort={handoffSort} onSort={onHandoffSort} />
                <SortableTh label="נמסר" sortKey="handed" sort={handoffSort} onSort={onHandoffSort} />
                <SortableTh label="חזרה צפויה" sortKey="expected" sort={handoffSort} onSort={onHandoffSort} />
                <SortableTh label="חזר" sortKey="returned" sort={handoffSort} onSort={onHandoffSort} />
                <SortableTh label="חבילות (מוצהר / נספר)" sortKey="packages" sort={handoffSort} onSort={onHandoffSort} />
                <SortableTh label="תפירה" sortKey="wall" sort={handoffSort} onSort={onHandoffSort} />
                <th></th>
              </tr>
            </thead>
            <tbody>
              {sortRows(order.handoffs, handoffSort, HANDOFF_SORT).map((h) => (
                <tr key={h.id} className={h.package_mismatch ? "fleet-row-red" : undefined}>
                  <td>
                    {h.workshop_name}
                    {h.notes && <div className="muted">{h.notes}</div>}
                  </td>
                  <td>{fmtDateTime(h.handed_at)}</td>
                  <td>{fmtDate(h.expected_return)}</td>
                  <td>
                    {fmtDateTime(h.returned_at)}
                    {h.received_by && <div className="muted">קיבל: {h.received_by}</div>}
                  </td>
                  <td>
                    {h.packages_declared ?? "—"} / {h.packages_counted ?? "—"}
                    {h.package_mismatch && (
                      <div>
                        <span className="pill pill-danger">פער</span>
                      </div>
                    )}
                  </td>
                  <td>
                    {h.wall_m ? `${fmtNum(h.wall_m)} מ' קיר` : ""}
                    {h.sqm ? ` ${fmtNum(h.sqm)} מ"ר` : ""}
                    {!h.wall_m && !h.sqm ? "—" : ""}
                  </td>
                  <td>
                    {canEdit && (
                      <div className="pf-actions">
                        <button type="button" className="icon-btn" title="עריכה" onClick={() => openHandoff(h)}>
                          <PencilIcon />
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn-danger"
                          title="מחיקה"
                          onClick={() => confirm("למחוק את רשומת המסירה?") && void run(() => deleteHandoff(token, h.id))}
                        >
                          <TrashIcon />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ---- log */}
      <h3 className="section-title" style={{ marginTop: "1.5rem" }}>
        היסטוריית סטטוסים והעברות
      </h3>
      <ul className="pf-timeline">
        {order.status_log.map((l, idx) => (
          <li key={idx}>
            <span className="muted">{fmtDateTime(l.created_at)}</span> · {l.actor_name ?? "—"} ·{" "}
            {l.event === "assign" ? (
              <>
                <strong>העברת מתפרה</strong>
                {l.reason ? ` · ${l.reason}` : ""}
              </>
            ) : (
              <>
                {l.from_status ? `${STATUS_LABEL[l.from_status]} ← ` : ""}
                <strong>{STATUS_LABEL[l.to_status]}</strong>
                {l.reason ? ` · ${l.reason}` : ""}
              </>
            )}
          </li>
        ))}
      </ul>

      {/* ---- dialogs */}
      {staleHandoffs && staleHandoffs.length > 0 && (
        <Modal title="מסירה שנשארה פתוחה" onClose={() => setStaleHandoffs(null)}>
          {staleHandoffs.map((h) => (
            <div key={h.id} style={{ marginBottom: "1rem" }}>
              <p style={{ marginTop: 0 }}>
                המסירה ל{h.workshop_name} מ-{fmtDate(h.handed_at)}
                {h.packages_declared != null ? ` (${h.packages_declared} חבילות)` : ""} עדיין פתוחה, ואין בה יותר שורות מההזמנה.
              </p>
              <div className="form-row" style={{ gap: "0.5rem", flexWrap: "wrap" }}>
                <button type="button" className="btn btn-sm" style={{ width: "auto" }} disabled={busy} onClick={() => void settleStale(h.id, "returned")}>
                  לסמן שחזרה עכשיו
                </button>
                <button type="button" className="btn-link btn-link-danger" disabled={busy} onClick={() => void settleStale(h.id, "delete")}>
                  למחוק את המסירה
                </button>
                <button type="button" className="btn-link" disabled={busy} onClick={() => void settleStale(h.id, "keep")}>
                  להשאיר פתוחה
                </button>
              </div>
            </div>
          ))}
          <p className="muted" style={{ marginBottom: 0 }}>
            אחרי סימון החזרה אפשר לפתוח את המסירה ולמלא את ספירת החבילות.
          </p>
        </Modal>
      )}
      {editingItem && (
        <ItemEditor
          orderId={order.id}
          item={editingItem === "new" ? null : editingItem}
          lookups={lookups}
          resetsApproval={POST_APPROVAL.includes(order.status)}
          onSave={saveItem}
          onClose={() => setEditingItem(null)}
        />
      )}

      {statusDialog && (
        <Modal title={`מעבר ל"${STATUS_LABEL[statusDialog.to]}"`} onClose={() => setStatusDialog(null)}>
          <form onSubmit={submitStatus}>
            {(statusDialog.to === "awaiting_approval" || statusDialog.to === "approved") && (
              <div className="field">
                <label>{statusDialog.to === "approved" ? "איך האישור התקבל" : "איך נשלח ללקוח"}</label>
                <select value={statusDialog.channel} onChange={(e) => setStatusDialog({ ...statusDialog, channel: e.target.value })}>
                  {CHANNEL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {(statusDialog.to === "cancelled" || statusDialog.to === "on_hold" || statusDialog.to === "draft") && (
              <div className="field">
                <label>סיבה{statusDialog.to === "draft" ? " (לא חובה)" : ""}</label>
                <input value={statusDialog.reason} onChange={(e) => setStatusDialog({ ...statusDialog, reason: e.target.value })} autoFocus />
              </div>
            )}
            {statusDialog.mismatch && (
              <>
                <div className="error-box">יש פער בין מספר החבילות שהמתפרה הצהירה למספר שנספר אצלכם.</div>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={statusDialog.confirmMismatch}
                    onChange={(e) => setStatusDialog({ ...statusDialog, confirmMismatch: e.target.checked })}
                  />{" "}
                  בדקתי את הפער ואפשר לסמן נמסרה
                </label>
              </>
            )}
            {statusDialog.to === "assigned" && order.items.some((i) => !i.workshop_id) && (
              <div className="notice-box">יש שורות שלא שובצו למתפרה. צריך לשבץ את כולן לפני "שובץ".</div>
            )}
            {statusError && <div className="error-box">{statusError}</div>}
            <div className="button-row">
              <button type="submit" className="btn" disabled={busy}>
                {busy ? "שומר..." : "אישור"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {headerForm && (
        <Modal title={`עריכת הזמנה ${order.order_number}`} onClose={() => setHeaderForm(null)}>
          <form onSubmit={saveHeader}>
            <div className="field">
              <label>שם המזמין</label>
              <input value={headerForm.customer_name} onChange={(e) => setHeaderForm({ ...headerForm, customer_name: e.target.value })} />
            </div>
            <div className="field">
              <label>מס' הזמנה של הלקוח</label>
              <input
                value={headerForm.customer_order_number}
                onChange={(e) => setHeaderForm({ ...headerForm, customer_order_number: e.target.value })}
              />
            </div>
            <div className="form-row" style={{ gap: "0.75rem" }}>
              <div className="field">
                <label>תאריך קבלת ההזמנה</label>
                <input type="date" value={headerForm.order_date} onChange={(e) => setHeaderForm({ ...headerForm, order_date: e.target.value })} />
              </div>
              <div className="field">
                <label>ימי תפירה</label>
                <input
                  type="number"
                  min={1}
                  value={headerForm.sewing_days}
                  onChange={(e) => setHeaderForm({ ...headerForm, sewing_days: e.target.value })}
                />
              </div>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              תאריך היעד מחושב מחדש בשמירה. קיצור מתחת לברירת המחדל דורש מנהל.
            </p>
            <div className="field">
              <label>הערות</label>
              <textarea rows={2} value={headerForm.notes} onChange={(e) => setHeaderForm({ ...headerForm, notes: e.target.value })} />
            </div>
            <div className="form-row" style={{ gap: "0.75rem" }}>
              <div className="field">
                <label>נשלח לאישור ב</label>
                <select
                  value={headerForm.approval_sent_channel}
                  onChange={(e) => setHeaderForm({ ...headerForm, approval_sent_channel: e.target.value })}
                >
                  <option value="">—</option>
                  {CHANNEL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>האישור התקבל ב</label>
                <select value={headerForm.approved_channel} onChange={(e) => setHeaderForm({ ...headerForm, approved_channel: e.target.value })}>
                  <option value="">—</option>
                  {CHANNEL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label>הערה לאישור</label>
              <input value={headerForm.approval_note} onChange={(e) => setHeaderForm({ ...headerForm, approval_note: e.target.value })} />
            </div>
            {headerError && <div className="error-box">{headerError}</div>}
            <div className="button-row">
              <button type="submit" className="btn" disabled={busy}>
                {busy ? "שומר..." : "שמירה"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {handoffForm && (
        <Modal title={handoffForm.id ? "עריכת מסירה" : "מסירה חדשה"} onClose={() => setHandoffForm(null)}>
          <form onSubmit={saveHandoff}>
            <div className="field">
              <label>מתפרה</label>
              <select value={handoffForm.workshop_id} onChange={(e) => setHandoffForm({ ...handoffForm, workshop_id: e.target.value })}>
                <option value="">בחירה</option>
                {workshops.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-row" style={{ gap: "0.75rem" }}>
              <div className="field">
                <label>נמסר למתפרה</label>
                <input
                  type="datetime-local"
                  value={handoffForm.handed_at}
                  onChange={(e) => setHandoffForm({ ...handoffForm, handed_at: e.target.value })}
                />
              </div>
              <div className="field">
                <label>חזרה צפויה</label>
                <input
                  type="date"
                  value={handoffForm.expected_return}
                  onChange={(e) => setHandoffForm({ ...handoffForm, expected_return: e.target.value })}
                />
              </div>
            </div>
            <div className="field">
              <label>חזר מהמתפרה</label>
              <input
                type="datetime-local"
                value={handoffForm.returned_at}
                onChange={(e) => setHandoffForm({ ...handoffForm, returned_at: e.target.value })}
              />
            </div>
            <div className="form-row" style={{ gap: "0.75rem" }}>
              <div className="field">
                <label>חבילות שהמתפרה הצהירה</label>
                <input
                  inputMode="numeric"
                  value={handoffForm.packages_declared}
                  onChange={(e) => setHandoffForm({ ...handoffForm, packages_declared: e.target.value })}
                />
              </div>
              <div className="field">
                <label>חבילות שנספרו אצלנו</label>
                <input
                  inputMode="numeric"
                  value={handoffForm.packages_counted}
                  onChange={(e) => setHandoffForm({ ...handoffForm, packages_counted: e.target.value })}
                />
              </div>
            </div>
            {handoffForm.packages_declared.trim() !== "" &&
              handoffForm.packages_counted.trim() !== "" &&
              handoffForm.packages_declared.trim() !== handoffForm.packages_counted.trim() && (
                <div className="error-box">יש פער בין החבילות המוצהרות לנספרות. ההזמנה לא תסומן "נמסרה" בלי אישור.</div>
              )}
            <div className="field">
              <label>מי קיבל וספר</label>
              <input value={handoffForm.received_by} onChange={(e) => setHandoffForm({ ...handoffForm, received_by: e.target.value })} />
            </div>
            <div className="field">
              <label>הערות</label>
              <input value={handoffForm.notes} onChange={(e) => setHandoffForm({ ...handoffForm, notes: e.target.value })} />
            </div>
            {handoffError && <div className="error-box">{handoffError}</div>}
            <div className="button-row">
              <button type="submit" className="btn" disabled={busy}>
                {busy ? "שומר..." : "שמירה"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
