import { useMemo, useState } from "react";
import Modal from "../../components/Modal";
import { ApiError } from "../../lib/api";
import { FACTORY_ONLY_TYPES, type Panel, type SewingType, calcItem, calcParamsFromSettings } from "../../lib/sewingCalc";
import {
  GATHER_SIDE_OPTIONS,
  HEADING_OPTIONS,
  HEM_OPTIONS,
  SEWING_TYPE_OPTIONS,
  type ItemInput,
  type SewingItem,
  type SewingLookups,
  UNIT_LABEL,
  fmtNum,
} from "../../lib/sewing";

interface Props {
  orderId: string;
  item: SewingItem | null;
  lookups: SewingLookups;
  /** True when the order is past the customer's approval: saving sends it back for approval. */
  resetsApproval: boolean;
  onSave: (input: ItemInput) => Promise<void>;
  onClose: () => void;
}

/** one = a single height; slant = אלכסון, right and left; three = right, center and left. */
type HeightMode = "one" | "slant" | "three";
const HEIGHT_MODES: { value: HeightMode; label: string }[] = [
  { value: "one", label: "גובה אחד" },
  { value: "slant", label: "אלכסון (2 גבהים)" },
  { value: "three", label: "3 גבהים" },
];

interface PanelForm {
  width: string;
  height: string;
  qty: string;
  mode: HeightMode;
  /** Double curtain: the lining's height; empty = same as the fabric. */
  lining: string;
  right: string;
  center: string;
  left: string;
}

const emptyPanel = (): PanelForm => ({ width: "", height: "", qty: "1", mode: "one", lining: "", right: "", center: "", left: "" });
const HEIGHT_SIDES = [
  { key: "right", label: "ימין" },
  { key: "center", label: "אמצע" },
  { key: "left", label: "שמאל" },
] as const;

const num = (s: string): number | null => {
  const t = s.trim().replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

export default function ItemEditor({ orderId, item, lookups, resetsApproval, onSave, onClose }: Props) {
  const [customerFabric, setCustomerFabric] = useState(item?.customer_fabric ?? false);
  const [fabricId, setFabricId] = useState(item?.fabric_id ?? "");
  const [colorId, setColorId] = useState(item?.fabric_color_id ?? "");
  const [fabricText, setFabricText] = useState(item?.fabric_text ?? "");
  const [rollWidth, setRollWidth] = useState(item?.roll_width_m != null ? String(item.roll_width_m) : "");
  const [sewingType, setSewingType] = useState<SewingType>(item?.sewing_type ?? "banana");
  const [fullness, setFullness] = useState(String(item?.fullness ?? 2.5));
  const [ringColor, setRingColor] = useState(item?.ring_color ?? "");
  const [heading, setHeading] = useState(item?.heading ?? "");
  const [hem, setHem] = useState(item?.hem ?? "");
  const [split, setSplit] = useState<"whole" | "split">(item?.split ?? "whole");
  const [gatherSide, setGatherSide] = useState(item?.gather_side ?? "");
  const [panels, setPanels] = useState<PanelForm[]>(
    item?.panels.length
      ? item.panels.map((p) => ({
          width: String(p.width),
          height: String(p.height),
          qty: String(p.qty),
          lining: p.lining_height ? String(p.lining_height) : "",
          mode: !p.heights ? "one" : p.heights.center === undefined ? "slant" : "three",
          right: p.heights ? String(p.heights.right) : "",
          center: p.heights?.center !== undefined ? String(p.heights.center) : "",
          left: p.heights ? String(p.heights.left) : "",
        }))
      : [emptyPanel()],
  );
  const [isDouble, setIsDouble] = useState(item?.is_double ?? false);
  const [liningFabricId, setLiningFabricId] = useState(item?.lining_fabric_id ?? "");
  const [liningColorId, setLiningColorId] = useState(item?.lining_color_id ?? "");
  const [liningFullness, setLiningFullness] = useState(item?.lining_fullness != null ? String(item.lining_fullness) : "");
  const [liningHem, setLiningHem] = useState(item?.is_double ? (item.lining_hem ?? "") : "");
  const [liningFinal, setLiningFinal] = useState(item?.lining_qty_final != null ? String(item.lining_qty_final) : "");
  const [isRepair, setIsRepair] = useState(item?.is_repair ?? false);
  const [fabricFinal, setFabricFinal] = useState(item?.fabric_qty_final != null ? String(item.fabric_qty_final) : "");
  const [sewingFinal, setSewingFinal] = useState(item?.sewing_qty_final != null ? String(item.sewing_qty_final) : "");
  const [notes, setNotes] = useState(item?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fabric = lookups.fabrics.find((f) => f.id === fabricId) ?? null;
  const catalogWidth = !customerFabric && fabric ? (fabric.effective_width_m ?? fabric.roll_width_m) : null;
  const widthUsed = num(rollWidth) ?? catalogWidth;
  const workshop = lookups.workshops.find((w) => w.id === item?.workshop_id) ?? null;
  const factoryOnly = FACTORY_ONLY_TYPES.includes(sewingType);

  const calcParams = useMemo(() => calcParamsFromSettings(lookups.settings), [lookups.settings]);
  const parsedPanels: Panel[] = panels.map((p) => {
    const lining = isDouble ? num(p.lining) : null;
    const base = { width: num(p.width) ?? 0, qty: num(p.qty) ?? 1, ...(lining !== null ? { lining_height: lining } : {}) };
    if (p.mode === "one") return { ...base, height: num(p.height) ?? 0 };
    const heights = {
      right: num(p.right) ?? 0,
      ...(p.mode === "three" ? { center: num(p.center) ?? 0 } : {}),
      left: num(p.left) ?? 0,
    };
    const all = Object.values(heights);
    // The tallest one drives the fabric; 0 while any of them is missing, so the line can't be saved.
    return { ...base, height: all.every((h) => h > 0) ? Math.max(...all) : 0, heights };
  });
  const calc = useMemo(
    () =>
      calcItem({
        sewing_type: sewingType,
        fullness: num(fullness) ?? 1,
        roll_width_m: widthUsed,
        split,
        is_repair: isRepair,
        panels: parsedPanels,
        params: calcParams,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sewingType, fullness, widthUsed, split, isRepair, JSON.stringify(parsedPanels), calcParams],
  );

  const liningFabric = lookups.fabrics.find((f) => f.id === liningFabricId) ?? null;
  const liningWidth = liningFabric ? (liningFabric.effective_width_m ?? liningFabric.roll_width_m) : null;
  const liningCalc = isDouble
    ? calcItem({
        sewing_type: sewingType,
        fullness: num(liningFullness) ?? 1,
        roll_width_m: liningWidth,
        split,
        is_repair: isRepair,
        panels: parsedPanels.map((p) => ({ ...p, height: p.lining_height ?? p.height })),
        params: calcParams,
      })
    : null;
  const liningReady = !!liningFabric && num(liningFullness) !== null;

  /** Switches between one height, a slant (two) and three; the values typed so far carry over. */
  const setMode = (i: number, mode: HeightMode) =>
    setPanels((ps) =>
      ps.map((p, j) => {
        if (j !== i || p.mode === mode) return p;
        if (mode === "one") return { ...p, mode, height: parsedPanels[i].height > 0 ? String(parsedPanels[i].height) : p.height };
        return { ...p, mode, right: p.right || p.height, center: p.center || p.height, left: p.left || p.height };
      }),
    );

  const setPanel = (i: number, k: Exclude<keyof PanelForm, "mode">, v: string) =>
    setPanels((ps) => ps.map((p, j) => (j === i ? { ...p, [k]: v } : p)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!customerFabric && !isRepair && !colorId) return setError("יש לבחור בד וצבע מהקטלוג, או לסמן בד לקוח");
    for (const p of parsedPanels) {
      if (!(p.width > 0) || !(p.height > 0) || !(p.qty >= 1) || !Number.isInteger(p.qty))
        return setError("כל מידה צריכה רוחב, גובה וכמות יחידות שלמה");
    }
    const f = num(fullness);
    if (f === null || f < 1 || f > 4) return setError("פ' צריך להיות בין 1 ל-4");
    const lf = num(liningFullness);
    if (isDouble) {
      if (!liningColorId) return setError("וילון כפול: יש לבחור בד וצבע לבטנה");
      if (lf === null || lf < 1 || lf > 4) return setError("פ' של הבטנה צריך להיות בין 1 ל-4");
      if (panels.some((p) => p.lining.trim() && !((num(p.lining) ?? 0) > 0))) return setError("גובה בטנה לא תקין");
      if (liningFinal.trim() && num(liningFinal) === null) return setError("כמות בטנה לא תקינה");
    }
    if (rollWidth.trim() && num(rollWidth) === null) return setError("רוחב גליל לא תקין");
    if (fabricFinal.trim() && num(fabricFinal) === null) return setError("כמות בד לא תקינה");
    if (sewingFinal.trim() && num(sewingFinal) === null) return setError("כמות תפירה לא תקינה");
    if (factoryOnly && workshop?.kind === "external")
      return setError(`השורה משובצת ל${workshop.name}, ורינג/רומי/דמוי רומי נתפרים רק במפעל. יש לשבץ מחדש למפעל קודם`);

    setSaving(true);
    try {
      await onSave({
        id: item?.id,
        order_id: orderId,
        customer_fabric: customerFabric,
        fabric_id: customerFabric ? null : fabricId || null,
        fabric_color_id: customerFabric ? null : colorId || null,
        fabric_text: fabricText.trim() || undefined,
        roll_width_m: num(rollWidth),
        fullness: f,
        sewing_type: sewingType,
        ring_color: sewingType === "ring" ? ringColor.trim() || undefined : undefined,
        heading: heading || undefined,
        hem: hem || undefined,
        split,
        gather_side: gatherSide || undefined,
        panels: parsedPanels,
        is_repair: isRepair,
        fabric_qty_final: num(fabricFinal),
        is_double: isDouble,
        lining_fabric_id: isDouble ? liningFabricId : null,
        lining_color_id: isDouble ? liningColorId : null,
        lining_fullness: isDouble ? lf : null,
        lining_hem: isDouble ? liningHem || undefined : undefined,
        lining_qty_final: isDouble ? num(liningFinal) : null,
        sewing_qty_final: num(sewingFinal),
        notes: notes.trim() || undefined,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בשמירת השורה");
      setSaving(false);
    }
  }

  // On a double curtain the fullness sits next to its fabric, so it is clear which one it belongs to.
  const fullnessField = (
    <div className="field" style={{ maxWidth: isDouble ? 160 : 120 }}>
      <label>בד פ'</label>
      <input type="number" min={1} max={4} step={0.1} value={fullness} onChange={(e) => setFullness(e.target.value)} />
    </div>
  );

  return (
    <Modal title={item ? `עריכת שורה ${item.line_no}` : "שורת תפירה חדשה"} onClose={onClose} wide>
      <form onSubmit={submit}>
        {resetsApproval && (
          <div className="notice-box">ההזמנה כבר אושרה. שמירה תחזיר אותה לסטטוס "ממתינה לאישור לקוח".</div>
        )}

        <h3 className="section-title">בד</h3>
        <label className="checkbox-label">
          <input type="checkbox" checked={customerFabric} onChange={(e) => setCustomerFabric(e.target.checked)} /> בד לקוח
        </label>
        <label className="checkbox-label">
          <input type="checkbox" checked={isRepair} onChange={(e) => setIsRepair(e.target.checked)} /> תיקון (בלי בד חדש)
        </label>
        <label className="checkbox-label">
          <input type="checkbox" checked={isDouble} onChange={(e) => setIsDouble(e.target.checked)} /> וילון כפול (בד + בטנה, תפורים יחד בראש)
        </label>
        <div className={isDouble ? "sewing-layer" : undefined}>
        {isDouble && <h4>בד (קדמי)</h4>}
        {customerFabric ? (
          <div className="field">
            <label>תיאור הבד</label>
            <input value={fabricText} onChange={(e) => setFabricText(e.target.value)} />
          </div>
        ) : (
          <div className="form-row" style={{ gap: "0.75rem" }}>
            <div className="field">
              <label>בד</label>
              <select
                value={fabricId}
                onChange={(e) => {
                  setFabricId(e.target.value);
                  setColorId("");
                }}
              >
                <option value="">בחירת בד</option>
                {lookups.fabrics.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>צבע</label>
              <select value={colorId} onChange={(e) => setColorId(e.target.value)} disabled={!fabric}>
                <option value="">בחירת צבע</option>
                {fabric?.colors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.color_name}
                    {c.in_stock ? "" : " (חסר במלאי)"}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        <div className="field" style={{ maxWidth: 320 }}>
          <label>רוחב גליל בפועל (מ')</label>
          <input
            inputMode="decimal"
            value={rollWidth}
            placeholder={catalogWidth != null ? `מהקטלוג: ${fmtNum(catalogWidth)}` : "לא מוגדר בקטלוג"}
            onChange={(e) => setRollWidth(e.target.value)}
          />
          {!customerFabric && fabric && catalogWidth == null && !rollWidth.trim() && (
            <small className="muted">לבד הזה עוד אין רוחב גליל בהגדרות. אפשר להזין כאן או בלשונית הגדרות.</small>
          )}
        </div>

        {isDouble && fullnessField}
        </div>
        {isDouble && (
          <div className="sewing-layer">
            <h4>בטנה (אחורית)</h4>
            <div className="form-row" style={{ gap: "0.75rem" }}>
              <div className="field">
                <label>בד הבטנה</label>
                <select
                  value={liningFabricId}
                  onChange={(e) => {
                    setLiningFabricId(e.target.value);
                    setLiningColorId("");
                  }}
                >
                  <option value="">בחירת בד</option>
                  {lookups.fabrics.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>צבע הבטנה</label>
                <select value={liningColorId} onChange={(e) => setLiningColorId(e.target.value)} disabled={!liningFabric}>
                  <option value="">בחירת צבע</option>
                  {liningFabric?.colors.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.color_name}
                      {c.in_stock ? "" : " (חסר במלאי)"}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="form-row" style={{ gap: "0.75rem" }}>
              <div className="field" style={{ maxWidth: 160 }}>
                <label>בטנה פ'</label>
                <input type="number" min={1} max={4} step={0.1} value={liningFullness} onChange={(e) => setLiningFullness(e.target.value)} />
              </div>
              <div className="field" style={{ maxWidth: 260 }}>
                <label>מכפלת הבטנה</label>
                <select value={liningHem} onChange={(e) => setLiningHem(e.target.value)}>
                  <option value="">כמו הבד</option>
                  {HEM_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {liningFabric && liningWidth == null && <small className="muted">לבד הזה עוד אין רוחב גליל. אפשר להגדיר אותו בלשונית הגדרות.</small>}
          </div>
        )}

        <h3 className="section-title">תפירה</h3>
        <div className="form-row" style={{ gap: "0.75rem", flexWrap: "wrap" }}>
          <div className="field">
            <label>סוג תפירה</label>
            <select value={sewingType} onChange={(e) => setSewingType(e.target.value as SewingType)}>
              {SEWING_TYPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          {!isDouble && fullnessField}
          {sewingType === "ring" && (
            <div className="field">
              <label>צבע רינג</label>
              <input value={ringColor} onChange={(e) => setRingColor(e.target.value)} />
            </div>
          )}
          <div className="field">
            <label>שטייף</label>
            <select value={heading} onChange={(e) => setHeading(e.target.value)}>
              <option value="">—</option>
              {HEADING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>מכפלת</label>
            <select value={hem} onChange={(e) => setHem(e.target.value)}>
              <option value="">—</option>
              {HEM_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>שלם / חצוי</label>
            <select value={split} onChange={(e) => setSplit(e.target.value as "whole" | "split")}>
              <option value="whole">שלם</option>
              <option value="split">חצוי</option>
            </select>
          </div>
          <div className="field">
            <label>צד איסוף</label>
            <select value={gatherSide} onChange={(e) => setGatherSide(e.target.value)}>
              <option value="">—</option>
              {GATHER_SIDE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {factoryOnly && <p className="muted">סוג תפירה זה נתפר רק במפעל.</p>}

        <h3 className="section-title">מידות (מטר)</h3>
        <div className={isDouble ? "table-wrap sewing-sizes-double" : "table-wrap"}>
          <table>
            <thead>
              <tr>
                <th>רוחב</th>
                <th>גובה</th>
                {isDouble && <th>גובה בטנה</th>}
                <th>יחידות</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {panels.map((p, i) => (
                <tr key={i}>
                  <td>
                    <input className="input-inline" inputMode="decimal" value={p.width} onChange={(e) => setPanel(i, "width", e.target.value)} />
                  </td>
                  <td>
                    {p.mode !== "one" ? (
                      <div className="sewing-heights">
                        {HEIGHT_SIDES.filter((s) => p.mode === "three" || s.key !== "center").map((s) => (
                          <label key={s.key}>
                            <span>{s.label}</span>
                            <input className="input-inline" inputMode="decimal" value={p[s.key]} onChange={(e) => setPanel(i, s.key, e.target.value)} />
                          </label>
                        ))}
                      </div>
                    ) : (
                      <input className="input-inline" inputMode="decimal" value={p.height} onChange={(e) => setPanel(i, "height", e.target.value)} />
                    )}
                    <div className="sewing-height-modes">
                      {HEIGHT_MODES.map((m) => (
                        <button
                          key={m.value}
                          type="button"
                          className={p.mode === m.value ? "btn-link active" : "btn-link"}
                          aria-pressed={p.mode === m.value}
                          onClick={() => setMode(i, m.value)}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </td>
                  {isDouble && (
                    <td>
                      <input
                        className="input-inline"
                        inputMode="decimal"
                        placeholder="כמו הבד"
                        value={p.lining}
                        onChange={(e) => setPanel(i, "lining", e.target.value)}
                      />
                    </td>
                  )}
                  <td>
                    <input className="input-inline" inputMode="numeric" value={p.qty} onChange={(e) => setPanel(i, "qty", e.target.value)} />
                  </td>
                  <td>
                    {panels.length > 1 && (
                      <button type="button" className="btn-link btn-link-danger" onClick={() => setPanels((ps) => ps.filter((_, j) => j !== i))}>
                        הסרה
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button type="button" className="btn-link" onClick={() => setPanels((ps) => [...ps, emptyPanel()])}>
          + גודל נוסף בשורה
        </button>
        {panels.some((p) => p.mode !== "one") && <p className="muted">בווילון עם כמה גבהים כמות הבד מחושבת לפי הגובה הגדול.</p>}

        <h3 className="section-title">חישוב</h3>
        <div className="callout-info">
          <div>
            כמות בד מחושבת: <strong>{calc.fabric_qty != null ? `${fmtNum(calc.fabric_qty)} מ'` : "—"}</strong>
            {calc.fabric_raw != null && calc.fabric_raw !== calc.fabric_qty && <span className="muted"> (לפני עיגול {fmtNum(calc.fabric_raw)})</span>}
          </div>
          {liningCalc && (
            <div>
              כמות בטנה מחושבת: <strong>{liningReady && liningCalc.fabric_qty != null ? `${fmtNum(liningCalc.fabric_qty)} מ'` : "—"}</strong>
            </div>
          )}
          <div>
            כמות תפירה מחושבת: <strong>{calc.sewing_qty != null ? `${fmtNum(calc.sewing_qty)} ${UNIT_LABEL[calc.sewing_unit]}` : "—"}</strong>
          </div>
          {calc.rings != null && <div>רינגים: {calc.rings}</div>}
          {calc.note && <div className="muted">{calc.note}</div>}
        </div>
        <div className="form-row" style={{ gap: "0.75rem" }}>
          <div className="field">
            <label>כמות בד סופית (ריק = המחושב)</label>
            <input inputMode="decimal" value={fabricFinal} onChange={(e) => setFabricFinal(e.target.value)} />
          </div>
          {isDouble && (
            <div className="field">
              <label>כמות בטנה סופית (ריק = המחושב)</label>
              <input inputMode="decimal" value={liningFinal} onChange={(e) => setLiningFinal(e.target.value)} />
            </div>
          )}
          <div className="field">
            <label>כמות תפירה סופית (ריק = המחושב)</label>
            <input inputMode="decimal" value={sewingFinal} onChange={(e) => setSewingFinal(e.target.value)} />
          </div>
        </div>

        <div className="field">
          <label>הערות</label>
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>

        {error && <div className="error-box">{error}</div>}
        <div className="button-row">
          <button type="submit" className="btn" disabled={saving}>
            {saving ? "שומר..." : "שמירת שורה"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
