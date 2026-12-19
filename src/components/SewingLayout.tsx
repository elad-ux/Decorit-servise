import { useCallback, useEffect, useState } from "react";
import { NavLink, Outlet, useOutletContext } from "react-router-dom";
import TopBar from "./TopBar";
import { useAuth } from "../lib/auth";
import { myPermissions } from "../lib/permissions";
import { getLookups, type SewingLookups } from "../lib/sewing";

export interface SewingContext {
  isAdmin: boolean;
  canView: boolean;
  canEdit: boolean;
  /** False until the permission fetch resolves, so pages don't flash "no access". */
  loaded: boolean;
  lookups: SewingLookups | null;
  reloadLookups: () => Promise<void>;
}

export function useSewing(): SewingContext {
  return useOutletContext<SewingContext>();
}

export default function SewingLayout() {
  const { session, logout } = useAuth();
  const [perm, setPerm] = useState({ isAdmin: false, canView: false, canEdit: false, loaded: false });
  const [lookups, setLookups] = useState<SewingLookups | null>(null);
  const token = session?.sessionToken ?? "";

  useEffect(() => {
    if (!session) return;
    if (session.role === "admin") {
      setPerm({ isAdmin: true, canView: true, canEdit: true, loaded: true });
      return;
    }
    let cancelled = false;
    myPermissions(session.sessionToken)
      .then((keys) => {
        if (!cancelled)
          setPerm({
            isAdmin: false,
            canView: keys.includes("sewing.view") || keys.includes("sewing.edit"),
            canEdit: keys.includes("sewing.edit"),
            loaded: true,
          });
      })
      .catch(() => !cancelled && setPerm({ isAdmin: false, canView: false, canEdit: false, loaded: true }));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.sessionToken]);

  const reloadLookups = useCallback(async () => {
    try {
      setLookups(await getLookups(token));
    } catch {
      // pages show their own errors; lookups just stay as they were
    }
  }, [token]);

  useEffect(() => {
    if (perm.loaded && perm.canView) void reloadLookups();
  }, [perm.loaded, perm.canView, reloadLookups]);

  if (!session) return null;

  const ctx: SewingContext = { ...perm, lookups, reloadLookups };

  return (
    <>
      <TopBar>
        <span className="whoami-name">{session.name}</span>
        <button type="button" className="btn-link" onClick={logout}>
          יציאה
        </button>
      </TopBar>
      <div className="broadcast-page">
        <div className="broadcast-header">
          <h1 className="page-title">תפירות</h1>
          <NavLink to="/" className="btn-link">
            ↩ חזרה לתפריט
          </NavLink>
        </div>
        {perm.loaded && !perm.canView ? (
          <div className="error-box">אין לך הרשאה למודול התפירות</div>
        ) : (
          perm.loaded && (
            <>
              <nav className="tabs">
                <NavLink to="/sewing" end className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
                  הזמנות
                </NavLink>
                {(perm.canEdit || perm.isAdmin) && (
                  <NavLink to="/sewing/settings" className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
                    הגדרות
                  </NavLink>
                )}
              </nav>
              <div className="tab-content">
                <Outlet context={ctx} />
              </div>
            </>
          )
        )}
      </div>
    </>
  );
}
