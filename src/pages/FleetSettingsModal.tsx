import { useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import Modal from "../components/Modal";
import {
  type FleetRecipient,
  type FleetSettingRow,
  deleteRecipient,
  formatPhone,
  getSettings,
  setSetting,
  upsertRecipient,
} from "../lib/fleet";

const SETTING_LABEL: Record<string, string> = {
  alert_days: "ימים לפני מועד לשליחת תזכורת (מופרדים בפסיק)",
  out_of_service_reminder_days: "כל כמה ימים להזכיר על רכב מושבת",
  red_days: "אדום — עד כמה ימים לפני המועד",
  orange_days: "כתום — עד כמה ימים לפני המועד",
};
const SETTING_ORDER = ["alert_days", "out_of_service_reminder_days", "red_days", "orange_days"];

type Draft = { id?: string; name: string; phone: string; notes: string };

export default function FleetSettingsModal({
  sessionToken,
  onClose,
  onChanged,
}: {
  sessionToken: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [recipients, setRecipients] = useState<FleetRecipient[]>([]);
  const [settings, setSettings] = useState<FleetSettingRow[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function load() {
    try {
      const res = await getSettings(sessionToken);
      setRecipients(res.recipients);
      setSettings(res.settings);
      setValues(Object.fromEntries(res.settings.map((s) => [s.key, s.value])));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת ההגדרות");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(fn: () => Promise<unknown>, okText?: string) {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      await fn();
      await load();
      if (okText) setSaved(okText);
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const changedSettings = settings.filter((s) => (values[s.key] ?? "") !== s.value);

  return (
    <Modal title="הגדרות ניהול רכבים" onClose={onClose} wide>
      {error && <div className="error-box">{error}</div>}
      {saved && <div className="fleet-notice">{saved}</div>}

      <h3 className="section-title">מקבלי תזכורות בוואטסאפ</h3>
      <p className="muted" style={{ marginTop: "-0.4rem" }}>
        לא חייבים להיות משתמשים במערכת — מספיק שם ומספר טלפון.
      </p>
      <div className="fleet-recipients">
        {recipients.map((r) => (
          <div key={r.id} className={`fleet-recipient${r.active ? "" : " fleet-recipient-off"}`}>
            <div className="fleet-recipient-head">
              <span className="fleet-title">{r.name}</span>
              <span className="mono">{formatPhone(r.phone)}</span>
              <span className="fleet-recipient-actions">
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => setDraft({ id: r.id, name: r.name, phone: formatPhone(r.phone), notes: r.notes ?? "" })}
                >
                  עריכה
                </button>
                <button
                  type="button"
                  className="btn-link btn-link-danger"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`להסיר את ${r.name} מרשימת התזכורות?`)) {
                      void run(() => deleteRecipient(sessionToken, r.id), "הנמען הוסר");
                    }
                  }}
                >
                  הסרה
                </button>
              </span>
            </div>
            {r.notes && <div className="fleet-days">{r.notes}</div>}
            <div className="fleet-recipient-toggles">
              {(
                [
                  ["notify_deadlines", "מועדים (טסט/ביטוח)"],
                  ["notify_out_of_service", "רכב מושבת"],
                  ["active", "פעיל"],
                ] as const
              ).map(([field, label]) => (
                <label key={field} className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={r[field]}
                    disabled={busy}
                    onChange={(e) =>
                      void run(() => upsertRecipient(sessionToken, { ...r, notes: r.notes ?? "", [field]: e.target.checked }))
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
        ))}
        {recipients.length === 0 && <p className="muted">אין נמענים — אף אחד לא יקבל תזכורות</p>}
      </div>

      {draft ? (
        <form
          className="fleet-form"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(
              () => upsertRecipient(sessionToken, { id: draft.id, name: draft.name, phone: draft.phone, notes: draft.notes }),
              draft.id ? "הנמען עודכן" : "הנמען נוסף",
            );
            if (ok) setDraft(null);
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: "0.6rem" }}>{draft.id ? "עריכת נמען" : "נמען חדש"}</div>
          <div className="form-row">
            <div className="field">
              <label>שם</label>
              <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required />
            </div>
            <div className="field">
              <label>טלפון נייד</label>
              <input
                value={draft.phone}
                onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                inputMode="tel"
                placeholder="050-0000000"
                required
              />
            </div>
            <div className="field">
              <label>הערה (לא חובה)</label>
              <input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} placeholder="למשל: מנהל צי" />
            </div>
          </div>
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
          className="btn btn-sm"
          style={{ width: "auto", marginTop: "0.75rem" }}
          onClick={() => setDraft({ name: "", phone: "", notes: "" })}
        >
          + הוספת נמען
        </button>
      )}

      <h3 className="section-title">תזמון ורמזור</h3>
      <div className="form-row">
        {SETTING_ORDER.filter((k) => settings.some((s) => s.key === k)).map((k) => (
          <div className="field" key={k}>
            <label>{SETTING_LABEL[k]}</label>
            <input value={values[k] ?? ""} onChange={(e) => setValues({ ...values, [k]: e.target.value })} dir="ltr" />
          </div>
        ))}
      </div>
      <button
        type="button"
        className="btn btn-sm"
        style={{ width: "auto" }}
        disabled={busy || changedSettings.length === 0}
        onClick={async () => {
          const ok = await run(async () => {
            for (const s of changedSettings) await setSetting(sessionToken, s.key, values[s.key] ?? "");
          }, "ההגדרות נשמרו");
          if (ok) onChanged();
        }}
      >
        שמירת הגדרות
      </button>
    </Modal>
  );
}
