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
  finalFabric,
  fmtDate,
  fmtNum,
  getOrder,
  panelsText,
} from "../../lib/sewing";
import type { Panel } from "../../lib/sewingCalc";

const label = (opts: readonly { value: string; label: string }[], v: string | null) => opts.find((o) => o.value === v)?.label ?? "—";

/** Lines sewn the same way from the same fabric share one frame; whole/split, sizes and gather side may differ. */
interface PrintGroup {
  key: string;
  items: SewingItem[];
}

const fabricKey = (i: SewingItem) =>
  JSON.stringify([i.customer_fabric, i.fabric_id, i.fabric_color_id, (i.fabric_text ?? "").trim()]);

function groupItems(items: SewingItem[]): PrintGroup[] {
  const groups = new Map<string, PrintGroup>();
  for (const i of items) {
    const key = JSON.stringify([
      fabricKey(i),
      i.is_repair,
      i.sewing_type,
      Number(i.fullness),
      i.heading,
      i.hem,
      i.sewing_type === "ring" ? i.ring_color : null,
    ]);
    const g = groups.get(key);
    if (g) g.items.push(i);
    else groups.set(key, { key, items: [i] });
  }
  return [...groups.values()];
}

/**
 * One curtain drawn as the letter ח (2 × 3 cm): width above, height below, a
 * dashed middle line when split. A curtain with three heights shows each one
 * under its place: right leg, middle, left leg; a slanted one (אלכסון) has
 * only the two sides, legs of different length and a sloping line between them.
 * The slope is schematic: it shows which side is longer, not the true ratio.
 */
function CurtainMark({ panel, split, gather }: { panel: Panel; split: boolean; gather: string | null }) {
  const { width, height, heights } = panel;
  const slant = !!heights && heights.center === undefined;
  const right = slant && heights.right < heights.left ? 21 : 29.5;
  const left = slant && heights.left < heights.right ? 21 : 29.5;
  return (
    <div className={heights ? "sewing-print-mark sewing-print-mark-3" : "sewing-print-mark"}>
      <span className="sewing-print-dim">{fmtNum(width)}</span>
      <svg viewBox="0 0 20 30" role="img" aria-label={split ? "וילון חצוי" : "וילון שלם"}>
        <path
          d={slant ? `M1 ${left} V1 H19 V${right} Z` : "M1 30 V1 H19 V30"}
          fill="none"
          stroke="#111"
          strokeWidth="0.9"
          strokeLinejoin="round"
        />
        {split && <path d={`M10 1.5 V${slant ? (left + right) / 2 : 30}`} fill="none" stroke="#111" strokeWidth="0.6" strokeDasharray="2 1.5" />}
      </svg>
      {heights ? (
        <div className="sewing-print-dim3">
          <span className={right < left ? "sewing-print-short" : undefined}>{fmtNum(heights.right)}</span>
          <span>{heights.center === undefined ? "" : fmtNum(heights.center)}</span>
          <span className={left < right ? "sewing-print-short" : undefined}>{fmtNum(heights.left)}</span>
        </div>
      ) : (
        <span className="sewing-print-dim">{fmtNum(height)}</span>
      )}
      {slant && <span className="sewing-print-small">אלכסון</span>}
      {gather && <span className="sewing-print-small">איסוף: {gather}</span>}
    </div>
  );
}

/**
 * The printable order form (טופס הזמנה) for one sewing order. Lines with the
 * same fabric and sewing share one frame, with a ח drawn per curtain; fabric
 * totals sit in one table at the side. The seamstress and package count are
 * blank boxes filled in by hand. Internal data — which shop sews a line, wall
 * metres, computed-vs-manual notes, handoffs — stays off the form.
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

  const groups = groupItems(order.items);

  // Each fabric + color once, with the quantity of the whole order.
  const fabrics = new Map<string, { name: string; qty: number }>();
  for (const i of order.items) {
    const qty = finalFabric(i);
    if (qty === null || qty === undefined) continue;
    const row = fabrics.get(fabricKey(i)) ?? { name: fabricName(i), qty: 0 };
    row.qty += Number(qty);
    fabrics.set(fabricKey(i), row);
  }
  const fabricRows = [...fabrics.values()];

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
          <div className="sewing-print-fill sewing-print-fill-name">
            <span>שם התופרת</span>
          </div>
          <div className="sewing-print-fill">
            <span>כמות חבילות</span>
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

        <div className="sewing-print-body">
          <div className="sewing-print-groups">
            {groups.map(({ key, items }) => {
              const i = items[0];
              const rings = items.reduce((sum, x) => sum + (x.rings_calc ?? 0), 0);
              return (
                <section key={key} className="sewing-print-item">
                  <div className="sewing-print-item-head">
                    <span>{fabricName(i)}</span>
                    <span>{SEWING_TYPE_LABEL[i.sewing_type]}</span>
                  </div>
                  <div className="sewing-print-spec">
                    <span>בד פ' {fmtNum(i.fullness)}</span>
                    {i.heading && <span>{label(HEADING_OPTIONS, i.heading)}</span>}
                    {i.hem && <span>{label(HEM_OPTIONS, i.hem)}</span>}
                    {i.sewing_type === "ring" && <span>צבע רינג: {i.ring_color || "—"}</span>}
                    {rings > 0 && <span>רינגים: {rings}</span>}
                    {i.is_repair && <span>תיקון</span>}
                  </div>
                  <div className="sewing-print-marks">
                    {items.flatMap((x) =>
                      x.panels.flatMap((p, pi) =>
                        Array.from({ length: Math.max(1, Number(p.qty) || 1) }, (_, n) => (
                          <CurtainMark
                            key={`${x.id}-${pi}-${n}`}
                            panel={p}
                            split={x.split === "split"}
                            gather={x.gather_side ? label(GATHER_SIDE_OPTIONS, x.gather_side) : null}
                          />
                        )),
                      ),
                    )}
                  </div>
                  {items
                    .filter((x) => x.notes)
                    .map((x) => (
                      <div key={x.id} className="sewing-print-item-note">
                        <strong>הערה{items.length > 1 ? ` (${panelsText(x.panels)})` : ""}:</strong> {x.notes}
                      </div>
                    ))}
                </section>
              );
            })}
          </div>

          {fabricRows.length > 0 && (
            <table className="sewing-print-summary">
              <thead>
                <tr>
                  <th>סוג בד</th>
                  <th>כמות</th>
                </tr>
              </thead>
              <tbody>
                {fabricRows.map((r) => (
                  <tr key={r.name}>
                    <td>{r.name}</td>
                    <td className="sewing-print-qty">{fmtNum(r.qty)} מ'</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {order.notes && (
          <div className="sewing-print-notes">
            <strong>הערות להזמנה:</strong> {order.notes}
          </div>
        )}

        <footer className="sewing-print-foot">
          <p className="sewing-print-hold">ההזמנה לא תישלח לעבודה עד לקבלת אישור המידות מהלקוח.</p>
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
