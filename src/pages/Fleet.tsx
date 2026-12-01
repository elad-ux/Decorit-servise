import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { ApiError } from "../lib/api";
import { myPermissions } from "../lib/permissions";
import Modal from "../components/Modal";
import TopBar from "../components/TopBar";
import FleetSettingsModal from "./FleetSettingsModal";
import { EmergencyContacts, VehicleDocuments } from "./FleetDocsSection";
import {
  DEADLINE_LABEL,
  KIND_LABEL,
  LIGHT_RANK,
  STATUS_LABEL,
  type DeadlineKind,
  type FleetDeadline,
  type FleetOverview,
  type FleetVehicle,
  type Light,
  type VehicleKind,
  createVehicle,
  daysText,
  deadlineOf,
  formatDate,
  getOverview,
  getVehicle,
  insuranceOf,
  lightForDays,
  registrySync,
  setChargeCode,
  setVehicleStatus,
  updateVehicle,
  upsertDeadline,
  vehicleLight,
  vehicleTitle,
} from "../lib/fleet";

const LIGHT_LABEL: Record<Light, string> = {
  red: "דחוף",
  orange: "בקרוב",
  green: "תקין",
  unknown: "חסר תאריך",
  off: "מושבת",
};

function LightDot({ light }: { light: Light }) {
  return <span className={`fleet-dot fleet-dot-${light}`} title={LIGHT_LABEL[light]} aria-label={LIGHT_LABEL[light]} />;
}

function DeadlineCell({
  d,
  settings,
  muted,
  emptyText = "חסר",
}: {
  d: FleetDeadline | undefined;
  settings: Record<string, string>;
  muted?: boolean;
  emptyText?: string;
}) {
  if (muted) {
    return (
      <span className="muted">
        {d?.due_date ? formatDate(d.due_date, d.is_approximate) : "—"} <span className="fleet-tag fleet-tag-off">לא נבדק — מושבת</span>
      </span>
    );
  }
  if (!d || !d.due_date) return <span className="fleet-tag fleet-tag-unknown">{emptyText}</span>;
  const light = lightForDays(d.days_left, settings);
  return (
    <div className="fleet-deadline">
      <span className={`fleet-tag fleet-tag-${light}`}>{formatDate(d.due_date, d.is_approximate)}</span>
      <span className="fleet-days">
        {daysText(d.days_left, d.is_approximate)}
        {d.is_approximate && " · חודש בלבד"}
      </span>
      {d.provider && <span className="fleet-days">{d.provider}</span>}
    </div>
  );
}

export default function Fleet() {
  const { session } = useAuth();
  const sessionToken = session?.sessionToken ?? "";
  const isAdmin = session?.role === "admin";

  const [canManage, setCanManage] = useState(isAdmin);
  const [canSettings, setCanSettings] = useState(isAdmin);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [data, setData] = useState<FleetOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (isAdmin || !sessionToken) return;
    myPermissions(sessionToken)
      .then((keys) => {
        setCanManage(keys.includes("fleet.manage"));
        setCanSettings(keys.includes("fleet.settings.manage"));
      })
      .catch(() => {
        setCanManage(false);
        setCanSettings(false);
      });
  }, [isAdmin, sessionToken]);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setData(await getOverview(sessionToken));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת הרכבים");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const settings = data?.settings ?? {};

  const rows = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    const list = data.vehicles
      .map((v) => ({ v, light: vehicleLight(v, data.settings) }))
      .filter(({ v }) => {
        if (!q) return true;
        return [v.plate_number, v.make, v.model, v.nickname, v.status_reason, insuranceOf(v)?.provider]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(q);
      });
    const nearest = (v: FleetVehicle) =>
      Math.min(...v.deadlines.map((d) => (d.days_left === null ? 1e9 : d.days_left)), 1e9);
    return list.sort((a, b) => LIGHT_RANK[a.light] - LIGHT_RANK[b.light] || nearest(a.v) - nearest(b.v));
  }, [data, search]);

  const stats = useMemo(() => {
    const s = { red: 0, orange: 0, unknown: 0, green: 0, off: 0 };
    for (const r of rows) s[r.light]++;
    return s;
  }, [rows]);

  async function handleSync() {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const r = await registrySync(sessionToken);
      setNotice(
        `סנכרון ממשרד התחבורה הושלם: ${r.updated} עודכנו` +
          (r.not_found ? `, ${r.not_found} לא נמצאו במאגר (יש להזין ידנית)` : "") +
          (r.errors ? `, ${r.errors} שגיאות` : ""),
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הסנכרון נכשל");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <>
      <TopBar>
        <span className="whoami-name">{session?.name}</span>
        <Link to="/" className="btn-link">
          ↩ חזרה לתפריט
        </Link>
      </TopBar>
      <div className="broadcast-page">
        <div className="broadcast-header">
          <h1 className="page-title">ניהול רכבים</h1>
          {(canManage || canSettings) && (
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              {canSettings && (
                <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => setSettingsOpen(true)}>
                  ⚙ הגדרות ותזכורות
                </button>
              )}
              {canManage && (
              <>
              <button type="button" className="btn btn-sm" style={{ width: "auto" }} disabled={syncing} onClick={handleSync}>
                {syncing ? "מסנכרן..." : "⟳ עדכון ממשרד התחבורה"}
              </button>
              <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => setAdding(true)}>
                + רכב חדש
              </button>
              </>
              )}
            </div>
          )}
        </div>
        <p className="page-subtitle">רמזור טסטים וביטוחים — אדום: פג או עד {settings.red_days ?? 7} ימים · כתום: עד {settings.orange_days ?? 30} ימים</p>

        {error && <div className="error-box">{error}</div>}
        {notice && <div className="fleet-notice">{notice}</div>}

        <div className="stat-row">
          <div className="stat-tile fleet-stat-red">
            <span className="stat-value">{stats.red}</span>
            <span className="stat-label">דחוף</span>
          </div>
          <div className="stat-tile fleet-stat-orange">
            <span className="stat-value">{stats.orange}</span>
            <span className="stat-label">בקרוב</span>
          </div>
          <div className="stat-tile fleet-stat-unknown">
            <span className="stat-value">{stats.unknown}</span>
            <span className="stat-label">חסר תאריך</span>
          </div>
          <div className="stat-tile fleet-stat-green">
            <span className="stat-value">{stats.green}</span>
            <span className="stat-label">תקין</span>
          </div>
          <div className="stat-tile">
            <span className="stat-value">{stats.off}</span>
            <span className="stat-label">מושבת</span>
          </div>
        </div>

        <div className="toolbar">
          <input
            className="input-inline"
            placeholder="חיפוש לפי מספר רישוי / דגם / סוכן..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {loading && !data ? (
          <p className="muted">טוען...</p>
        ) : (
          <>
          <div className="fleet-cards">
            {rows.map(({ v, light }) => (
              <button type="button" key={v.id} className={`fleet-card fleet-row-${light}`} onClick={() => setOpenId(v.id)}>
                <div className="fleet-card-head">
                  <LightDot light={light} />
                  <span className="fleet-title">{vehicleTitle(v)}</span>
                  <span className="mono fleet-card-plate">{v.plate_number}</span>
                </div>
                <div className="fleet-card-line">
                  <span className="fleet-card-label">טסט</span>
                  <DeadlineCell
                    d={deadlineOf(v, "test")}
                    settings={settings}
                    muted={v.status !== "active"}
                    emptyText={v.registry_status === "not_found" ? "חסר — לא במאגר" : "חסר"}
                  />
                </div>
                <div className="fleet-card-line">
                  <span className="fleet-card-label">ביטוח</span>
                  <DeadlineCell d={insuranceOf(v)} settings={settings} />
                </div>
                {v.status !== "active" && (
                  <div className="fleet-days">
                    {STATUS_LABEL[v.status]}
                    {v.status_reason ? ` — ${v.status_reason}` : ""}
                  </div>
                )}
              </button>
            ))}
            {rows.length === 0 && <p className="muted">אין רכבים להצגה</p>}
          </div>
          <div className="table-wrap fleet-table-wrap">
            <table className="fleet-table">
              <thead>
                <tr>
                  <th aria-label="רמזור" />
                  <th>רכב</th>
                  <th>מספר רישוי</th>
                  <th>רישיון רכב (טסט)</th>
                  <th>ביטוח</th>
                  <th>הערות</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ v, light }) => (
                  <tr
                    key={v.id}
                    className={`fleet-row fleet-row-${light}`}
                    onClick={() => setOpenId(v.id)}
                    style={{ cursor: "pointer" }}
                  >
                    <td>
                      <LightDot light={light} />
                    </td>
                    <td>
                      <div className="fleet-title">{vehicleTitle(v)}</div>
                      <div className="fleet-days">
                        {KIND_LABEL[v.kind]}
                        {v.doc_count ? ` · 📎 ${v.doc_count}` : ""}
                      </div>
                    </td>
                    <td>
                      <span className="mono">{v.plate_number}</span>
                    </td>
                    <td>
                      <DeadlineCell
                        d={deadlineOf(v, "test")}
                        settings={settings}
                        muted={v.status !== "active"}
                        emptyText={v.registry_status === "not_found" ? "חסר — לא במאגר" : "חסר"}
                      />
                    </td>
                    <td>
                      <DeadlineCell d={insuranceOf(v)} settings={settings} />
                    </td>
                    <td style={{ whiteSpace: "normal", minWidth: 160 }}>
                      {v.status !== "active" && (
                        <span className="fleet-tag fleet-tag-off">
                          {STATUS_LABEL[v.status]}
                          {v.status_since ? ` מ-${formatDate(v.status_since)}` : ""}
                        </span>
                      )}
                      {v.status_reason && <div className="fleet-days">{v.status_reason}</div>}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="muted">
                      אין רכבים להצגה
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>

      {openId && (
        <VehicleModal
          sessionToken={sessionToken}
          id={openId}
          canManage={canManage}
          settings={settings}
          onClose={() => setOpenId(null)}
          onChanged={() => void load()}
        />
      )}
      {settingsOpen && (
        <FleetSettingsModal sessionToken={sessionToken} onClose={() => setSettingsOpen(false)} onChanged={() => void load()} />
      )}
      {adding && (
        <AddVehicleModal
          sessionToken={sessionToken}
          onClose={() => setAdding(false)}
          onCreated={async (id) => {
            setAdding(false);
            try {
              await registrySync(sessionToken, id);
            } catch {
              /* registry lookup is best-effort; dates can be entered by hand */
            }
            await load();
            setOpenId(id);
          }}
        />
      )}
    </>
  );
}

/* ---------------- Vehicle card ---------------- */

function VehicleModal({
  sessionToken,
  id,
  canManage,
  settings,
  onClose,
  onChanged,
}: {
  sessionToken: string;
  id: string;
  canManage: boolean;
  settings: Record<string, string>;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [v, setV] = useState<FleetVehicle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editKind, setEditKind] = useState<DeadlineKind | null>(null);
  const [nickname, setNickname] = useState("");
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const [showCode, setShowCode] = useState(false);

  async function load() {
    try {
      const res = await getVehicle(sessionToken, id);
      setV(res);
      setNickname(res.nickname ?? "");
      setNotes(res.notes ?? "");
      setReason(res.status_reason ?? "");
      setCode(res.charge_code ?? "");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת הרכב");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  const open = v?.deadlines.filter((d) => d.status === "open") ?? [];
  const history = v?.deadlines.filter((d) => d.status !== "open") ?? [];
  // the month-only "insurance" estimate is shown only until a real policy replaces it
  const kindsToShow: DeadlineKind[] = v
    ? [
        "test",
        ...(open.some((d) => d.kind === "insurance") ? (["insurance"] as DeadlineKind[]) : []),
        "insurance_mandatory",
        "insurance_comprehensive",
        ...(v.kind === "forklift" || v.kind === "equipment" ? (["inspector_report"] as DeadlineKind[]) : []),
      ]
    : [];
  const reg = (v?.registry_data ?? null) as Record<string, string | number | null> | null;

  return (
    <Modal title={v ? `${vehicleTitle(v)} · ${v.plate_number}` : "טוען..."} onClose={onClose} wide>
      {error && <div className="error-box">{error}</div>}
      {!v ? (
        <p className="muted">טוען...</p>
      ) : (
        <>
          <EmergencyContacts
            vehicle={v}
            sessionToken={sessionToken}
            canManage={canManage}
            onChanged={async () => {
              await load();
              onChanged();
            }}
          />
          <div className="fleet-card-grid">
            <div>
              <div className="fleet-days">סוג</div>
              <div>{KIND_LABEL[v.kind]}</div>
            </div>
            <div>
              <div className="fleet-days">סטטוס</div>
              <div>
                {STATUS_LABEL[v.status]}
                {v.status_since ? ` מ-${formatDate(v.status_since)}` : ""}
              </div>
            </div>
            <div>
              <div className="fleet-days">קוד הטענה</div>
              <div>
                {v.charge_code ? (
                  <>
                    <span className="mono">{showCode ? v.charge_code : "••••••"}</span>{" "}
                    <button type="button" className="btn-link" onClick={() => setShowCode((x) => !x)}>
                      {showCode ? "הסתר" : "הצג"}
                    </button>
                  </>
                ) : (
                  <span className="fleet-tag fleet-tag-unknown">לא הוזן</span>
                )}
              </div>
            </div>
            {reg && (
              <>
                <div>
                  <div className="fleet-days">יצרן / דגם (משרד התחבורה)</div>
                  <div>
                    {String(reg.tozeret_nm ?? "")} {String(reg.kinuy_mishari ?? "")}
                  </div>
                </div>
                <div>
                  <div className="fleet-days">שנת ייצור</div>
                  <div>{String(reg.shnat_yitzur ?? "—")}</div>
                </div>
                <div>
                  <div className="fleet-days">טסט אחרון</div>
                  <div>{formatDate(reg.mivchan_acharon_dt as string | null)}</div>
                </div>
                <div>
                  <div className="fleet-days">בעלות במשרד התחבורה</div>
                  <div>{String(reg.baalut ?? "—")}</div>
                </div>
              </>
            )}
            {v.registry_status === "not_found" && (
              <div style={{ gridColumn: "1 / -1" }} className="fleet-days">
                לא נמצא במאגר הרכבים הפרטיים/מסחריים עד 3.5 טון — תאריך הטסט מוזן ידנית.
              </div>
            )}
          </div>

          <h3 className="section-title">מועדים</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>סוג</th>
                  <th>תאריך</th>
                  <th>מקור / סוכן</th>
                  {canManage && <th />}
                </tr>
              </thead>
              <tbody>
                {kindsToShow.map((kind) => {
                  const d = open.find((x) => x.kind === kind);
                  return (
                    <tr key={kind}>
                      <td>{DEADLINE_LABEL[kind]}</td>
                      <td>
                        <DeadlineCell d={d} settings={settings} muted={kind === "test" && v.status !== "active"} />
                      </td>
                      <td style={{ whiteSpace: "normal" }}>
                        {d ? (d.source === "registry" ? "משרד התחבורה" : d.provider || (d.source === "manual" ? "ידני" : "מסמך")) : "—"}
                        {d?.reference && <div className="fleet-days">פוליסה {d.reference}</div>}
                        {d?.notes && <div className="fleet-days">{d.notes}</div>}
                      </td>
                      {canManage && (
                        <td>
                          <button type="button" className="btn-link" onClick={() => setEditKind(kind)}>
                            {d ? "עדכון" : "הזנה"}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {editKind && (
            <DeadlineForm
              kind={editKind}
              current={open.find((x) => x.kind === editKind)}
              busy={busy}
              onCancel={() => setEditKind(null)}
              onSave={(input) =>
                run(async () => {
                  await upsertDeadline(sessionToken, { vehicle_id: v.id, kind: editKind, ...input });
                  setEditKind(null);
                })
              }
            />
          )}

          <VehicleDocuments
            vehicle={v}
            sessionToken={sessionToken}
            canManage={canManage}
            onChanged={async () => {
              await load();
              onChanged();
            }}
          />

          {canManage && (
            <>
              <h3 className="section-title">סטטוס ופרטים</h3>
              <div className="form-row">
                <div className="field">
                  <label>כינוי</label>
                  <input value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="למשל: הקנגו של המחסן" />
                </div>
                <div className="field">
                  <label>קוד הטענה</label>
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    type={showCode ? "text" : "password"}
                    autoComplete="off"
                    dir="ltr"
                  />
                </div>
                <div className="field">
                  <label>הערות</label>
                  <input value={notes} onChange={(e) => setNotes(e.target.value)} />
                </div>
              </div>
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "1rem" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ width: "auto" }}
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await updateVehicle(sessionToken, v.id, { nickname, notes });
                      if (code !== (v.charge_code ?? "")) await setChargeCode(sessionToken, v.id, code);
                    })
                  }
                >
                  שמירת פרטים
                </button>
              </div>

              {v.status === "active" ? (
                <div className="form-row">
                  <div className="field">
                    <label>סיבת השבתה</label>
                    <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="למשל: במוסך — תקלת מנוע" />
                  </div>
                  <div className="field" style={{ alignSelf: "end" }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy || !reason.trim()}
                      onClick={() => run(() => setVehicleStatus(sessionToken, v.id, "out_of_service", reason))}
                    >
                      סימון כמושבת
                    </button>
                  </div>
                </div>
              ) : (
                <ReturnToService
                  v={v}
                  busy={busy}
                  onConfirm={() => run(() => setVehicleStatus(sessionToken, v.id, "active"))}
                />
              )}
              {v.status !== "sold" && (
                <button
                  type="button"
                  className="btn-link btn-link-danger"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm("להוציא את הרכב משימוש (נמכר)? הוא לא יופיע יותר בלוח.")) {
                      void run(() => setVehicleStatus(sessionToken, v.id, "sold"));
                    }
                  }}
                >
                  הוצאה משימוש / נמכר
                </button>
              )}
            </>
          )}

          {history.length > 0 && (
            <>
              <h3 className="section-title">היסטוריה</h3>
              <ul className="fleet-history">
                {history.map((d) => (
                  <li key={d.id}>
                    {DEADLINE_LABEL[d.kind]}: {formatDate(d.due_date, d.is_approximate)} —{" "}
                    {d.status === "done" ? "חודש" : "הוחלף"}
                    {d.done_by === "registry" ? " (משרד התחבורה)" : ""}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

function ReturnToService({ v, busy, onConfirm }: { v: FleetVehicle; busy: boolean; onConfirm: () => void }) {
  const test = v.deadlines.find((d) => d.kind === "test" && d.status === "open");
  const ins = v.deadlines.find((d) => d.kind.startsWith("insurance") && d.status === "open");
  const testOk = !!test && (test.days_left ?? -1) >= 0;
  const insOk = !!ins && (ins.days_left ?? -1) >= 0;
  return (
    <div className="fleet-return">
      <div style={{ fontWeight: 700, marginBottom: "0.4rem" }}>החזרה לשירות — בדיקה לפני עלייה לכביש</div>
      <div>{testOk ? "✓" : "✗"} רישיון רכב בתוקף{!testOk && " — יש לחדש טסט ולעדכן תאריך"}</div>
      <div>{insOk ? "✓" : "✗"} ביטוח בתוקף{!insOk && " — יש לוודא מול הסוכן"}</div>
      <button type="button" className="btn btn-sm" style={{ width: "auto", marginTop: "0.6rem" }} disabled={busy} onClick={onConfirm}>
        החזרה לשירות
      </button>
    </div>
  );
}

function DeadlineForm({
  kind,
  current,
  busy,
  onCancel,
  onSave,
}: {
  kind: DeadlineKind;
  current: FleetDeadline | undefined;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: { due_date: string | null; is_approximate: boolean; provider?: string; reference?: string; notes?: string }) => void;
}) {
  const [date, setDate] = useState(current?.due_date ?? "");
  const [provider, setProvider] = useState(current?.provider ?? "");
  const [reference, setReference] = useState(current?.reference ?? "");
  const isInsurance = kind.startsWith("insurance");
  return (
    <form
      className="fleet-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          due_date: date || null,
          is_approximate: false,
          provider: provider || undefined,
          reference: reference || undefined,
        });
      }}
    >
      <div style={{ fontWeight: 700, marginBottom: "0.6rem" }}>
        {DEADLINE_LABEL[kind]} — תאריך תוקף {current?.is_approximate && <span className="muted">(כרגע ידוע רק חודש)</span>}
      </div>
      <div className="form-row">
        <div className="field">
          <label>בתוקף עד</label>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </div>
        {isInsurance && (
          <>
            <div className="field">
              <label>סוכן / חברה</label>
              <input value={provider} onChange={(e) => setProvider(e.target.value)} />
            </div>
            <div className="field">
              <label>מס׳ פוליסה</label>
              <input value={reference} onChange={(e) => setReference(e.target.value)} />
            </div>
          </>
        )}
      </div>
      <div style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
        <button type="submit" className="btn btn-sm" style={{ width: "auto" }} disabled={busy}>
          {busy ? "שומר..." : "שמירה"}
        </button>
        <button type="button" className="btn-link" onClick={onCancel}>
          ביטול
        </button>
      </div>
    </form>
  );
}

/* ---------------- Add vehicle ---------------- */

function AddVehicleModal({
  sessionToken,
  onClose,
  onCreated,
}: {
  sessionToken: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [plate, setPlate] = useState("");
  const [kind, setKind] = useState<VehicleKind>("car");
  const [nickname, setNickname] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal title="רכב חדש" onClose={onClose}>
      {error && <div className="error-box">{error}</div>}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const v = await createVehicle(sessionToken, { plate_number: plate, kind, nickname: nickname || undefined });
            onCreated(v.id);
          } catch (err) {
            setError(err instanceof ApiError ? err.message : "שגיאה בהוספת הרכב");
            setBusy(false);
          }
        }}
      >
        <div className="field">
          <label>מספר רישוי</label>
          <input value={plate} onChange={(e) => setPlate(e.target.value)} inputMode="numeric" required />
        </div>
        <div className="field">
          <label>סוג</label>
          <select value={kind} onChange={(e) => setKind(e.target.value as VehicleKind)}>
            {(Object.keys(KIND_LABEL) as VehicleKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>כינוי (לא חובה)</label>
          <input value={nickname} onChange={(e) => setNickname(e.target.value)} />
        </div>
        <p className="muted">אחרי השמירה פרטי הרכב ותוקף הרישיון יימשכו ממשרד התחבורה (רכב פרטי / מסחרי עד 3.5 טון).</p>
        <button type="submit" className="btn" disabled={busy}>
          {busy ? "שומר..." : "הוספה"}
        </button>
      </form>
    </Modal>
  );
}
