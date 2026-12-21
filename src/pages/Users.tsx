import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { ApiError } from "../lib/api";
import type { Role } from "../lib/api";
import Modal from "../components/Modal";
import TopBar from "../components/TopBar";
import { listPermissions } from "../lib/permissions";
import { type AuthorizedUser, listUsers, revokeSession, setUserActive, upsertUser } from "../lib/users";
import { listGrants, setGrant } from "../lib/inventory";

const ROLE_LABEL_OVERRIDES: Record<string, string> = {
  admin: "מנהל מערכת",
  manager: "מנהל",
  warehouse: "מחסן",
  whatsapp: "צוות תפוצות (וואטסאפ בלבד)",
  counter: "סופר מלאי (ספירה בלבד)",
};

const ROLE_CLASS_OVERRIDES: Record<string, string> = {
  admin: "role-admin",
  manager: "role-manager",
  warehouse: "role-warehouse",
  whatsapp: "role-whatsapp",
};

function roleLabel(role: string): string {
  return ROLE_LABEL_OVERRIDES[role] ?? role;
}

function roleClass(role: string): string {
  return ROLE_CLASS_OVERRIDES[role] ?? "role-custom";
}

type FormState = { id?: string; name: string; phone: string; role: Role };
const EMPTY_FORM: FormState = { name: "", phone: "", role: "warehouse" };

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2);
  return parts[0][0] + parts[1][0];
}

export default function Users() {
  const { session } = useAuth();
  const sessionToken = session?.sessionToken ?? "";
  const [users, setUsers] = useState<AuthorizedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [roleOptions, setRoleOptions] = useState<string[]>(Object.keys(ROLE_LABEL_OVERRIDES));
  const isAdmin = session?.role === "admin";
  // Personal "סופר מלאי" grants (inventory.count on top of the user's role).
  // null = not loaded (or the inventory API isn't live yet): the toggle is hidden.
  const [grants, setGrants] = useState<Set<string> | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setUsers(await listUsers(sessionToken));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת המשתמשים");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    if (isAdmin)
      listGrants(sessionToken)
        .then((rows) => setGrants(new Set(rows.filter((g) => g.feature_key === "inventory.count").map((g) => g.user_id))))
        .catch(() => setGrants(null));
    // Custom roles created via the permissions rules page need to show up
    // here too, so admins can actually assign them to a user.
    listPermissions(sessionToken)
      .then((data) => setRoleOptions((prev) => Array.from(new Set([...prev, ...data.roles]))))
      .catch(() => {
        // non-fatal — fall back to the built-in role list
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    setError(null);
    try {
      await upsertUser(sessionToken, editing);
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בשמירה");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(u: AuthorizedUser) {
    const verb = u.active ? "להשבית" : "להפעיל";
    if (!confirm(`${verb} את ${u.name}?`)) return;
    setBusyId(u.id);
    setError(null);
    try {
      await setUserActive(sessionToken, u.id, !u.active);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בעדכון");
    } finally {
      setBusyId(null);
    }
  }

  async function handleGrant(u: AuthorizedUser) {
    if (!grants) return;
    const on = !grants.has(u.id);
    if (!confirm(on ? `לאפשר ל${u.name} לספור מלאי (בנוסף לתפקידו)?` : `לבטל ל${u.name} את הרשאת ספירת המלאי?`)) return;
    setBusyId(u.id);
    setError(null);
    try {
      await setGrant(sessionToken, u.id, on);
      const next = new Set(grants);
      if (on) next.add(u.id);
      else next.delete(u.id);
      setGrants(next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בעדכון הרשאת ספירה");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRevoke(u: AuthorizedUser) {
    if (!confirm(`לנתק את ${u.name} מכל החיבורים הפעילים? הוא יידרש להתחבר מחדש עם קוד חדש.`)) return;
    setBusyId(u.id);
    setError(null);
    try {
      const { notice } = await revokeSession(sessionToken, u.id);
      alert(notice);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בניתוק המשתמש");
    } finally {
      setBusyId(null);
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
          <h1 className="page-title">משתמשי המערכת</h1>
          <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => setEditing(EMPTY_FORM)}>
            + משתמש חדש
          </button>
        </div>
        <p className="page-subtitle">מי יכול להיכנס לפאנל, ובאיזה תפקיד</p>

        {error && <div className="error-box">{error}</div>}

        {loading ? (
          <p className="muted">טוען...</p>
        ) : (
          <div className="user-grid">
            {users.map((u) => (
              <div key={u.id} className={`user-card${u.active ? "" : " user-card-inactive"}`}>
                <div className={`user-avatar ${roleClass(u.role)}`}>{initials(u.name)}</div>
                <div className="user-card-body">
                  <h3>{u.name}</h3>
                  <p className="muted mono">{u.phone}</p>
                  <span className={`chip chip-static role-badge ${roleClass(u.role)}`}>{roleLabel(u.role)}</span>
                  {grants && u.role !== "admin" && u.role !== "counter" && (
                    <label className="inv-grant">
                      <input type="checkbox" checked={grants.has(u.id)} disabled={busyId === u.id} onChange={() => void handleGrant(u)} />
                      סופר מלאי
                    </label>
                  )}
                </div>
                <div className="user-card-actions">
                  <button
                    type="button"
                    className={`pill ${u.active ? "pill-ok" : "pill-off"}`}
                    disabled={busyId === u.id}
                    onClick={() => void handleToggleActive(u)}
                  >
                    {busyId === u.id ? "..." : u.active ? "פעיל" : "לא פעיל"}
                  </button>
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => setEditing({ id: u.id, name: u.name, phone: u.phone, role: u.role })}
                  >
                    עריכה
                  </button>
                  <button type="button" className="btn-link" disabled={busyId === u.id} onClick={() => void handleRevoke(u)}>
                    נתק
                  </button>
                </div>
              </div>
            ))}
            {users.length === 0 && <p className="muted">אין עדיין משתמשים.</p>}
          </div>
        )}
      </div>

      {editing && (
        <Modal title={editing.id ? "עריכת משתמש" : "משתמש חדש"} onClose={() => setEditing(null)}>
          <form onSubmit={handleSave}>
            <div className="field">
              <label>שם</label>
              <input required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </div>
            <div className="field">
              <label>טלפון (כולל קידומת מדינה, למשל 972501234567)</label>
              <input required className="mono" value={editing.phone} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} />
            </div>
            <div className="field">
              <label>תפקיד</label>
              <select value={editing.role} onChange={(e) => setEditing({ ...editing, role: e.target.value })}>
                {roleOptions.map((r) => (
                  <option key={r} value={r}>
                    {roleLabel(r)}
                  </option>
                ))}
              </select>
            </div>
            <button className="btn" type="submit" disabled={saving}>
              {saving ? "שומר..." : "שמירה"}
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
