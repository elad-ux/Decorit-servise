import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import logoMark from "../../assets/brand/logo-mark-dark.png";
import {
  GATHER_SIDE_OPTIONS,
  HEADING_OPTIONS,
  HEM_OPTIONS,
  SEWING_TYPE_LABEL,
  type SewingItem,
  type SewingOrderDetail,
  UNIT_LABEL,
  finalFabric,
  finalSewing,
  fmtDate,
  fmtNum,
  getOrder,
} from "../../lib/sewing";

const label = (opts: readonly { value: string; label: string }[], v: string | null) => opts.find((o) => o.value === v)?.label ?? "—";

/**
 * The printable order form (טופס הזמנה) for one sewing order: the same fields
 * as the paper pad, one box per sewing line, a summary of fabric and sewing
 * quantities, and room for the customer's approval. Printed from the browser
 * (or saved as PDF there) to send to the decorator. Internal data — which
 * shop sews a line, computed-vs-manual notes, handoffs — stays off the form.
 */
export default function SewingOrderPrint() {
  const { id = "" } = useParams();
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const [order, setOrder] = useState<SewingOrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getOrder(token, id)
      .then(setOrder)
      .catch((err) => setError(err instanceof ApiError ? err.message : "שגיאה בטעינת ההזמנה"));
  }, [token, id]);

  useEffect(() => {
    if (order) document.title = `טופס הזמנה ${order.order_number} · ${order.customer_name}`;
    return () => {
      document.title = "Decorit";
    };
  }, [order]);

  if (error) return <div className="error-box" style={{ margin: "1rem" }}>{error}</div>;
  if (!order) return <p className="muted" style={{ margin: "1rem" }}>טוען...</p>;

  const fabricName = (i: SewingItem) =>
    i.customer_fabric
      ? `בד לקוח${i.fabric_text ? `: ${i.fabric_text}` : ""}`
      : i.fabric_name
        ? `${i.fabric_name} / ${i.color_name ?? "—"}`
        : i.is_repair
          ? "תיקון (בלי בד חדש)"
          : "—";

  const totalFabric = order.items.reduce((s, i) => s + (finalFabric(i) ?? 0), 0);
  const totalWall = order.items.filter((i) => i.sewing_unit === "wall_m").reduce((s, i) => s + (finalSewing(i) ?? 0), 0);
  const totalSqm = order.items.filter((i) => i.sewing_unit === "sqm").reduce((s, i) => s + (finalSewing(i) ?? 0), 0);

  return (
    <div className="sewing-print">
      <div className="sewing-print-toolbar no-print">
        <Link to={`/sewing/${order.id}`} className="btn-link">
          → חזרה להזמנה
        </Link>
        <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => window.print()}>
          הדפסה / שמירה כ-PDF
        </button>
      </div>

      <div className="sewing-print-page">
        <header className="sewing-print-head">
          <div className="sewing-print-brand">
            <img src={logoMark} alt="" />
            <div>
              <div className="sewing-print-company">DECORIT</div>
              <div className="sewing-print-doc">טופס הזמנת תפירה</div>
            </div>
          </div>
          <div className="sewing-print-number">
            <span>מס' הזמנה</span>
            <strong>{order.order_number}</strong>
          </div>
        </header>

        <table className="sewing-print-info">
          <tbody>
            <tr>
              <th>שם המזמין</th>
              <td>{order.customer_name}</td>
              <th>מס' הזמנה לקוח</th>
              <td>{order.customer_order_number || "—"}</td>
            </tr>
            <tr>
              <th>תאריך הזמנה</th>
              <td>{fmtDate(order.order_date)}</td>
              <th>תאריך אספקה משוער</th>
              <td>
                {fmtDate(order.due_date)} <span className="sewing-print-small">({order.sewing_days} ימי עסקים)</span>
              </td>
            </tr>
          </tbody>
        </table>

        {order.items.map((i) => (
          <section key={i.id} className="sewing-print-item">
            <div className="sewing-print-item-head">
              <span>פריט {i.line_no}</span>
              <span>{SEWING_TYPE_LABEL[i.sewing_type]}</span>
            </div>
            <table>
              <tbody>
                <tr>
                  <th>סוג הבד</th>
                  <td colSpan={3}>{fabricName(i)}</td>
                  <th>בד פ'</th>
                  <td>{fmtNum(i.fullness)}</td>
                </tr>
                <tr>
                  <th>שטייף</th>
                  <td>{label(HEADING_OPTIONS, i.heading)}</td>
                  <th>מכפלת</th>
                  <td>{label(HEM_OPTIONS, i.hem)}</td>
                  <th>שלם / חצוי</th>
                  <td>{i.split === "split" ? "חצוי" : "שלם"}</td>
                </tr>
                <tr>
                  <th>צד איסוף</th>
                  <td>{label(GATHER_SIDE_OPTIONS, i.gather_side)}</td>
                  <th>צבע רינג</th>
                  <td>{i.sewing_type === "ring" ? i.ring_color || "—" : "—"}</td>
                  <th>רינגים</th>
                  <td>{i.rings_calc ?? "—"}</td>
                </tr>
                <tr>
                  <th>מידות (רוחב × גובה)</th>
                  <td colSpan={5}>
                    {i.panels.map((p, idx) => (
                      <span key={idx} className="sewing-print-panel">
                        {p.qty > 1 ? `${p.qty} יח' × ` : ""}
                        {fmtNum(p.width)} × {fmtNum(p.height)}
                      </span>
                    ))}
                  </td>
                </tr>
                <tr>
                  <th>כמות בד</th>
                  <td>{fmtNum(finalFabric(i))} מ'</td>
                  <th>כמות תפירה</th>
                  <td colSpan={3}>
                    {fmtNum(finalSewing(i))} {UNIT_LABEL[i.sewing_unit]}
                  </td>
                </tr>
                {i.notes && (
                  <tr>
                    <th>הערות</th>
                    <td colSpan={5}>{i.notes}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </section>
        ))}

        {order.items.length > 0 && (
          <table className="sewing-print-summary">
            <thead>
              <tr>
                <th>פריט</th>
                <th>סוג בד</th>
                <th>כמות בד</th>
                <th>סוג תפירה</th>
                <th>כמות תפירה</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((i) => (
                <tr key={i.id}>
                  <td>{i.line_no}</td>
                  <td>{fabricName(i)}</td>
                  <td>{fmtNum(finalFabric(i))} מ'</td>
                  <td>{SEWING_TYPE_LABEL[i.sewing_type]}</td>
                  <td>
                    {fmtNum(finalSewing(i))} {UNIT_LABEL[i.sewing_unit]}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={2}>סה"כ</th>
                <th>{fmtNum(totalFabric)} מ'</th>
                <th></th>
                <th>
                  {totalWall ? `${fmtNum(totalWall)} מ' קיר` : ""}
                  {totalWall && totalSqm ? " · " : ""}
                  {totalSqm ? `${fmtNum(totalSqm)} מ"ר` : ""}
                </th>
              </tr>
            </tfoot>
          </table>
        )}

        {order.notes && (
          <div className="sewing-print-notes">
            <strong>הערות להזמנה:</strong> {order.notes}
          </div>
        )}

        <footer className="sewing-print-foot">
          <p>המידות והפרטים בטופס זה הם באחריות המזמין. יש לבדוק אותם לפני האישור. לאחר האישור ההזמנה נכנסת לייצור.</p>
          <div className="sewing-print-sign">
            <span>אישור המזמין: שם ____________________</span>
            <span>תאריך ____________</span>
            <span>חתימה ____________________</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
