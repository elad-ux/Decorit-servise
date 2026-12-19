import { useMemo, useState } from "react";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import { useSewing } from "../../components/SewingLayout";
import { addHoliday, deleteHoliday, fmtDate, fmtNum, setFabricWidth, setSetting, upsertWorkshop } from "../../lib/sewing";

const SETTING_FIELDS: { key: string; label: string; hint: string }[] = [
  { key: "order_year_digit", label: "ספרת שנה במספר ההזמנה", hint: "auto = הספרה האחרונה של שנת ההזמנה (2027 = 7). אפשר לקבוע ספרה אחת קבועה" },
  { key: "order_next_seq", label: "המספר הרץ הבא", hint: "ממשיך את הפנקס ולא מתחיל מחדש בתחילת שנה. 7020 עם ספרת שנה 7 = 77020" },
  { key: "default_sewing_days", label: "ימי תפירה ללקוח", hint: "ימי עסקים מקבלת ההזמנה. שישי, שבת וחגים לא נספרים" },
  { key: "factory_daily_min_wall_m", label: "קיבולת מפעל: מינימום מטר קיר ליום", hint: "" },
  { key: "factory_daily_max_wall_m", label: "קיבולת מפעל: מקסימום מטר קיר ליום", hint: "" },
];

const CALC_FIELDS: { key: string; label: string; hint: string }[] = [
  { key: "calc_curtain_height_add_m", label: "וילון: תוספת לגובה (מכפלה + כותרת)", hint: "פלדים, שטוח, רינג, סרט כיווץ. בד גבוה = רוחב הגליל לפחות הגובה ועוד התוספת" },
  { key: "calc_roman_height_add_m", label: "רומי: תוספת לגובה", hint: "בבד צר כל רוחב הוא הגובה ועוד התוספת. גם הסף לבד גבוה ברומי" },
  { key: "calc_roman_width_add_m", label: "רומי: תוספת לרוחב", hint: "לכל יחידה" },
  { key: "calc_faux_roman_width_add_m", label: "דמוי רומי: תוספת לרוחב", hint: "לכל יחידה" },
  { key: "calc_ring_spacing_m", label: "רינג: מרווח בין טבעות", hint: "מספר הטבעות מעוגל למספר זוגי בכל חלק" },
];

export default function SewingSettings() {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const { canEdit, isAdmin, lookups, reloadLookups } = useSewing();

  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [settingDraft, setSettingDraft] = useState<Record<string, string>>({});
  const [newWs, setNewWs] = useState({ name: "", kind: "external" });
  const [newHoliday, setNewHoliday] = useState({ day: "", name: "" });
  const [fabricQ, setFabricQ] = useState("");
  const [widthDraft, setWidthDraft] = useState<Record<string, { roll: string; eff: string }>>({});

  const fabrics = useMemo(
    () => (lookups?.fabrics ?? []).filter((f) => !fabricQ.trim() || f.name.includes(fabricQ.trim())),
    [lookups, fabricQ],
  );

  if (!lookups) return <p className="muted">טוען...</p>;
  if (!canEdit && !isAdmin) return <div className="error-box">אין לך הרשאה להגדרות התפירות</div>;

  async function act(fn: () => Promise<unknown>, msg: string) {
    setBusy(true);
    setError(null);
    setSavedMsg(null);
    try {
      await fn();
      await reloadLookups();
      setSavedMsg(msg);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "השמירה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  const num = (s: string) => (s.trim() === "" ? null : Number(s.trim().replace(",", ".")));

  return (
    <>
      {error && <div className="error-box">{error}</div>}
      {savedMsg && <div className="notice-box">{savedMsg}</div>}

      {isAdmin && (
        <section className="card" style={{ marginBottom: "1rem" }}>
          <h3 className="section-title">מספור הזמנות וקיבולת (מנהל בלבד)</h3>
          {SETTING_FIELDS.map((f) => {
            const current = lookups.settings[f.key] ?? "";
            const draft = settingDraft[f.key] ?? current;
            return (
              <div key={f.key} className="form-row" style={{ gap: "0.75rem", alignItems: "flex-end" }}>
                <div className="field" style={{ maxWidth: 360 }}>
                  <label>{f.label}</label>
                  <input value={draft} onChange={(e) => setSettingDraft({ ...settingDraft, [f.key]: e.target.value })} />
                  {f.hint && <small className="muted">{f.hint}</small>}
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ width: "auto", marginBottom: "1rem" }}
                  disabled={busy || draft === current}
                  onClick={() => void act(() => setSetting(token, f.key, draft.trim()), "ההגדרה נשמרה")}
                >
                  שמירה
                </button>
              </div>
            );
          })}
        </section>
      )}

      {isAdmin && (
        <section className="card" style={{ marginBottom: "1rem" }}>
          <h3 className="section-title">חישוב בד: מכפלות ותוספות (מנהל בלבד)</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            במטרים. שינוי מחשב מחדש את השורות בהזמנות שבטיוטה או ממתינות לאישור. הזמנות שאושרו שומרות על הכמויות שלהן.
          </p>
          {CALC_FIELDS.map((f) => {
            const current = lookups.settings[f.key] ?? "";
            const draft = settingDraft[f.key] ?? current;
            return (
              <div key={f.key} className="form-row" style={{ gap: "0.75rem", alignItems: "flex-end" }}>
                <div className="field" style={{ maxWidth: 360 }}>
                  <label>{f.label}</label>
                  <input inputMode="decimal" value={draft} onChange={(e) => setSettingDraft({ ...settingDraft, [f.key]: e.target.value })} />
                  {f.hint && <small className="muted">{f.hint}</small>}
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ width: "auto", marginBottom: "1rem" }}
                  disabled={busy || draft === current}
                  onClick={() =>
                    void act(async () => {
                      const res = await setSetting(token, f.key, draft.trim().replace(",", "."));
                      return res;
                    }, "ההגדרה נשמרה, והשורות הפתוחות חושבו מחדש")
                  }
                >
                  שמירה
                </button>
              </div>
            );
          })}
        </section>
      )}

      <section className="card" style={{ marginBottom: "1rem" }}>
        <h3 className="section-title">מתפרות</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>שם</th>
                <th>סוג</th>
                <th>פעילה</th>
              </tr>
            </thead>
            <tbody>
              {lookups.workshops.map((w) => (
                <tr key={w.id} className={w.active ? undefined : "fleet-row-off"}>
                  <td>{w.name}</td>
                  <td>
                    <select
                      value={w.kind}
                      disabled={busy}
                      onChange={(e) => void act(() => upsertWorkshop(token, { ...w, kind: e.target.value as "internal" | "external" }), "המתפרה עודכנה")}
                    >
                      <option value="internal">מפעל (פנים)</option>
                      <option value="external">מתפרת חוץ</option>
                    </select>
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      checked={w.active}
                      disabled={busy}
                      onChange={(e) => void act(() => upsertWorkshop(token, { ...w, active: e.target.checked }), "המתפרה עודכנה")}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="form-row" style={{ gap: "0.75rem", alignItems: "flex-end" }}>
          <div className="field">
            <label>מתפרה חדשה</label>
            <input value={newWs.name} onChange={(e) => setNewWs({ ...newWs, name: e.target.value })} />
          </div>
          <div className="field">
            <label>סוג</label>
            <select value={newWs.kind} onChange={(e) => setNewWs({ ...newWs, kind: e.target.value })}>
              <option value="external">מתפרת חוץ</option>
              <option value="internal">מפעל (פנים)</option>
            </select>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            style={{ width: "auto", marginBottom: "1rem" }}
            disabled={busy || !newWs.name.trim()}
            onClick={() =>
              void act(async () => {
                await upsertWorkshop(token, { name: newWs.name.trim(), kind: newWs.kind as "internal" | "external" });
                setNewWs({ name: "", kind: "external" });
              }, "המתפרה נוספה")
            }
          >
            הוספה
          </button>
        </div>
      </section>

      <section className="card" style={{ marginBottom: "1rem" }}>
        <h3 className="section-title">חגים (לא נספרים כימי עסקים)</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          שישי ושבת לא נספרים תמיד. ערבי חג וחול המועד לא נמצאים ברשימה, ואפשר להוסיף אותם.
        </p>
        <ul className="pf-settings-list">
          {lookups.holidays.map((h) => (
            <li key={h.day} className="pf-settings-row">
              <span>
                {fmtDate(h.day)} · {h.name}
              </span>
              <button
                type="button"
                className="btn-link btn-link-danger"
                disabled={busy}
                onClick={() => confirm(`להסיר את ${h.name}?`) && void act(() => deleteHoliday(token, h.day), "החג הוסר ותאריכי היעד של הזמנות פתוחות עודכנו")}
              >
                הסרה
              </button>
            </li>
          ))}
        </ul>
        <div className="form-row" style={{ gap: "0.75rem", alignItems: "flex-end" }}>
          <div className="field">
            <label>תאריך</label>
            <input type="date" value={newHoliday.day} onChange={(e) => setNewHoliday({ ...newHoliday, day: e.target.value })} />
          </div>
          <div className="field">
            <label>שם</label>
            <input value={newHoliday.name} onChange={(e) => setNewHoliday({ ...newHoliday, name: e.target.value })} />
          </div>
          <button
            type="button"
            className="btn btn-sm"
            style={{ width: "auto", marginBottom: "1rem" }}
            disabled={busy || !newHoliday.day || !newHoliday.name.trim()}
            onClick={() =>
              void act(async () => {
                await addHoliday(token, newHoliday.day, newHoliday.name.trim());
                setNewHoliday({ day: "", name: "" });
              }, "החג נוסף ותאריכי היעד של הזמנות פתוחות עודכנו")
            }
          >
            הוספה
          </button>
        </div>
      </section>

      <section className="card">
        <h3 className="section-title">רוחב גליל לפי בד</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          חישוב הבד משתמש ברוחב בפועל (למשל טוני: 3.00 בקטלוג, 2.90 בפועל). כשאין רוחב בפועל, החישוב לוקח את רוחב הקטלוג.
          בד ששמו מסתיים ברוחב (למשל "אבידור 3.00") מקבל את רוחב הקטלוג מהשם, גם כשמוסיפים בד חדש. רוחב שכבר הוזן לא משתנה.
        </p>
        <div className="field" style={{ maxWidth: 320 }}>
          <input placeholder="חיפוש בד" value={fabricQ} onChange={(e) => setFabricQ(e.target.value)} />
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>בד</th>
                <th>רוחב בקטלוג (מ')</th>
                <th>רוחב בפועל (מ')</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {fabrics.map((f) => {
                const d = widthDraft[f.id] ?? {
                  roll: f.roll_width_m != null ? fmtNum(f.roll_width_m) : "",
                  eff: f.effective_width_m != null ? fmtNum(f.effective_width_m) : "",
                };
                const changed =
                  d.roll !== (f.roll_width_m != null ? fmtNum(f.roll_width_m) : "") ||
                  d.eff !== (f.effective_width_m != null ? fmtNum(f.effective_width_m) : "");
                return (
                  <tr key={f.id}>
                    <td>{f.name}</td>
                    <td>
                      <input
                        className="input-inline"
                        inputMode="decimal"
                        value={d.roll}
                        onChange={(e) => setWidthDraft({ ...widthDraft, [f.id]: { ...d, roll: e.target.value } })}
                      />
                    </td>
                    <td>
                      <input
                        className="input-inline"
                        inputMode="decimal"
                        value={d.eff}
                        onChange={(e) => setWidthDraft({ ...widthDraft, [f.id]: { ...d, eff: e.target.value } })}
                      />
                    </td>
                    <td>
                      {changed && (
                        <button
                          type="button"
                          className="btn-link"
                          disabled={busy}
                          onClick={() => {
                            const roll = num(d.roll);
                            const eff = num(d.eff);
                            if ((roll !== null && !(roll > 0)) || (eff !== null && !(eff > 0)) || Number.isNaN(roll) || Number.isNaN(eff)) {
                              setError("רוחב לא תקין");
                              return;
                            }
                            void act(async () => {
                              await setFabricWidth(token, f.id, roll, eff);
                              setWidthDraft(({ [f.id]: _, ...rest }) => rest);
                            }, `הרוחב של ${f.name} נשמר`);
                          }}
                        >
                          שמירה
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
