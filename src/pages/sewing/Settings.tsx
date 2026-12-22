import { useMemo, useState } from "react";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import { useSewing } from "../../components/SewingLayout";
import SortableTh from "../../components/SortableTh";
import { type SortState, nextSort, sortRows } from "../../lib/tableSort";
import { type SewingHoliday, addHoliday, deleteHoliday, fmtDate, fmtNum, isWeekend, setFabricWidth, setSetting, upsertWorkshop, weekdayName } from "../../lib/sewing";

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

type WsSortKey = "name" | "kind" | "active";
type FabricSortKey = "name" | "roll" | "eff";

const HOLIDAY_KIND: Record<string, string> = { erev: "ערב חג", chol_hamoed: "חול המועד", manual: "נוסף ידנית" };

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
  const [wsSort, setWsSort] = useState<SortState<WsSortKey> | null>(null);
  const [fabricSort, setFabricSort] = useState<SortState<FabricSortKey> | null>(null);

  const fabrics = useMemo(
    () =>
      sortRows(
        (lookups?.fabrics ?? []).filter((f) => !fabricQ.trim() || f.name.includes(fabricQ.trim())),
        fabricSort,
        { name: (f) => f.name, roll: (f) => f.roll_width_m, eff: (f) => f.effective_width_m },
      ),
    [lookups, fabricQ, fabricSort],
  );
  const workshopsShown = useMemo(
    () =>
      sortRows(lookups?.workshops ?? [], wsSort, {
        name: (w) => w.name,
        kind: (w) => (w.kind === "internal" ? "מפעל" : "מתפרת חוץ"),
        active: (w) => (w.active ? 0 : 1),
      }),
    [lookups, wsSort],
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
                <SortableTh label="שם" sortKey="name" sort={wsSort} onSort={(k) => setWsSort((c) => nextSort(c, k))} />
                <SortableTh label="סוג" sortKey="kind" sort={wsSort} onSort={(k) => setWsSort((c) => nextSort(c, k))} />
                <SortableTh label="פעילה" sortKey="active" sort={wsSort} onSort={(k) => setWsSort((c) => nextSort(c, k))} />
              </tr>
            </thead>
            <tbody>
              {workshopsShown.map((w) => (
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
        <h3 className="section-title">חגים וערבי חג (לא נספרים כימי עבודה)</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          הרשימה נבנית לבד מהלוח העברי בכל שנה: ערב החג והחג עצמו, ויום העצמאות. רשימת השנה נשארת כל השנה, ורשימת השנה הבאה
          מוכנה מראש כדי שתאריכי יעד בסוף השנה יהיו נכונים. שישי ושבת לא נספרים ממילא, ולכן הם מופיעים באפור. אפשר להסיר יום
          או להוסיף יום ידנית, והשינוי נשמר.
        </p>
        {isAdmin && (
          <label className="form-row" style={{ gap: "0.5rem", alignItems: "center", marginBottom: "0.75rem" }}>
            <input
              type="checkbox"
              checked={lookups.settings.holiday_include_chol_hamoed === "1"}
              disabled={busy}
              onChange={(e) =>
                void act(
                  () => setSetting(token, "holiday_include_chol_hamoed", e.target.checked ? "1" : "0"),
                  e.target.checked ? "ימי חול המועד נוספו כימים שלא עובדים בהם" : "ימי חול המועד הוסרו מהרשימה",
                )
              }
            />
            <span>גם בחול המועד לא עובדים</span>
          </label>
        )}
        {(() => {
          const byYear = new Map<string, SewingHoliday[]>();
          for (const h of lookups.holidays) {
            const y = h.day.slice(0, 4);
            byYear.set(y, [...(byYear.get(y) ?? []), h]);
          }
          const thisYear = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" }).slice(0, 4);
          return [...byYear.entries()].map(([year, list]) => (
            <div key={year} style={{ marginBottom: "0.75rem" }}>
              <h4 style={{ margin: "0.5rem 0" }}>{year === thisYear ? `השנה (${year})` : `שנה הבאה (${year})`}</h4>
              <ul className="pf-settings-list">
                {list.map((h) => (
                  <li key={h.day} className="pf-settings-row" style={isWeekend(h.day) ? { opacity: 0.55 } : undefined}>
                    <span>
                      {fmtDate(h.day)} · יום {weekdayName(h.day)} · {h.name}
                      {h.kind && HOLIDAY_KIND[h.kind] && !h.name.includes("ערב") && !h.name.includes("חול המועד") ? (
                        <span className="muted"> ({HOLIDAY_KIND[h.kind]})</span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      className="btn-link btn-link-danger"
                      disabled={busy}
                      onClick={() =>
                        confirm(`להסיר את ${h.name} (${fmtDate(h.day)})?`) &&
                        void act(() => deleteHoliday(token, h.day), "היום הוסר ותאריכי היעד של הזמנות פתוחות עודכנו")
                      }
                    >
                      הסרה
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ));
        })()}
        <div className="form-row" style={{ gap: "0.75rem", alignItems: "flex-end" }}>
          <div className="field">
            <label>תאריך</label>
            <input type="date" value={newHoliday.day} onChange={(e) => setNewHoliday({ ...newHoliday, day: e.target.value })} />
            {newHoliday.day && <small className="muted">יום {weekdayName(newHoliday.day)}</small>}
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
                <SortableTh label="בד" sortKey="name" sort={fabricSort} onSort={(k) => setFabricSort((c) => nextSort(c, k))} />
                <SortableTh label="רוחב בקטלוג (מ')" sortKey="roll" sort={fabricSort} onSort={(k) => setFabricSort((c) => nextSort(c, k))} />
                <SortableTh label="רוחב בפועל (מ')" sortKey="eff" sort={fabricSort} onSort={(k) => setFabricSort((c) => nextSort(c, k))} />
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
