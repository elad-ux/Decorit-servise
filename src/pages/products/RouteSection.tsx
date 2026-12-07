import { useState } from "react";
import { ApiError } from "../../lib/api";
import { type ProductDetail, addStep, deleteStep, formatDateTime, updateStep } from "../../lib/products";

export default function RouteSection({
  p,
  token,
  canEdit,
  hasTemplate,
  onApplyTemplate,
  onChanged,
}: {
  p: ProductDetail;
  token: string;
  canEdit: boolean;
  hasTemplate: boolean;
  onApplyTemplate: () => Promise<void>;
  onChanged: () => Promise<void>;
}) {
  const [newTitle, setNewTitle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const steps = p.route_steps;
  const done = steps.filter((s) => s.done).length;

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="pf-panel">
      {error && <div className="error-box">{error}</div>}
      {steps.length > 0 && (
        <div className="pf-route-summary">
          <span className={`pf-progress pf-progress-${done === steps.length ? "done" : done ? "progress" : "not_started"} pf-progress-lg`}>
            <span className="pf-progress-bar" style={{ width: `${Math.round((done / steps.length) * 100)}%` }} />
            <span className="pf-progress-text">
              {done} מתוך {steps.length} שלבים הושלמו
            </span>
          </span>
        </div>
      )}
      {steps.length === 0 && (
        <p className="muted">
          אין עדיין שלבים בכרטיס המסלול.
          {hasTemplate && canEdit && " אפשר לטעון את תבנית השלבים של הקטגוריה, או להוסיף שלבים ידנית."}
        </p>
      )}
      <ol className="pf-steps">
        {steps.map((s, i) => (
          <li key={s.id} className={`pf-step${s.done ? " pf-step-done" : ""}`}>
            <label className="pf-step-main">
              <input
                type="checkbox"
                checked={s.done}
                disabled={!canEdit || busy !== null}
                onChange={(e) => run(s.id, () => updateStep(token, s.id, { done: e.target.checked }))}
              />
              <span className="pf-step-title">{s.title}</span>
            </label>
            {s.done && s.done_at && (
              <span className="fleet-days">
                ✓ {s.done_by_name || s.done_by || ""} · {formatDateTime(s.done_at)}
              </span>
            )}
            {canEdit && (
              <span className="pf-step-actions">
                <button type="button" className="btn-link" disabled={i === 0 || busy !== null} onClick={() => run(s.id, () => updateStep(token, s.id, { move: "up" }))} aria-label="הזזה למעלה">
                  ▲
                </button>
                <button
                  type="button"
                  className="btn-link"
                  disabled={i === steps.length - 1 || busy !== null}
                  onClick={() => run(s.id, () => updateStep(token, s.id, { move: "down" }))}
                  aria-label="הזזה למטה"
                >
                  ▼
                </button>
                <button
                  type="button"
                  className="btn-link"
                  disabled={busy !== null}
                  onClick={() => {
                    const t = prompt("שם השלב", s.title);
                    if (t && t.trim() && t.trim() !== s.title) void run(s.id, () => updateStep(token, s.id, { title: t.trim() }));
                  }}
                >
                  ✏️
                </button>
                <button
                  type="button"
                  className="btn-link btn-link-danger"
                  disabled={busy !== null}
                  onClick={() => {
                    if (confirm(`למחוק את השלב "${s.title}"?`)) void run(s.id, () => deleteStep(token, s.id));
                  }}
                >
                  🗑
                </button>
              </span>
            )}
          </li>
        ))}
      </ol>
      {canEdit && (
        <form
          className="toolbar"
          style={{ marginTop: "1rem" }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!newTitle.trim()) return;
            void run("add", async () => {
              await addStep(token, p.id, newTitle.trim());
              setNewTitle("");
            });
          }}
        >
          <input className="input-inline pf-search" placeholder="שלב חדש..." value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
          <button type="submit" className="btn btn-sm" style={{ width: "auto" }} disabled={!newTitle.trim() || busy !== null}>
            + הוספת שלב
          </button>
          {hasTemplate && (
            <button type="button" className="btn-link" disabled={busy !== null} onClick={() => run("tpl", onApplyTemplate)}>
              טעינת תבנית שלבים ל{p.category}
            </button>
          )}
        </form>
      )}
      {hasTemplate && (
        <p className="fleet-days" style={{ marginTop: "0.75rem" }}>
          תבניות השלבים הן נקודת התחלה כללית — יש לוודא מול דרישות מכון התקנים / משרד התקשורת העדכניות לכל מוצר.
        </p>
      )}
    </div>
  );
}
