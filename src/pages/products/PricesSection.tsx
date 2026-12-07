import { useEffect, useState } from "react";
import { ApiError } from "../../lib/api";
import {
  CURRENCIES,
  INCOTERMS,
  PRICE_UNITS,
  type PriceChange,
  type PricePoint,
  type ProductDetail,
  type ProductSupplierLink,
  addPrice,
  deletePrice,
  formatDate,
  formatMoney,
  pctText,
  priceAnalysis,
  shiftDays,
  todayIso,
} from "../../lib/products";

type Analysis = Awaited<ReturnType<typeof priceAnalysis>>;

const PRESETS: { label: string; days: number | "year" | "all" }[] = [
  { label: "3 חודשים", days: 91 },
  { label: "6 חודשים", days: 182 },
  { label: "12 חודשים", days: 365 },
  { label: "מתחילת השנה", days: "year" },
  { label: "מתחילת הרישום", days: "all" },
];

export default function PricesSection({ p, token, onChanged }: { p: ProductDetail; token: string; onChanged: () => Promise<void> }) {
  const [to, setTo] = useState(todayIso());
  const [from, setFrom] = useState(shiftDays(todayIso(), -365));
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const earliest = p.suppliers
    .flatMap((s) => s.prices ?? [])
    .map((x) => x.valid_from)
    .sort()[0];

  async function analyze(f = from, t = to) {
    setLoading(true);
    setError(null);
    try {
      setAnalysis(await priceAnalysis(token, p.id, f, t));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הניתוח נכשל");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void analyze();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p]);

  function preset(d: number | "year" | "all") {
    const t = todayIso();
    const f = d === "year" ? `${t.slice(0, 4)}-01-01` : d === "all" ? earliest ?? shiftDays(t, -365) : shiftDays(t, -d);
    setFrom(f);
    setTo(t);
    void analyze(f, t);
  }

  if (p.suppliers.length === 0) {
    return (
      <div className="pf-panel">
        <p className="muted">כדי לרשום מחירים צריך קודם לקשר ספק בלשונית ״ספקים״.</p>
      </div>
    );
  }

  return (
    <div className="pf-panel">
      <p className="fleet-days">🔒 הלשונית הזו, המחירים, החשבוניות והצעות המחיר גלויים רק למנהל מערכת.</p>
      {error && <div className="error-box">{error}</div>}

      <h2 className="section-title">ניתוח מגמת מחיר</h2>
      <div className="toolbar">
        <label className="pf-check">
          מ-
          <input type="date" className="input-inline" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="pf-check">
          עד
          <input type="date" className="input-inline" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button type="button" className="btn btn-sm" style={{ width: "auto" }} disabled={loading} onClick={() => analyze()}>
          {loading ? "מחשב..." : "חישוב"}
        </button>
      </div>
      <div className="chip-row" style={{ marginBottom: "1rem" }}>
        {PRESETS.map((x) => (
          <button key={x.label} type="button" className="chip chip-sm" onClick={() => preset(x.days)}>
            {x.label}
          </button>
        ))}
      </div>
      {analysis && (
        <div className="pf-analysis">
          {analysis.suppliers.map((s) => (
            <AnalysisCard key={s.product_supplier_id} name={s.supplier} primary={s.is_primary} a={s.analysis} from={analysis.from} to={analysis.to} />
          ))}
        </div>
      )}

      <h2 className="section-title">רישום והיסטוריית מחירים</h2>
      {p.suppliers.map((ps) => (
        <SupplierPrices key={ps.id} ps={ps} p={p} token={token} onChanged={onChanged} />
      ))}
    </div>
  );
}

function AnalysisCard({ name, primary, a, from, to }: { name: string; primary: boolean; a: PriceChange; from: string; to: string }) {
  const pct = a.change_pct;
  const dir = pct === null || pct === undefined ? "" : pct > 0 ? "up" : pct < 0 ? "down" : "flat";
  return (
    <div className="pf-analysis-card">
      <div className="pf-supplier-head">
        <span className="fleet-title">{name}</span>
        {primary && <span className="fleet-tag fleet-tag-green">עיקרי</span>}
      </div>
      {a.status === "no_data" && <p className="muted">אין מחירים בטווח {formatDate(from)}–{formatDate(to)}.</p>}
      {a.status !== "no_data" && a.start && a.end && (
        <>
          <div className="pf-analysis-main">
            <div>
              <div className="fleet-days">התחלה · {formatDate(a.start.date)}</div>
              <div className="pf-analysis-price">{formatMoney(a.start.price, a.start.currency)}</div>
            </div>
            <span className="pf-analysis-arrow">←</span>
            <div>
              <div className="fleet-days">סוף · {formatDate(a.end.date)}</div>
              <div className="pf-analysis-price">{formatMoney(a.end.price, a.end.currency)}</div>
            </div>
            {a.status === "ok" && (
              <div className={`pf-analysis-pct pf-trend-${dir}`}>
                {dir === "up" ? "▲" : dir === "down" ? "▼" : "■"} {pctText(pct)}
                <div className="fleet-days">
                  {a.change_abs !== null && a.change_abs !== undefined && `${a.change_abs > 0 ? "+" : ""}${formatMoney(a.change_abs, a.end.currency)}`}
                </div>
              </div>
            )}
          </div>
          {a.status === "single_price" && <p className="fleet-days">רק מחיר אחד בתוקף בטווח — אין שינוי לחשב.</p>}
          {a.status === "not_comparable" && (
            <p className="pf-warn">
              ⚠️ לא ניתן לחשב אחוז: בתוך הטווח השתנו המטבע / היחידה / תנאי המסירה
              {a.breaks?.map((b) => ` (ב-${formatDate(b.date)}: ${sigText(b.from)} → ${sigText(b.to)})`).join("")}. חשוב להשוות רק מחירים באותם תנאים — אפשר לצמצם את הטווח לאחרי השינוי.
            </p>
          )}
          {a.start_fallback && <p className="fleet-days">אין מחיר בתוקף בתאריך ההתחלה — ההשוואה מהמחיר הראשון בטווח ({formatDate(a.start.date)}).</p>}
          {a.min && a.max && a.status !== "single_price" && (
            <p className="fleet-days">
              מינימום {formatMoney(a.min.price, a.end.currency)} ({formatDate(a.min.date)}) · מקסימום {formatMoney(a.max.price, a.end.currency)} ({formatDate(a.max.date)}) · {a.updates} עדכוני מחיר
            </p>
          )}
          {a.series && a.series.length > 1 && <StepChart series={a.series} from={from} to={to} />}
        </>
      )}
    </div>
  );
}

function sigText(sig: string) {
  const [cur, unit, inc] = sig.split("|");
  return [cur, PRICE_UNITS[unit] ?? unit, inc === "-" ? null : inc].filter(Boolean).join(" ");
}

/** Price "in force" over time — a step line, since a price holds until the next update. */
function StepChart({ series, from, to }: { series: PricePoint[]; from: string; to: string }) {
  const W = 560;
  const H = 150;
  const pad = { l: 46, r: 12, t: 12, b: 24 };
  const t0 = new Date(from).getTime();
  const t1 = new Date(to).getTime();
  const span = Math.max(1, t1 - t0);
  const prices = series.map((s) => s.price);
  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  if (lo === hi) {
    lo = lo * 0.9;
    hi = hi * 1.1 || 1;
  }
  const x = (d: string) => pad.l + (Math.min(Math.max(new Date(d).getTime(), t0), t1) - t0) / span * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  let path = "";
  series.forEach((s, i) => {
    const xi = x(i === 0 && new Date(s.date).getTime() < t0 ? from : s.date);
    path += i === 0 ? `M${xi},${y(s.price)}` : `H${xi}V${y(s.price)}`;
  });
  path += `H${x(to)}`;
  const cur = series[series.length - 1].currency;
  return (
    <svg className="pf-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="גרף מחיר לאורך הטווח" style={{ direction: "ltr" }}>
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="pf-chart-axis" />
      <text x={pad.l - 6} y={y(hi) + 4} textAnchor="end" className="pf-chart-label">
        {formatMoney(hi, cur)}
      </text>
      <text x={pad.l - 6} y={y(lo) + 4} textAnchor="end" className="pf-chart-label">
        {formatMoney(lo, cur)}
      </text>
      <text x={pad.l} y={H - 6} className="pf-chart-label">
        {formatDate(from)}
      </text>
      <text x={W - pad.r} y={H - 6} textAnchor="end" className="pf-chart-label">
        {formatDate(to)}
      </text>
      <path d={path} className="pf-chart-line" />
      {series.map((s, i) => (
        <circle key={i} cx={x(i === 0 && new Date(s.date).getTime() < t0 ? from : s.date)} cy={y(s.price)} r={3.5} className="pf-chart-dot">
          <title>
            {formatDate(s.date)} · {formatMoney(s.price, s.currency)}
          </title>
        </circle>
      ))}
    </svg>
  );
}

function SupplierPrices({ ps, p, token, onChanged }: { ps: ProductSupplierLink; p: ProductDetail; token: string; onChanged: () => Promise<void> }) {
  const last = ps.prices?.[0];
  const [adding, setAdding] = useState(false);
  const [price, setPrice] = useState("");
  const [currency, setCurrency] = useState(last?.currency ?? "USD");
  const [unit, setUnit] = useState(last?.price_unit ?? "unit");
  const [incoterm, setIncoterm] = useState(last?.incoterm ?? "");
  const [moq, setMoq] = useState("");
  const [validFrom, setValidFrom] = useState(todayIso());
  const [sourceDoc, setSourceDoc] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const priceDocs = p.documents.filter((d) => ["invoice", "quote"].includes(d.doc_type));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const n = Number(price.replace(",", "."));
    if (!Number.isFinite(n) || n < 0) {
      setError("מחיר לא תקין");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await addPrice(token, {
        product_supplier_id: ps.id,
        price: n,
        currency,
        price_unit: unit,
        incoterm: incoterm || undefined,
        moq: moq ? Number(moq) : null,
        valid_from: validFrom,
        source_document_id: sourceDoc || undefined,
        notes,
      });
      setAdding(false);
      setPrice("");
      setNotes("");
      setMoq("");
      setSourceDoc("");
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שמירת המחיר נכשלה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pf-price-block">
      <div className="pf-supplier-head">
        <span className="fleet-title">🏭 {ps.supplier.name}</span>
        {last && (
          <span className="pf-supplier-price">
            נוכחי: {formatMoney(last.price, last.currency)} {PRICE_UNITS[last.price_unit] ?? ""}
            {last.incoterm ? ` · ${last.incoterm}` : ""}
          </span>
        )}
        {!adding && (
          <button type="button" className="btn-link" style={{ marginInlineStart: "auto" }} onClick={() => setAdding(true)}>
            + מחיר חדש
          </button>
        )}
      </div>
      {error && <div className="error-box">{error}</div>}
      {adding && (
        <form className="fleet-form" onSubmit={save}>
          <div className="form-row">
            <div className="field">
              <label>מחיר *</label>
              <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} dir="ltr" required autoFocus />
            </div>
            <div className="field">
              <label>מטבע</label>
              <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>יחידה</label>
              <select value={unit} onChange={(e) => setUnit(e.target.value)}>
                {Object.entries(PRICE_UNITS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>תנאי מסירה</label>
              <select value={incoterm} onChange={(e) => setIncoterm(e.target.value)}>
                <option value="">—</option>
                {INCOTERMS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="form-row">
            <div className="field">
              <label>בתוקף מתאריך</label>
              <input type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} max={todayIso()} />
            </div>
            <div className="field">
              <label>כמות מינימום (MOQ)</label>
              <input inputMode="numeric" value={moq} onChange={(e) => setMoq(e.target.value.replace(/\D/g, ""))} dir="ltr" />
            </div>
            <div className="field">
              <label>מסמך מקור</label>
              <select value={sourceDoc} onChange={(e) => setSourceDoc(e.target.value)}>
                <option value="">—</option>
                {priceDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label>הערה</label>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {last && (currency !== last.currency || unit !== last.price_unit || (incoterm || null) !== last.incoterm) && (
            <p className="pf-warn">⚠️ התנאים שונים מהמחיר הקודם — ניתוח האחוזים לא ישווה ביניהם.</p>
          )}
          <div className="pf-actions">
            <button type="submit" className="btn btn-sm" style={{ width: "auto" }} disabled={busy || !price}>
              {busy ? "שומר..." : "שמירת מחיר"}
            </button>
            <button type="button" className="btn-link" onClick={() => setAdding(false)}>
              ביטול
            </button>
          </div>
        </form>
      )}
      {ps.prices && ps.prices.length > 0 ? (
        <div className="table-wrap" style={{ marginTop: "0.5rem" }}>
          <table>
            <thead>
              <tr>
                <th>בתוקף מ-</th>
                <th>מחיר</th>
                <th>שינוי</th>
                <th>תנאים</th>
                <th>הערה</th>
                <th>נרשם ע״י</th>
                <th aria-label="פעולות" />
              </tr>
            </thead>
            <tbody>
              {ps.prices.map((r, i) => {
                const prev = ps.prices![i + 1];
                const same = prev && prev.currency === r.currency && prev.price_unit === r.price_unit && prev.incoterm === r.incoterm;
                const pct = same && prev.price > 0 ? Math.round(((r.price - prev.price) / prev.price) * 1000) / 10 : null;
                const doc = r.source_document_id ? p.documents.find((d) => d.id === r.source_document_id) : null;
                return (
                  <tr key={r.id}>
                    <td>{formatDate(r.valid_from)}</td>
                    <td className="mono">{formatMoney(r.price, r.currency)}</td>
                    <td>
                      {pct !== null ? (
                        <span className={`pf-trend pf-trend-${pct > 0 ? "up" : pct < 0 ? "down" : "flat"}`}>{pctText(pct)}</span>
                      ) : (
                        <span className="fleet-days">{prev ? "תנאים שונים" : "—"}</span>
                      )}
                    </td>
                    <td className="fleet-days">
                      {PRICE_UNITS[r.price_unit] ?? r.price_unit}
                      {r.incoterm ? ` · ${r.incoterm}` : ""}
                      {r.moq ? ` · MOQ ${r.moq}` : ""}
                    </td>
                    <td className="fleet-days" style={{ whiteSpace: "normal" }}>
                      {r.notes}
                      {doc ? `${r.notes ? " · " : ""}📎 ${doc.title}` : ""}
                    </td>
                    <td className="fleet-days">{r.created_by_name ?? ""}</td>
                    <td>
                      <button
                        type="button"
                        className="btn-link btn-link-danger"
                        onClick={async () => {
                          if (!confirm(`למחוק את המחיר מ-${formatDate(r.valid_from)}? המחיקה נרשמת בהיסטוריה.`)) return;
                          try {
                            await deletePrice(token, r.id);
                            await onChanged();
                          } catch (err) {
                            setError(err instanceof ApiError ? err.message : "המחיקה נכשלה");
                          }
                        }}
                      >
                        🗑
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        !adding && <p className="muted">אין מחירים רשומים לספק הזה.</p>
      )}
    </div>
  );
}
