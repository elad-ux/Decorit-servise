import { Link, Navigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { visibleModules } from "../lib/modules";
import { useHomeArea } from "../lib/useHomeArea";
import TopBar from "../components/TopBar";

const ROLE_LABEL_OVERRIDES: Record<string, string> = {
  admin: "מנהל מערכת",
  manager: "מנהל",
  warehouse: "מחסן",
  whatsapp: "צוות תפוצות",
  products: "מנהל תיקי מוצר",
  counter: "סופר מלאי",
};

function roleLabel(role: string): string {
  return ROLE_LABEL_OVERRIDES[role] ?? role;
}

export default function Hub() {
  const { session, logout } = useAuth();
  const { loaded, keys, singleArea } = useHomeArea();

  if (!session) return null; // RequireAuth guarantees this, but keeps TS happy

  // A user whose permissions open one area lives there: no tiles, straight in.
  if (loaded && singleArea) return <Navigate to={singleArea} replace />;

  const visible = loaded ? visibleModules(session.role, keys) : [];

  return (
    <>
      <TopBar>
        <span className="whoami-name">
          {session.name} <span className="whoami-role">· {roleLabel(session.role)}</span>
        </span>
        <button type="button" className="btn-link" onClick={logout}>
          יציאה
        </button>
      </TopBar>
      <div className="hub-page">
        <h1 className="page-title">שלום, {session.name}</h1>
        <p className="page-subtitle">בחרו מודול כדי להתחיל</p>
        <div className="hub-grid">
          {visible.map((m) => {
            const card = (
              <>
                <span className={`tag${m.available ? "" : " soon"}`}>{m.available ? "פעיל" : "בקרוב"}</span>
                <h2>{m.title}</h2>
                <p>{m.description}</p>
              </>
            );
            return m.available && m.to ? (
              <Link key={m.title} to={m.to} className="hub-card">
                {card}
              </Link>
            ) : (
              <div key={m.title} className="hub-card disabled">
                {card}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
