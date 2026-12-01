import { useRef, useState } from "react";
import { ApiError } from "../lib/api";
import {
  CONTACT_CATEGORY_LABEL,
  DEADLINE_LABEL,
  DOC_MAX_BYTES,
  DOC_TYPE_LABEL,
  type ContactCategory,
  type DocUploadResult,
  type FleetContact,
  type FleetDocType,
  type FleetVehicle,
  archiveVehicleDoc,
  deleteContact,
  formatContactPhone,
  formatDate,
  getVehicleDocUrl,
  telHref,
  upsertContact,
  uploadVehicleDoc,
  verifyContact,
} from "../lib/fleet";

/* ---------------- Emergency & service phone numbers ---------------- */

type ContactDraft = { id?: string; category: ContactCategory; label: string; phone: string; general: boolean };

export function EmergencyContacts({
  vehicle,
  sessionToken,
  canManage,
  onChanged,
}: {
  vehicle: FleetVehicle;
  sessionToken: string;
  canManage: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const contacts = vehicle.contacts ?? [];
  const [draft, setDraft] = useState<ContactDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const unverified = contacts.filter((c) => !c.verified).length;

  return (
    <div className="fleet-emergency">
      <div className="fleet-emergency-title">📞 טלפונים לחירום ושירות</div>
      {error && <div className="error-box">{error}</div>}
      {unverified > 0 && (
        <div className="fleet-days" style={{ marginBottom: "0.4rem" }}>
          ⚠️ {unverified} מספרים נקראו אוטומטית ממסמך ועדיין לא אושרו — כדאי לבדוק מול המסמך ולאשר.
        </div>
      )}
      {contacts.length === 0 && (
        <p className="muted" style={{ margin: "0.25rem 0" }}>
          אין עדיין מספרים. הם נקראים אוטומטית מפוליסת הביטוח כשמעלים אותה, או שאפשר להוסיף ידנית.
        </p>
      )}
      {contacts.map((c: FleetContact) => (
        <div key={c.id} className="fleet-contact">
          <a className="fleet-contact-call" href={telHref(c.phone)}>
            <span className="fleet-contact-label">
              {c.label}
              {c.vehicle_id === null && <span className="fleet-days"> · כללי</span>}
            </span>
            <span className="mono fleet-contact-phone">{formatContactPhone(c.phone)}</span>
          </a>
          {!c.verified && <span className="fleet-tag fleet-tag-unknown">לבדיקה</span>}
          {canManage && (
            <span className="fleet-contact-actions">
              {!c.verified && (
                <button type="button" className="btn-link" disabled={busy} onClick={() => void run(() => verifyContact(sessionToken, c.id))}>
                  אישור
                </button>
              )}
              <button
                type="button"
                className="btn-link"
                onClick={() =>
                  setDraft({ id: c.id, category: c.category, label: c.label, phone: c.phone, general: c.vehicle_id === null })
                }
              >
                עריכה
              </button>
              <button
                type="button"
                className="btn-link btn-link-danger"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`למחוק את "${c.label}"?`)) void run(() => deleteContact(sessionToken, c.id));
                }}
              >
                מחיקה
              </button>
            </span>
          )}
          {c.notes && c.notes !== c.label && <div className="fleet-days fleet-contact-note">במסמך: {c.notes}</div>}
        </div>
      ))}

      {canManage &&
        (draft ? (
          <form
            className="fleet-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await run(() =>
                upsertContact(sessionToken, {
                  id: draft.id,
                  vehicle_id: draft.general ? null : vehicle.id,
                  category: draft.category,
                  label: draft.label,
                  phone: draft.phone,
                }),
              );
              if (ok) setDraft(null);
            }}
          >
            <div className="form-row">
              <div className="field">
                <label>סוג</label>
                <select
                  value={draft.category}
                  onChange={(e) => {
                    const category = e.target.value as ContactCategory;
                    setDraft({ ...draft, category, label: draft.label || CONTACT_CATEGORY_LABEL[category] });
                  }}
                >
                  {(Object.keys(CONTACT_CATEGORY_LABEL) as ContactCategory[]).map((k) => (
                    <option key={k} value={k}>
                      {CONTACT_CATEGORY_LABEL[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>תיאור</label>
                <input value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} required />
              </div>
              <div className="field">
                <label>טלפון</label>
                <input
                  value={draft.phone}
                  onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                  inputMode="tel"
                  dir="ltr"
                  placeholder="*2626 / 03-0000000"
                  required
                />
              </div>
            </div>
            <label className="checkbox-label" style={{ marginBottom: "0.75rem" }}>
              <input type="checkbox" checked={draft.general} onChange={(e) => setDraft({ ...draft, general: e.target.checked })} />
              מספר כללי לכל הרכבים (למשל סוכן הביטוח)
            </label>
            <div style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
              <button type="submit" className="btn btn-sm" style={{ width: "auto" }} disabled={busy}>
                {busy ? "שומר..." : "שמירה"}
              </button>
              <button type="button" className="btn-link" onClick={() => setDraft(null)}>
                ביטול
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="btn-link"
            style={{ marginTop: "0.4rem" }}
            onClick={() => setDraft({ category: "towing", label: CONTACT_CATEGORY_LABEL.towing, phone: "", general: false })}
          >
            + הוספת מספר
          </button>
        ))}
    </div>
  );
}

/* ---------------- Documents ---------------- */

function describeResult(r: DocUploadResult): string {
  if (!r.parse_ok) return "המסמך נשמר, אבל לא הצלחתי לקרוא אותו אוטומטית — אפשר לעדכן תאריכים ומספרים ידנית.";
  const parts = [`זוהה: ${DOC_TYPE_LABEL[r.doc_type]}`];
  if (r.valid_until) parts.push(`בתוקף עד ${formatDate(r.valid_until)}`);
  if (r.mandatory_valid_until) parts.push(`חובה עד ${formatDate(r.mandatory_valid_until)}`);
  if (r.insurer) parts.push(r.insurer);
  if (r.policy_number) parts.push(`פוליסה ${r.policy_number}`);
  if (r.deadline_updated)
    parts.push(
      "עודכן מועד: " +
        r.deadline_updated
          .split("+")
          .map((k) => DEADLINE_LABEL[k as keyof typeof DEADLINE_LABEL] ?? k)
          .join(" + "),
    );
  if (r.contacts_added) parts.push(`נוספו ${r.contacts_added} טלפונים (לבדיקה ואישור)`);
  return parts.join(" · ");
}

export function VehicleDocuments({
  vehicle,
  sessionToken,
  canManage,
  onChanged,
}: {
  vehicle: FleetVehicle;
  sessionToken: string;
  canManage: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const docs = (vehicle.documents ?? []).filter((d) => d.status !== "archived");
  const current = docs.filter((d) => d.status === "current");
  const replaced = docs.filter((d) => d.status === "replaced");
  const [docType, setDocType] = useState<FleetDocType | "auto">("auto");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DocUploadResult | null>(null);
  const [showOld, setShowOld] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    setError(null);
    setResult(null);
    if (file.size > DOC_MAX_BYTES) {
      setError("הקובץ גדול מ-8MB. אפשר לצלם שוב באיכות נמוכה יותר או לשלוח PDF.");
      return;
    }
    setBusy(true);
    try {
      const r = await uploadVehicleDoc(sessionToken, vehicle.id, file, docType);
      setResult(r);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "העלאת המסמך נכשלה");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function openDoc(id: string) {
    // open the tab synchronously (mobile popup blockers), then point it at the signed URL
    const w = window.open("", "_blank");
    try {
      const url = await getVehicleDocUrl(sessionToken, id);
      if (w) w.location.href = url;
      else window.location.href = url;
    } catch (err) {
      w?.close();
      setError(err instanceof ApiError ? err.message : "לא ניתן לפתוח את המסמך");
    }
  }

  const renderDoc = (d: (typeof docs)[number]) => (
    <div key={d.id} className={`fleet-doc${d.status === "replaced" ? " fleet-doc-old" : ""}`}>
      <div className="fleet-doc-head">
        <span className="fleet-title">{DOC_TYPE_LABEL[d.doc_type]}</span>
        {d.valid_until && (
          <span className="fleet-days">
            {d.valid_from ? `${formatDate(d.valid_from)} – ` : "עד "}
            {formatDate(d.valid_until)}
          </span>
        )}
        <span className="fleet-recipient-actions">
          <button type="button" className="btn-link" onClick={() => void openDoc(d.id)}>
            פתיחה
          </button>
          {canManage && (
            <button
              type="button"
              className="btn-link btn-link-danger"
              disabled={busy}
              onClick={async () => {
                if (!window.confirm("להסיר את המסמך מהכרטיס? (הקובץ נשמר בארכיון)")) return;
                setBusy(true);
                try {
                  await archiveVehicleDoc(sessionToken, d.id);
                  await onChanged();
                } catch (err) {
                  setError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
                } finally {
                  setBusy(false);
                }
              }}
            >
              הסרה
            </button>
          )}
        </span>
      </div>
      <div className="fleet-days">
        {[d.insurer, d.policy_number && `פוליסה ${d.policy_number}`, d.agent && `סוכן: ${d.agent}`].filter(Boolean).join(" · ")}
      </div>
      {d.coverage && <div className="fleet-days">{d.coverage}</div>}
      {d.plate_mismatch && (
        <div className="fleet-tag fleet-tag-red" style={{ marginTop: "0.3rem" }}>
          מספר הרישוי במסמך שונה מהרכב — התאריכים לא עודכנו
        </div>
      )}
      {d.parse_status === "failed" && <div className="fleet-days">לא נקרא אוטומטית</div>}
    </div>
  );

  return (
    <>
      <h3 className="section-title">מסמכים</h3>
      {error && <div className="error-box">{error}</div>}
      {result && (
        <div className={result.plate_mismatch ? "error-box" : "fleet-notice"}>
          {result.plate_mismatch
            ? `שים לב: במסמך מופיע מספר רישוי ${result.plate_in_document} ולא ${vehicle.plate_number}. המסמך נשמר, אבל התאריכים והטלפונים לא עודכנו.`
            : describeResult(result)}
        </div>
      )}
      {current.length === 0 && <p className="muted">אין מסמכים. מומלץ להעלות רישיון רכב, ביטוח חובה ופוליסת מקיף/צד ג׳.</p>}
      {current.map(renderDoc)}
      {replaced.length > 0 && (
        <button type="button" className="btn-link" onClick={() => setShowOld((x) => !x)}>
          {showOld ? "הסתרת" : "הצגת"} מסמכים קודמים ({replaced.length})
        </button>
      )}
      {showOld && replaced.map(renderDoc)}

      {canManage && (
        <div className="fleet-form">
          <div style={{ fontWeight: 700, marginBottom: "0.5rem" }}>העלאת מסמך</div>
          <div className="form-row">
            <div className="field">
              <label>סוג</label>
              <select value={docType} onChange={(e) => setDocType(e.target.value as FleetDocType | "auto")} disabled={busy}>
                <option value="auto">זיהוי אוטומטי</option>
                {(Object.keys(DOC_TYPE_LABEL) as FleetDocType[]).map((k) => (
                  <option key={k} value={k}>
                    {DOC_TYPE_LABEL[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field" style={{ alignSelf: "end" }}>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>
                {busy ? "קורא את המסמך..." : "📎 בחירת קובץ / צילום"}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFile(f);
                }}
              />
            </div>
          </div>
          <p className="fleet-days" style={{ margin: 0 }}>
            PDF או תמונה עד 8MB. המערכת קוראת את המסמך ומעדכנת לבד את תאריך התוקף, מספר הפוליסה וטלפונים לחירום. ההעלאה והקריאה
            לוקחות כחצי דקה.
          </p>
        </div>
      )}
    </>
  );
}
