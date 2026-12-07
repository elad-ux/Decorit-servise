import { useEffect, useState } from "react";
import { ApiError } from "../../lib/api";
import {
  type ProductDetail,
  type ProductSupplierLink,
  type Supplier,
  formatMoney,
  linkSupplier,
  listSuppliers,
  unlinkSupplier,
  upsertSupplier,
  PRICE_UNITS,
} from "../../lib/products";

type SupplierDraft = Partial<Supplier> & { name: string };
const EMPTY: SupplierDraft = { name: "", country: "", contact_name: "", phone: "", email: "", website: "", notes: "" };

export default function SuppliersSection({
  p,
  token,
  canEdit,
  isAdmin,
  onChanged,
}: {
  p: ProductDetail;
  token: string;
  canEdit: boolean;
  isAdmin: boolean;
  onChanged: () => Promise<void>;
}) {
  const [all, setAll] = useState<Supplier[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState("");
  const [itemNo, setItemNo] = useState("");
  const [primary, setPrimary] = useState(false);
  const [newSupplier, setNewSupplier] = useState<SupplierDraft | null>(null);
  const [editSupplier, setEditSupplier] = useState<SupplierDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    try {
      setAll(await listSuppliers(token));
    } catch {
      setAll([]);
    }
  }

  useEffect(() => {
    if (canEdit) void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const linkedIds = new Set(p.suppliers.map((s) => s.supplier.id));
  const available = (all ?? []).filter((s) => !linkedIds.has(s.id));

  async function addLink() {
    const ok = await run(async () => {
      let supplierId = pick;
      if (pick === "__new") {
        if (!newSupplier?.name.trim()) throw new ApiError("חובה למלא שם ספק", 400);
        const s = await upsertSupplier(token, newSupplier);
        supplierId = s.id;
      }
      if (!supplierId) throw new ApiError("בחרו ספק", 400);
      await linkSupplier(token, { product_id: p.id, supplier_id: supplierId, supplier_item_no: itemNo, is_primary: primary || p.suppliers.length === 0 });
    });
    if (ok) {
      setAdding(false);
      setPick("");
      setItemNo("");
      setPrimary(false);
      setNewSupplier(null);
      void loadAll();
    }
  }

  return (
    <div className="pf-panel">
      {error && <div className="error-box">{error}</div>}
      {p.suppliers.length === 0 && <p className="muted">לא קושרו ספקים לתיק.</p>}
      <div className="pf-suppliers">
        {p.suppliers.map((ps) => (
          <SupplierCard
            key={ps.id}
            ps={ps}
            canEdit={canEdit}
            isAdmin={isAdmin}
            busy={busy}
            onEditSupplier={() => setEditSupplier({ ...EMPTY, ...ps.supplier } as SupplierDraft)}
            onSave={(patch) => run(() => linkSupplier(token, { product_id: p.id, supplier_id: ps.supplier.id, supplier_item_no: patch.supplier_item_no ?? ps.supplier_item_no ?? "", is_primary: patch.is_primary ?? ps.is_primary, notes: patch.notes ?? ps.notes ?? "" }))}
            onRemove={() => {
              if (confirm(`להסיר את ${ps.supplier.name} מהתיק?`)) void run(() => unlinkSupplier(token, ps.id));
            }}
          />
        ))}
      </div>

      {canEdit && !adding && (
        <button type="button" className="btn btn-sm" style={{ width: "auto", marginTop: "1rem" }} onClick={() => setAdding(true)}>
          + קישור ספק
        </button>
      )}

      {canEdit && adding && (
        <div className="fleet-form">
          <div className="form-row">
            <div className="field">
              <label htmlFor="sp-pick">ספק</label>
              <select id="sp-pick" value={pick} onChange={(e) => {
                setPick(e.target.value);
                setNewSupplier(e.target.value === "__new" ? { ...EMPTY } : null);
              }}>
                <option value="">— בחרו ספק —</option>
                {available.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.country ? ` (${s.country})` : ""}
                  </option>
                ))}
                <option value="__new">+ ספק חדש...</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="sp-item">מק״ט אצל הספק</label>
              <input id="sp-item" value={itemNo} onChange={(e) => setItemNo(e.target.value)} dir="ltr" />
            </div>
          </div>
          {newSupplier && <SupplierFields draft={newSupplier} onChange={setNewSupplier} />}
          <label className="pf-check" style={{ marginBottom: "0.75rem" }}>
            <input type="checkbox" checked={primary || p.suppliers.length === 0} disabled={p.suppliers.length === 0} onChange={(e) => setPrimary(e.target.checked)} />
            ספק עיקרי (מוצג בכרטיסייה)
          </label>
          <div className="pf-actions">
            <button type="button" className="btn btn-sm" style={{ width: "auto" }} disabled={busy || !pick} onClick={addLink}>
              {busy ? "שומר..." : "קישור"}
            </button>
            <button type="button" className="btn-link" onClick={() => setAdding(false)}>
              ביטול
            </button>
          </div>
        </div>
      )}

      {editSupplier && (
        <div className="fleet-form">
          <h3 className="section-title" style={{ marginTop: 0 }}>
            פרטי הספק — {editSupplier.name}
          </h3>
          <p className="fleet-days">שינוי כאן מעדכן את הספק בכל התיקים שהוא מקושר אליהם.</p>
          <SupplierFields draft={editSupplier} onChange={setEditSupplier} />
          <div className="pf-actions">
            <button
              type="button"
              className="btn btn-sm"
              style={{ width: "auto" }}
              disabled={busy || !editSupplier.name.trim()}
              onClick={async () => {
                if (await run(() => upsertSupplier(token, editSupplier))) {
                  setEditSupplier(null);
                  void loadAll();
                }
              }}
            >
              שמירה
            </button>
            <button type="button" className="btn-link" onClick={() => setEditSupplier(null)}>
              ביטול
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SupplierFields({ draft, onChange }: { draft: SupplierDraft; onChange: (d: SupplierDraft) => void }) {
  const set = (k: keyof Supplier) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...draft, [k]: e.target.value });
  return (
    <>
      <div className="form-row">
        <div className="field">
          <label>שם הספק *</label>
          <input value={draft.name ?? ""} onChange={set("name")} />
        </div>
        <div className="field">
          <label>מדינה</label>
          <input value={draft.country ?? ""} onChange={set("country")} />
        </div>
        <div className="field">
          <label>איש קשר</label>
          <input value={draft.contact_name ?? ""} onChange={set("contact_name")} />
        </div>
      </div>
      <div className="form-row">
        <div className="field">
          <label>טלפון / וואטסאפ</label>
          <input value={draft.phone ?? ""} onChange={set("phone")} dir="ltr" />
        </div>
        <div className="field">
          <label>אימייל</label>
          <input value={draft.email ?? ""} onChange={set("email")} dir="ltr" type="email" />
        </div>
        <div className="field">
          <label>אתר</label>
          <input value={draft.website ?? ""} onChange={set("website")} dir="ltr" />
        </div>
      </div>
      <div className="field">
        <label>הערות</label>
        <textarea rows={2} value={draft.notes ?? ""} onChange={set("notes")} />
      </div>
    </>
  );
}

function SupplierCard({
  ps,
  canEdit,
  isAdmin,
  busy,
  onEditSupplier,
  onSave,
  onRemove,
}: {
  ps: ProductSupplierLink;
  canEdit: boolean;
  isAdmin: boolean;
  busy: boolean;
  onEditSupplier: () => void;
  onSave: (patch: { supplier_item_no?: string; is_primary?: boolean; notes?: string }) => Promise<boolean>;
  onRemove: () => void;
}) {
  const s = ps.supplier;
  const [editing, setEditing] = useState(false);
  const [itemNo, setItemNo] = useState(ps.supplier_item_no ?? "");
  const [notes, setNotes] = useState(ps.notes ?? "");
  const current = ps.prices?.[0];
  const web = s.website ? (/^https?:\/\//i.test(s.website) ? s.website : `https://${s.website}`) : null;
  return (
    <div className={`pf-supplier${ps.is_primary ? " pf-supplier-primary" : ""}`}>
      <div className="pf-supplier-head">
        <span className="fleet-title">🏭 {s.name}</span>
        {ps.is_primary && <span className="fleet-tag fleet-tag-green">ספק עיקרי</span>}
        {s.country && <span className="fleet-days">{s.country}</span>}
        {isAdmin && current && (
          <span className="pf-supplier-price">
            {formatMoney(current.price, current.currency)} {PRICE_UNITS[current.price_unit] ?? ""}
            {current.incoterm ? ` · ${current.incoterm}` : ""}
          </span>
        )}
      </div>
      {editing ? (
        <div className="form-row" style={{ marginTop: "0.5rem" }}>
          <div className="field">
            <label>מק״ט אצל הספק</label>
            <input value={itemNo} onChange={(e) => setItemNo(e.target.value)} dir="ltr" />
          </div>
          <div className="field">
            <label>הערות לקשר הזה</label>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>
      ) : (
        <div className="pf-supplier-lines">
          {ps.supplier_item_no && (
            <div>
              מק״ט ספק: <span className="mono">{ps.supplier_item_no}</span>
            </div>
          )}
          {s.contact_name && <div>איש קשר: {s.contact_name}</div>}
          {s.phone && (
            <div>
              טלפון: <a href={`tel:${s.phone.replace(/[^0-9+]/g, "")}`} className="mono">{s.phone}</a>
            </div>
          )}
          {s.email && (
            <div>
              אימייל: <a href={`mailto:${s.email}`} className="mono">{s.email}</a>
            </div>
          )}
          {web && (
            <div>
              אתר: <a href={web} target="_blank" rel="noreferrer" className="mono">{s.website}</a>
            </div>
          )}
          {ps.notes && <div className="fleet-days">{ps.notes}</div>}
          {s.notes && <div className="fleet-days">{s.notes}</div>}
        </div>
      )}
      {canEdit && (
        <div className="pf-actions" style={{ marginTop: "0.5rem" }}>
          {editing ? (
            <>
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: "auto" }}
                disabled={busy}
                onClick={async () => {
                  if (await onSave({ supplier_item_no: itemNo, notes })) setEditing(false);
                }}
              >
                שמירה
              </button>
              <button type="button" className="btn-link" onClick={() => setEditing(false)}>
                ביטול
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn-link" onClick={() => setEditing(true)}>
                ✏️ מק״ט / הערות
              </button>
              <button type="button" className="btn-link" onClick={onEditSupplier}>
                פרטי הספק
              </button>
              {!ps.is_primary && (
                <button type="button" className="btn-link" disabled={busy} onClick={() => void onSave({ is_primary: true })}>
                  הגדרה כעיקרי
                </button>
              )}
              <button type="button" className="btn-link btn-link-danger" disabled={busy} onClick={onRemove}>
                הסרה
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
