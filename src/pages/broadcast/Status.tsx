import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import {
  type BroadcastBatch,
  type BroadcastSendRow,
  type SendStatusSummary,
  type ConversationMessage,
  listBatches,
  listMessageStatus,
  markReplySeen,
  setReplyTags,
  listConversation,
  sendReply,
  setContactActive,
} from "../../lib/broadcast";
import { parseWaError } from "../../lib/waErrors";

const STATUS_LABEL: Record<BroadcastSendRow["status"], string> = {
  queued: "בתור",
  sent: "נשלח",
  delivered: "נמסר",
  read: "נקרא",
  failed: "נכשל",
  skipped_optout: "דולג (הסרה)",
  cancelled: "בוטל",
};

// Delivery/read/reply updates land in broadcast_sends the moment WhatsApp's
// webhook fires (see Flow 1 — Is Status Update? / Is Broadcast Contact?),
// completely independent of this page. Polling is what makes that already-
// live backend state actually show up here without a manual reload.
const POLL_INTERVAL_MS = 10000;

const REPLY_TAG_OPTIONS = ["חשוב", "המשך טיפול"];

function hasReply(s: BroadcastSendRow): boolean {
  return !!s.reply_text || !!s.button_clicked;
}

/** Same definition the server-side summary uses for "השיבו" (replied_at), plus rows whose reply text arrived without a timestamp. */
function didReply(s: BroadcastSendRow): boolean {
  return !!s.replied_at || hasReply(s);
}

const STATUS_FILTER_ORDER: BroadcastSendRow["status"][] = ["queued", "sent", "delivered", "read", "failed", "skipped_optout", "cancelled"];

type ReplyFilter = "all" | "replied" | "not_replied" | "unseen";

const REPLY_FILTER_LABEL: Record<ReplyFilter, string> = {
  all: "הכל",
  replied: "השיבו",
  not_replied: "לא השיבו",
  unseen: "תשובה חדשה שלא נצפתה",
};

type ContactFilter = "all" | "active" | "inactive";

const CONTACT_FILTER_LABEL: Record<ContactFilter, string> = {
  all: "הכל",
  active: "פעילים",
  inactive: "לא פעילים",
};

function documentFileName(url: string): string {
  try {
    const clean = url.split("?")[0];
    return decodeURIComponent(clean.substring(clean.lastIndexOf("/") + 1)) || "מסמך";
  } catch {
    return "מסמך";
  }
}

type SortKey = "business" | "phone" | "template" | "status" | "sent_at" | "delivered_at" | "read_at" | "reply";

function SortableHeader({
  label,
  sortKey: key,
  activeKey,
  dir,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  activeKey: SortKey;
  dir: "asc" | "desc";
  onSort: (key: SortKey) => void;
}) {
  const isActive = key === activeKey;
  return (
    <th>
      <button
        type="button"
        onClick={() => onSort(key)}
        style={{
          background: "none",
          border: "none",
          padding: 0,
          font: "inherit",
          fontWeight: "inherit",
          color: "inherit",
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          gap: "0.25rem",
        }}
      >
        {label}
        <span style={{ opacity: isActive ? 1 : 0.25, fontSize: "0.75em" }}>{isActive && dir === "desc" ? "▲" : "▼"}</span>
      </button>
    </th>
  );
}

export default function BroadcastStatus() {
  const { session } = useAuth();
  const sessionToken = session?.sessionToken ?? "";
  const [sends, setSends] = useState<BroadcastSendRow[]>([]);
  const [summary, setSummary] = useState<SendStatusSummary | null>(null);
  const [batches, setBatches] = useState<BroadcastBatch[]>([]);
  const [batchId, setBatchId] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [panelSend, setPanelSend] = useState<BroadcastSendRow | null>(null);
  const [conversation, setConversation] = useState<ConversationMessage[]>([]);
  const [conversationLoading, setConversationLoading] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [replySending, setReplySending] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const batchIdRef = useRef(batchId);
  batchIdRef.current = batchId;
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<BroadcastSendRow["status"][]>([]);
  const [replyFilter, setReplyFilter] = useState<ReplyFilter>("all");
  const [contactFilter, setContactFilter] = useState<ContactFilter>("all");
  const [activeUpdating, setActiveUpdating] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("sent_at");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  function handleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "sent_at" || key === "delivered_at" || key === "read_at" ? "desc" : "asc");
    }
  }

  async function load(selectedBatchId: string, silent = false) {
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const [res, b] = await Promise.all([listMessageStatus(sessionToken, selectedBatchId || undefined), listBatches(sessionToken)]);
      setSends(res.sends);
      setSummary(res.summary);
      setBatches(b);
    } catch (err) {
      if (!silent) setError(err instanceof ApiError ? err.message : "שגיאה בטעינת סטטוסים");
    } finally {
      if (silent) {
        setRefreshing(false);
      } else {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void load("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const interval = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void load(batchIdRef.current, true);
    }, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);

  function openPanel(s: BroadcastSendRow) {
    setPanelSend(s);
    setReplyText("");
    setReplyError(null);
    // Mark as seen the moment a reply is actually opened — like email. Optimistic
    // local update so the dot clears instantly; the next poll will independently
    // confirm it from the server either way, so a failed background call here isn't destructive.
    if (hasReply(s) && !s.reply_seen_at) {
      const now = new Date().toISOString();
      setSends((prev) => prev.map((row) => (row.send_id === s.send_id ? { ...row, reply_seen_at: now } : row)));
      void markReplySeen(sessionToken, s.send_id).catch(() => {
        // best-effort
      });
    }
  }

  function closePanel() {
    setPanelSend(null);
    setConversation([]);
  }

  async function loadConversation(contactId: string, silent = false) {
    if (!silent) setConversationLoading(true);
    try {
      const res = await listConversation(sessionToken, contactId);
      setConversation(res.messages);
    } catch {
      // best-effort — the panel still shows the last-known reply_text from the row itself
    } finally {
      if (!silent) setConversationLoading(false);
    }
  }

  async function handleSendReply() {
    if (!panelSend || !replyText.trim()) return;
    setReplySending(true);
    setReplyError(null);
    try {
      const res = await sendReply(sessionToken, panelSend.contact_id, replyText.trim());
      if (!res.success) {
        setReplyError(res.error || "שגיאה בשליחת ההודעה");
        return;
      }
      setReplyText("");
      void loadConversation(panelSend.contact_id, true);
    } catch (err) {
      setReplyError(err instanceof ApiError ? err.message : "שגיאה בשליחת ההודעה");
    } finally {
      setReplySending(false);
    }
  }

  useEffect(() => {
    if (!panelSend) return;
    void loadConversation(panelSend.contact_id);
    const interval = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void loadConversation(panelSend.contact_id, true);
    }, 2500);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelSend?.contact_id]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") closePanel();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function toggleStatusFilter(st: BroadcastSendRow["status"]) {
    setStatusFilter((prev) => (prev.includes(st) ? prev.filter((x) => x !== st) : [...prev, st]));
  }

  /** Stat tiles double as one-click filters: clicking a tile shows only that status (clicking it again clears it). */
  function selectOnlyStatus(st: BroadcastSendRow["status"] | null) {
    setReplyFilter("all");
    setStatusFilter((prev) => (st === null || (prev.length === 1 && prev[0] === st) ? [] : [st]));
  }

  function clearFilters() {
    setSearch("");
    setStatusFilter([]);
    setReplyFilter("all");
    setContactFilter("all");
  }

  const filtersActive = search.trim() !== "" || statusFilter.length > 0 || replyFilter !== "all" || contactFilter !== "all";

  /**
   * Pauses / resumes the contact itself (broadcast_contacts.active), the same
   * flag as the פעיל/לא פעיל toggle on the contacts page. A paused contact is
   * left out of future campaigns; history and the conversation stay intact.
   * Applied locally to every row of that contact, so the table and panel
   * reflect it instantly — the next poll confirms it from the server.
   */
  async function handleToggleContactActive(s: BroadcastSendRow) {
    const next = !s.contact_active;
    if (!next && !confirm(`להעביר את ${s.business_name} ללא פעיל? הוא לא ייכלל בקמפיינים הבאים (ניתן להחזיר בכל עת).`)) return;
    setActiveUpdating(true);
    setError(null);
    try {
      await setContactActive(sessionToken, s.contact_id, next);
      setSends((prev) => prev.map((row) => (row.contact_id === s.contact_id ? { ...row, contact_active: next } : row)));
      setPanelSend((prev) => (prev && prev.contact_id === s.contact_id ? { ...prev, contact_active: next } : prev));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בעדכון סטטוס איש הקשר");
    } finally {
      setActiveUpdating(false);
    }
  }

  async function toggleTag(s: BroadcastSendRow, tag: string) {
    const had = s.reply_tags.includes(tag);
    const nextTags = had ? s.reply_tags.filter((t) => t !== tag) : [...s.reply_tags, tag];
    setSends((prev) => prev.map((row) => (row.send_id === s.send_id ? { ...row, reply_tags: nextTags } : row)));
    try {
      await setReplyTags(sessionToken, s.send_id, nextTags);
    } catch (err) {
      setSends((prev) => prev.map((row) => (row.send_id === s.send_id ? { ...row, reply_tags: s.reply_tags } : row)));
      setError(err instanceof ApiError ? err.message : "שגיאה בעדכון תגית");
    }
  }

  const filteredSends = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    return sends.filter((s) => {
      if (statusFilter.length > 0 && !statusFilter.includes(s.status)) return false;
      if (replyFilter === "replied" && !didReply(s)) return false;
      if (replyFilter === "not_replied" && didReply(s)) return false;
      if (replyFilter === "unseen" && !(hasReply(s) && !s.reply_seen_at)) return false;
      if (contactFilter === "active" && s.contact_active === false) return false;
      if (contactFilter === "inactive" && s.contact_active !== false) return false;
      if (q) {
        const text = [s.business_name, s.contact_name, s.city, s.template_name, s.reply_text, s.button_clicked, ...(s.reply_tags || [])]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        const phoneDigits = (s.phone || "").replace(/\D/g, "");
        // Phones are stored as 972…; let "050…" match too.
        const localPhone = phoneDigits.startsWith("972") ? "0" + phoneDigits.slice(3) : phoneDigits;
        const phoneHit = qDigits.length >= 3 && (phoneDigits.includes(qDigits) || localPhone.includes(qDigits));
        if (!text.includes(q) && !phoneHit) return false;
      }
      return true;
    });
  }, [sends, search, statusFilter, replyFilter, contactFilter]);

  const statusCounts = useMemo(() => {
    const counts: Partial<Record<BroadcastSendRow["status"], number>> = {};
    for (const s of sends) counts[s.status] = (counts[s.status] || 0) + 1;
    return counts;
  }, [sends]);

  const sortedSends = [...filteredSends].sort((a, b) => {
    function val(s: BroadcastSendRow): string | number {
      switch (sortKey) {
        case "business":
          return (s.business_name || "") + (s.contact_name ? ` (${s.contact_name})` : "");
        case "phone":
          return s.phone || "";
        case "template":
          return s.template_name || "";
        case "status":
          return s.status || "";
        case "sent_at":
          return s.sent_at ? new Date(s.sent_at).getTime() : 0;
        case "delivered_at":
          return s.delivered_at ? new Date(s.delivered_at).getTime() : 0;
        case "read_at":
          return s.read_at ? new Date(s.read_at).getTime() : 0;
        case "reply":
          return s.reply_text || s.button_clicked || "";
        default:
          return "";
      }
    }
    const va = val(a);
    const vb = val(b);
    let cmp: number;
    if (typeof va === "number" && typeof vb === "number") {
      cmp = va - vb;
    } else {
      cmp = String(va).localeCompare(String(vb), "he");
    }
    return sortDir === "asc" ? cmp : -cmp;
  });

  return (
    <div>
      {error && <div className="error-box">{error}</div>}

      <div className="toolbar">
        <select
          className="input-inline"
          value={batchId}
          onChange={(e) => {
            setBatchId(e.target.value);
            void load(e.target.value);
          }}
        >
          <option value="">כל הקמפיינים</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {new Date(b.created_at).toLocaleString("he-IL")} — {b.status}
            </option>
          ))}
        </select>
        <input
          className="input-inline"
          placeholder="חיפוש לפי עסק / טלפון / עיר / תוכן תשובה..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ minWidth: "16rem" }}
        />
        {filtersActive && (
          <button type="button" className="btn-link" onClick={clearFilters}>
            נקה סינון
          </button>
        )}
        {refreshing && (
          <span className="muted" style={{ fontSize: ".8rem" }}>
            מתעדכן...
          </span>
        )}
      </div>

      <div className="status-filters">
        <div className="status-filter-group">
          <span className="status-filter-label">סטטוס:</span>
          <div className="chip-row">
            {STATUS_FILTER_ORDER.filter((st) => (statusCounts[st] || 0) > 0 || statusFilter.includes(st)).map((st) => {
              const selected = statusFilter.includes(st);
              return (
                <button key={st} type="button" className={`chip${selected ? " chip-selected" : ""}`} onClick={() => toggleStatusFilter(st)}>
                  {selected ? "✓ " : ""}
                  {STATUS_LABEL[st]} ({statusCounts[st] || 0})
                </button>
              );
            })}
          </div>
        </div>
        <div className="status-filter-group">
          <span className="status-filter-label">תשובות:</span>
          <div className="chip-row">
            {(Object.keys(REPLY_FILTER_LABEL) as ReplyFilter[]).map((rf) => (
              <button key={rf} type="button" className={`chip${replyFilter === rf ? " chip-selected" : ""}`} onClick={() => setReplyFilter(rf)}>
                {REPLY_FILTER_LABEL[rf]}
              </button>
            ))}
          </div>
        </div>
        <div className="status-filter-group">
          <span className="status-filter-label">איש קשר:</span>
          <div className="chip-row">
            {(Object.keys(CONTACT_FILTER_LABEL) as ContactFilter[]).map((cf) => (
              <button key={cf} type="button" className={`chip${contactFilter === cf ? " chip-selected" : ""}`} onClick={() => setContactFilter(cf)}>
                {CONTACT_FILTER_LABEL[cf]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {summary && (
        <div className="stat-row">
          <button type="button" className={`stat-tile stat-tile-btn${!filtersActive ? " stat-tile-active" : ""}`} onClick={() => clearFilters()}>
            <span className="stat-value">{summary.total}</span>
            <span className="stat-label">סה"כ</span>
          </button>
          <button type="button" className={`stat-tile stat-tile-btn${statusFilter.length === 1 && statusFilter[0] === "queued" && replyFilter === "all" ? " stat-tile-active" : ""}`} onClick={() => selectOnlyStatus("queued")}>
            <span className="stat-value">{summary.queued}</span>
            <span className="stat-label">בתור</span>
          </button>
          <button type="button" className={`stat-tile stat-tile-btn${statusFilter.length === 1 && statusFilter[0] === "delivered" && replyFilter === "all" ? " stat-tile-active" : ""}`} onClick={() => selectOnlyStatus("delivered")}>
            <span className="stat-value">{summary.delivered}</span>
            <span className="stat-label">נמסר</span>
          </button>
          <button type="button" className={`stat-tile stat-tile-btn${statusFilter.length === 1 && statusFilter[0] === "read" && replyFilter === "all" ? " stat-tile-active" : ""}`} onClick={() => selectOnlyStatus("read")}>
            <span className="stat-value">{summary.read}</span>
            <span className="stat-label">נקרא</span>
          </button>
          <button type="button" className={`stat-tile stat-tile-btn stat-tile-danger${statusFilter.length === 1 && statusFilter[0] === "failed" && replyFilter === "all" ? " stat-tile-active" : ""}`} onClick={() => selectOnlyStatus("failed")}>
            <span className="stat-value">{summary.failed}</span>
            <span className="stat-label">נכשל</span>
          </button>
          <button
            type="button"
            className={`stat-tile stat-tile-btn${replyFilter === "replied" && statusFilter.length === 0 ? " stat-tile-active" : ""}`}
            onClick={() => {
              setStatusFilter([]);
              setReplyFilter((rf) => (rf === "replied" ? "all" : "replied"));
            }}
          >
            <span className="stat-value">{summary.replied}</span>
            <span className="stat-label">השיבו</span>
          </button>
        </div>
      )}

      {loading ? (
        <p className="muted">טוען...</p>
      ) : (
        <div className="table-wrap">
          {filtersActive && (
            <p className="muted" style={{ fontSize: ".8rem", margin: "0 0 .4rem" }}>
              מוצגות {sortedSends.length} מתוך {sends.length} הודעות
            </p>
          )}
          <table>
            <thead>
              <tr>
                <th></th>
                <SortableHeader label="עסק" sortKey="business" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="טלפון" sortKey="phone" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="תבנית" sortKey="template" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="סטטוס" sortKey="status" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="נשלח" sortKey="sent_at" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="נמסר" sortKey="delivered_at" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="נקרא" sortKey="read_at" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="תשובה" sortKey="reply" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
              </tr>
            </thead>
            <tbody>
              {sortedSends.map((s) => {
                const unread = hasReply(s) && !s.reply_seen_at;
                return (
                  <tr key={s.send_id} onClick={() => openPanel(s)} style={{ cursor: "pointer" }} title="לחץ לתצוגת השיחה בוואטסאפ">
                    <td>
                      {s.opted_out ? (
                        <span className="status-dot status-dot-danger" title="איש הקשר הוסר מרשימת התפוצה" />
                      ) : unread ? (
                        <span className="status-dot status-dot-ok" title="תשובה חדשה שלא נצפתה" />
                      ) : null}
                    </td>
                    <td>
                      {s.business_name}
                      {s.contact_name ? ` (${s.contact_name})` : ""}
                      {s.contact_active === false && (
                        <span className="chip chip-static chip-sm" style={{ marginInlineStart: "0.35rem" }}>
                          לא פעיל
                        </span>
                      )}
                    </td>
                    <td className="mono">{s.phone}</td>
                    <td>{s.template_name}</td>
                    <td>
                      <span className={`pill pill-status-${s.status}`}>{STATUS_LABEL[s.status]}</span>
                      {s.error && (
                        <div className="muted" style={{ fontSize: ".75rem" }} title={parseWaError(s.error).explanation}>
                          {parseWaError(s.error).title}
                        </div>
                      )}
                    </td>
                    <td>{s.sent_at ? new Date(s.sent_at).toLocaleString("he-IL") : "—"}</td>
                    <td>{s.delivered_at ? new Date(s.delivered_at).toLocaleString("he-IL") : "—"}</td>
                    <td>{s.read_at ? new Date(s.read_at).toLocaleString("he-IL") : "—"}</td>
                    <td>
                      {s.reply_text || (s.button_clicked ? `כפתור: ${s.button_clicked}` : "—")}
                      {s.reply_tags.length > 0 && (
                        <div className="chip-row" style={{ marginTop: "0.25rem" }}>
                          {s.reply_tags.map((tag) => (
                            <span key={tag} className="chip chip-static chip-sm">
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {sortedSends.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted" style={{ textAlign: "center", padding: "2rem" }}>
                    {sends.length === 0 ? "אין הודעות עדיין" : "אין הודעות שתואמות לסינון"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {panelSend && (
        <>
          <div
            onClick={closePanel}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 40 }}
          />
          <div
            style={{
              position: "fixed",
              top: 0,
              bottom: 0,
              insetInlineEnd: 0,
              width: "min(420px, 100vw)",
              background: "var(--paper, #fff)",
              boxShadow: "-4px 0 16px rgba(0,0,0,0.15)",
              zIndex: 50,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            <div style={{ padding: "1rem", borderBottom: "1px solid var(--linen)", display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <strong style={{ fontSize: "1.05rem" }}>
                  {panelSend.business_name}
                  {panelSend.contact_name ? ` (${panelSend.contact_name})` : ""}
                </strong>
                <div className="muted mono" style={{ fontSize: ".85rem", marginTop: "0.2rem" }}>{panelSend.phone}</div>
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginTop: "0.5rem", flexWrap: "wrap" }}>
                  <span className={`pill ${panelSend.contact_active !== false ? "pill-ok" : "pill-off"}`}>
                    {panelSend.contact_active !== false ? "פעיל" : "לא פעיל"}
                  </span>
                  <button
                    type="button"
                    className="btn-link"
                    disabled={activeUpdating}
                    onClick={() => void handleToggleContactActive(panelSend)}
                  >
                    {activeUpdating ? "מעדכן..." : panelSend.contact_active !== false ? "העבר ללא פעיל" : "החזר לפעיל"}
                  </button>
                </div>
              </div>
              <button type="button" className="btn-link" onClick={closePanel} aria-label="סגירה">✕</button>
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: "1rem" }}>
              {panelSend.opted_out && (
                <div className="error-box" style={{ marginBottom: "0.75rem" }}>
                  איש הקשר הוסר מרשימת התפוצה
                  {panelSend.opted_out_at && ` ב-${new Date(panelSend.opted_out_at).toLocaleString("he-IL")}`}.
                  לא יישלחו אליו הודעות תפוצה נוספות עד שמנהל יפעיל אותו מחדש בעמוד "אנשי קשר".
                </div>
              )}
              {panelSend.error &&
                (() => {
                  const info = parseWaError(panelSend.error);
                  return (
                    <div className="error-box" style={{ marginBottom: "0.75rem" }}>
                      <strong>{info.title}</strong>
                      <p style={{ margin: "0.4rem 0" }}>{info.explanation}</p>
                      {info.recommendation && <p style={{ margin: "0.4rem 0", fontWeight: 600 }}>💡 {info.recommendation}</p>}
                      <details style={{ marginTop: "0.5rem" }}>
                        <summary className="muted" style={{ cursor: "pointer", fontSize: ".75rem" }}>
                          פרטים טכניים מלאים
                        </summary>
                        <div className="mono muted" style={{ marginTop: "0.25rem", whiteSpace: "pre-wrap", fontSize: ".75rem" }}>
                          {info.raw}
                        </div>
                      </details>
                    </div>
                  );
                })()}

              {hasReply(panelSend) && (
                <div className="field" style={{ marginBottom: "1rem" }}>
                  <label>תגיות</label>
                  <div className="chip-row">
                    {REPLY_TAG_OPTIONS.map((tag) => {
                      const active = panelSend.reply_tags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          className={`chip${active ? " chip-selected" : ""}`}
                          onClick={() => void toggleTag(panelSend, tag)}
                        >
                          {active ? "✓ " : ""}{tag}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <p className="muted" style={{ fontSize: ".75rem", marginBottom: ".3rem" }} title="שם התבנית הפנימי">
                תבנית: {panelSend.template_name}
              </p>

              <div className="wa-preview">
                <div className="wa-bubble">
                  {panelSend.template_header_type === "text" && panelSend.template_header_text && (
                    <div className="wa-header-text">{panelSend.template_header_text}</div>
                  )}

                  {panelSend.template_header_type === "image" && panelSend.template_header_media_url && (
                    <div className="wa-header-media">
                      <img src={panelSend.template_header_media_url} alt="" />
                    </div>
                  )}

                  {panelSend.template_header_type === "video" && panelSend.template_header_media_url && (
                    <div className="wa-header-media wa-header-media-video">
                      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                      <video src={panelSend.template_header_media_url} controls preload="metadata" />
                    </div>
                  )}

                  {panelSend.template_header_type === "document" && panelSend.template_header_media_url && (
                    <div className="wa-header-doc">
                      <a href={panelSend.template_header_media_url} target="_blank" rel="noreferrer" className="wa-doc-link">
                        📄 <span className="wa-doc-name">{documentFileName(panelSend.template_header_media_url)}</span>
                      </a>
                    </div>
                  )}

                  <div className="wa-body">
                    {panelSend.template_body_text || `תבנית: ${panelSend.template_name}`}
                    <div className="muted mono" style={{ fontSize: ".75rem", marginTop: "0.3rem" }}>
                      {panelSend.sent_at && `נשלח ${new Date(panelSend.sent_at).toLocaleTimeString("he-IL")}`}
                      {panelSend.delivered_at && ` · נמסר ✓✓`}
                      {panelSend.read_at && ` · נקרא ✓✓`}
                    </div>
                  </div>
                  {panelSend.template_footer_text && <div className="wa-footer">{panelSend.template_footer_text}</div>}
                </div>
                {panelSend.template_buttons && panelSend.template_buttons.length > 0 && (
                  <div className="wa-buttons">
                    {panelSend.template_buttons.map((b, i) => (
                      <div key={i} className="wa-button">
                        {b.type === "url" && "🔗 "}
                        {b.type === "phone" && "📞 "}
                        {b.text}
                      </div>
                    ))}
                  </div>
                )}

                {conversationLoading ? (
                  <p className="muted" style={{ fontSize: ".85rem", marginTop: "0.5rem" }}>טוען שיחה...</p>
                ) : conversation.length > 0 ? (
                  conversation.map((m) => (
                    <div
                      key={m.id}
                      className="wa-bubble"
                      style={{
                        marginTop: "0.5rem",
                        background: m.direction === "inbound" ? "#dcf8c6" : "var(--sand)",
                        marginInlineStart: m.direction === "outbound" ? "2rem" : 0,
                      }}
                    >
                      <div className="wa-body">
                        {m.body}
                        <div className="muted" style={{ fontSize: ".7rem", marginTop: "0.25rem" }}>
                          {new Date(m.created_at).toLocaleString("he-IL")}
                        </div>
                      </div>
                    </div>
                  ))
                ) : panelSend.reply_text || panelSend.button_clicked ? (
                  <div className="wa-bubble" style={{ marginTop: "0.5rem", background: "#dcf8c6" }}>
                    <div className="wa-body">{panelSend.reply_text || `לחץ על כפתור: ${panelSend.button_clicked}`}</div>
                  </div>
                ) : (
                  <p className="muted" style={{ fontSize: ".8rem", marginTop: "0.5rem" }}>אין עדיין תגובה מאיש הקשר</p>
                )}
              </div>
            </div>

            <div style={{ padding: "0.75rem 1rem", borderTop: "1px solid var(--linen)" }}>
              {replyError && <div className="error-box" style={{ marginBottom: "0.5rem", fontSize: ".85rem" }}>{replyError}</div>}
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <input
                  className="input-inline"
                  style={{ flex: 1 }}
                  placeholder="כתוב תשובה..."
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !replySending) void handleSendReply();
                  }}
                />
                <button type="button" className="btn" style={{ width: "auto" }} disabled={replySending || !replyText.trim()} onClick={() => void handleSendReply()}>
                  {replySending ? "שולח..." : "שליחה"}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
