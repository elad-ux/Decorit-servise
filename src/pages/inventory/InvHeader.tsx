import { useEffect } from "react";
import { Link } from "react-router-dom";
import TopBar from "../../components/TopBar";
import BackToHub from "../../components/BackToHub";
import { useAuth } from "../../lib/auth";
import { useInventoryAccess } from "./useInventoryAccess";
import { registerAppCache } from "../../lib/appCache";

/** Top bar of the inventory screens. A count-only user gets no way out to other modules (there are none for them). */
export function InvHeader({ title }: { title: string }) {
  const { session, logout } = useAuth();
  const access = useInventoryAccess();
  // Every inventory screen has this header: register the app-file cache so the count screen opens offline next time.
  useEffect(registerAppCache, []);
  return (
    <>
      <TopBar>
        <span className="whoami-name">{session?.name}</span>
        <button type="button" className="btn-link" onClick={logout}>
          יציאה
        </button>
      </TopBar>
      <div className="inv-head">
        <h1>{title}</h1>
        {access.loaded && access.canManage && (
          <Link to="/inventory" className="btn-link">
            ↩ רשימת ספירות
          </Link>
        )}
        {access.loaded && !access.countOnly && <BackToHub />}
      </div>
    </>
  );
}
