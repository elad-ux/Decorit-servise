import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import Modal from "../../components/Modal";
import ContactsImportModal from "./ContactsImportModal";
import {
  type BroadcastCategory,
  type BroadcastContact,
  addCategory,
  bulkDeleteContacts,
  deleteCategory,
  deleteContact,
  downloadContactImportTemplate,
  downloadContactsCsv,
  listCategories,
  listContacts,
  markContactOptedOut,
  reactivateContact,
  setContactActive,
  upsertContact,
} from "../../lib/broadcast";

type FormState = {
  id?: string;
  business_name: string;
  contact_name: string;
  phone: string;
  city: string;
  categoryIds: string[];
};

const EMPTY_FORM: FormState = { business_name: "", contact_name: "", phone: "", city: "", categoryIds: [] };

type SortKey = "business_name" | "contact_name" | "phone" | "city" | "categories" | "active" | "opted_out";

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

export default function BroadcastContacts() {
  const { session } = useAuth();
  const [contacts, setContacts] = useState<BroadcastContact[]>([]);
  const [categories, setCategories] = useState<BroadcastCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [cityFilter, setCityFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [managingCategories, setManagingCategories] = useState(false);
  const [deletingCategoryId, setDeletingCategoryId] = useState<string | null>(null);
  const [editing, setEditing] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkAddCategoryId, setBulkAddCategoryId] = useState("");
  const [bulkRemoveCategoryId, setBulkRemoveCategoryId] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("business_name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const sessionToken = session?.sessionToken ?? "";

  function handleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  async function load() {
    setLoading(true);
    setError(null);
    setSelectedIds(new Set());
    try {
      const [c, cats] = await Promise.all([
        listContacts(sessionToken, showArchived ? "archived" : "active"),
        listCategories(sessionToken),
      ]);
      setContacts(c);
      setCategories(cats);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת אנשי הקשר");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showArchived]);

  const cities = useMemo(
    () => Array.from(new Set(contacts.map((c) => c.city).filter((c): c is string => !!c))).sort(),
    [contacts],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contacts.filter((c) => {
      if (cityFilter && c.city !== cityFilter) return false;
      if (categoryFilter && !c.categories.some((cat) => cat.name === categoryFilter)) return false;
      if (!q) return true;
      return (
        c.business_name.toLowerCase().includes(q) ||
        (c.contact_name ?? "").toLowerCase().includes(q) ||
        (c.phone ?? "").includes(q)
      );
    });
  }, [contacts, search, cityFilter, categoryFilter]);

  const sortedFiltered = useMemo(() => {
    function sortValue(c: BroadcastContact): string | number {
      switch (sortKey) {
        case "business_name":
          return c.business_name || "";
        case "contact_name":
          return c.contact_name || "";
        case "phone":
          return c.phone || "";
        case "city":
          return c.city || "";
        case "categories":
          return c.categories.map((cat) => cat.name).sort().join(", ");
        case "active":
          return c.active ? 1 : 0;
        case "opted_out":
          return c.opted_out ? 1 : 0;
        default:
          return "";
      }
    }
    const sorted = [...filtered].sort((a, b) => {
      const va = sortValue(a);
      const vb = sortValue(b);
      let cmp: number;
      if (typeof va === "number" && typeof vb === "number") {
        cmp = va - vb;
      } else {
        cmp = String(va).localeCompare(String(vb), "he");
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
    return sorted;
  }, [filtered, sortKey, sortDir]);

  const selectedRows = useMemo(() => contacts.filter((c) => selectedIds.has(c.id)), [contacts, selectedIds]);

  /** Categories every selected contact has in common — the only ones it makes sense to offer for bulk removal. */
  const commonCategoryIds = useMemo(() => {
    if (selectedRows.length === 0) return [];
    const [first, ...rest] = selectedRows.map((c) => new Set(c.categories.map((cat) => cat.id)));
    return categories.filter((cat) => first.has(cat.id) && rest.every((s) => s.has(cat.id))).map((cat) => cat.id);
  }, [selectedRows, categories]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllFiltered() {
    setSelectedIds((prev) => {
      const allSelected = sortedFiltered.length > 0 && sortedFiltered.every((c) => prev.has(c.id));
      if (allSelected) return new Set();
      return new Set(sortedFiltered.map((c) => c.id));
    });
  }

  async function handleBulkDelete() {
    if (selectedIds.size === 0) return;
    if (!confirm(`למחוק ${selectedIds.size} אנשי קשר?`)) return;
    setBulkBusy(true);
    setError(null);
    try {
      await bulkDeleteContacts(sessionToken, [...selectedIds]);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה במחיקה מרובה");
    } finally {
      setBulkBusy(false);
    }
  }

  /**
   * There's no bulk category endpoint on the join table (the n8n
   * bulk_update_category action writes the legacy unused `category`
   * column, not broadcast_contact_categories) — so this reuses the
   * same per-contact upsertContact path the single-edit form already
   * goes through, once per selected contact.
   */
  async function bulkChangeCategory(categoryId: string, mode: "add" | "remove") {
    if (selectedRows.length === 0) return;
    setBulkBusy(true);
    setError(null);
    try {
      const results = await Promise.allSettled(
        selectedRows.map((c) => {
          const current = c.categories.map((cat) => cat.id);
          const next =
            mode === "add"
              ? current.includes(categoryId)
                ? current
                : [...current, categoryId]
              : current.filter((id) => id !== categoryId);
          return upsertContact(sessionToken, {
            id: c.id,
            business_name: c.business_name,
            contact_name: c.contact_name,
            phone: c.phone ?? "",
            city: c.city,
            category_ids: next,
          });
        }),
      );
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed > 0) {
        setError(`עודכנו ${results.length - failed} מתוך ${results.length} — ${failed} נכשלו`);
      }
      setBulkAddCategoryId("");
      setBulkRemoveCategoryId("");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בעדכון קטגוריות");
    } finally {
      setBulkBusy(false);
    }
  }

  function toggleCategoryInForm(id: string) {
    if (!editing) return;
    setEditing({
      ...editing,
      categoryIds: editing.categoryIds.includes(id)
        ? editing.categoryIds.filter((c) => c !== id)
        : [...editing.categoryIds, id],
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    setError(null);
    try {
      await upsertContact(sessionToken, {
        id: editing.id,
        business_name: editing.business_name,
        contact_name: editing.contact_name || null,
        phone: editing.phone,
        city: editing.city || null,
        category_ids: editing.categoryIds,
      });
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בשמירה");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(c: BroadcastContact) {
    if (!confirm(`למחוק את ${c.business_name}?`)) return;
    try {
      await deleteContact(sessionToken, c.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה במחיקה");
    }
  }

  async function handleToggleActive(c: BroadcastContact) {
    if (!c.active && !c.phone) {
      setError(`ל${c.business_name} אין טלפון. אפשר להוסיף אותו בעריכה ואז להפעיל.`);
      return;
    }
    try {
      await setContactActive(sessionToken, c.id, !c.active);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בעדכון");
    }
  }

  async function handleOptOutToggle(c: BroadcastContact) {
    try {
      if (c.opted_out) await reactivateContact(sessionToken, c.id);
      else await markContactOptedOut(sessionToken, c.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בעדכון");
    }
  }

  /** Undoes whichever archived state(s) a contact has — "לא פעיל" and "הוסר" are independent flags, so a contact can carry either or both. */
  async function handleRestore(c: BroadcastContact) {
    if (!c.active && !c.phone) {
      setError(`ל${c.business_name} אין טלפון. אפשר להוסיף אותו בעריכה ואז לשחזר.`);
      return;
    }
    try {
      if (!c.active) await setContactActive(sessionToken, c.id, true);
      if (c.opted_out) await reactivateContact(sessionToken, c.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בשחזור");
    }
  }

  async function handleDeleteCategory(cat: BroadcastCategory) {
    if (!confirm(`למחוק את הקטגוריה "${cat.name}"?`)) return;
    setDeletingCategoryId(cat.id);
    try {
      await deleteCategory(sessionToken, cat.id);
      if (categoryFilter === cat.name) setCategoryFilter("");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה במחיקת קטגוריה");
    } finally {
      setDeletingCategoryId(null);
    }
  }

  async function handleAddCategory() {
    const name = prompt("שם קטגוריה חדשה:");
    if (!name) return;
    try {
      await addCategory(sessionToken, name);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה ביצירת קטגוריה");
    }
  }

  return (
    <div>
      {error && <div className="error-box">{error}</div>}

      <div className="toolbar">
        <input
          className="input-inline"
          placeholder="חיפוש לפי שם / טלפון..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className="input-inline" value={cityFilter} onChange={(e) => setCityFilter(e.target.value)}>
          <option value="">כל הערים</option>
          {cities.map((city) => (
            <option key={city} value={city}>
              {city}
            </option>
          ))}
        </select>
        <select className="input-inline" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value="">כל הקטגוריות</option>
          {categories.map((cat) => (
            <option key={cat.id} value={cat.name}>
              {cat.name}
            </option>
          ))}
        </select>
        <button type="button" className="btn-link" onClick={handleAddCategory}>
          + קטגוריה חדשה
        </button>
        <button type="button" className="btn-link" onClick={() => setManagingCategories(true)}>
          ניהול קטגוריות
        </button>
        {!showArchived && (
          <>
            <button type="button" className="btn-link" onClick={downloadContactImportTemplate}>
              הורדת תבנית לייבוא
            </button>
            <button type="button" className="btn-link" onClick={() => setImporting(true)}>
              ייבוא מקובץ
            </button>
          </>
        )}
        <button
          type="button"
          className="btn-link"
          disabled={sortedFiltered.length === 0}
          onClick={() => downloadContactsCsv(sortedFiltered)}
        >
          ייצוא לקובץ ({sortedFiltered.length})
        </button>
        {!showArchived && (
          <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => setEditing(EMPTY_FORM)}>
            + איש קשר חדש
          </button>
        )}
      </div>

      <nav className="tabs">
        <button type="button" className={`tab${showArchived ? "" : " active"}`} onClick={() => setShowArchived(false)}>
          אנשי קשר
        </button>
        <button type="button" className={`tab${showArchived ? " active" : ""}`} onClick={() => setShowArchived(true)}>
          ארכיון
        </button>
      </nav>

      {selectedIds.size > 0 && (
        <div className="toolbar" style={{ marginBottom: "0.75rem" }}>
          <span className="muted">נבחרו {selectedIds.size}</span>
          <button type="button" className="btn-link btn-link-danger" disabled={bulkBusy} onClick={() => void handleBulkDelete()}>
            מחיקה מרובה
          </button>
          <select
            className="input-inline"
            value={bulkAddCategoryId}
            disabled={bulkBusy || categories.length === 0}
            onChange={(e) => {
              const id = e.target.value;
              setBulkAddCategoryId(id);
              if (id) void bulkChangeCategory(id, "add");
            }}
          >
            <option value="">הוספת קטגוריה...</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>
          <select
            className="input-inline"
            value={bulkRemoveCategoryId}
            disabled={bulkBusy || commonCategoryIds.length === 0}
            onChange={(e) => {
              const id = e.target.value;
              setBulkRemoveCategoryId(id);
              if (id) void bulkChangeCategory(id, "remove");
            }}
          >
            <option value="">{commonCategoryIds.length === 0 ? "אין קטגוריה משותפת להסרה" : "הסרת קטגוריה..."}</option>
            {categories
              .filter((cat) => commonCategoryIds.includes(cat.id))
              .map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
          </select>
        </div>
      )}

      {loading ? (
        <p className="muted">טוען...</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={sortedFiltered.length > 0 && sortedFiltered.every((c) => selectedIds.has(c.id))}
                    onChange={toggleSelectAllFiltered}
                    aria-label="בחירת הכל"
                  />
                </th>
                <SortableHeader label="עסק" sortKey="business_name" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="איש קשר" sortKey="contact_name" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="טלפון" sortKey="phone" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="עיר" sortKey="city" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                <SortableHeader label="קטגוריות" sortKey="categories" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                {showArchived ? (
                  <th>סטטוס</th>
                ) : (
                  <>
                    <SortableHeader label="פעיל" sortKey="active" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                    <SortableHeader label="הסרה" sortKey="opted_out" activeKey={sortKey} dir={sortDir} onSort={handleSort} />
                  </>
                )}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {sortedFiltered.map((c) => (
                <tr key={c.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(c.id)}
                      onChange={() => toggleSelect(c.id)}
                      aria-label={`בחירת ${c.business_name}`}
                    />
                  </td>
                  <td>{c.business_name}</td>
                  <td>{c.contact_name || "—"}</td>
                  <td className="mono">{c.phone || "—"}</td>
                  <td>{c.city || "—"}</td>
                  <td>
                    {c.categories.length === 0 ? (
                      "—"
                    ) : (
                      <div className="chip-row">
                        {c.categories.map((cat) => (
                          <span key={cat.id} className="chip chip-static">
                            {cat.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  {showArchived ? (
                    <td>
                      <div className="chip-row">
                        {!c.active && <span className="chip chip-static">לא פעיל</span>}
                        {c.opted_out && <span className="chip chip-static">הוסר</span>}
                      </div>
                    </td>
                  ) : (
                    <>
                      <td>
                        <button type="button" className={`pill ${c.active ? "pill-ok" : "pill-off"}`} onClick={() => void handleToggleActive(c)}>
                          {c.active ? "פעיל" : "לא פעיל"}
                        </button>
                      </td>
                      <td>
                        <button
                          type="button"
                          className={`pill ${c.opted_out ? "pill-danger" : "pill-neutral"}`}
                          onClick={() => void handleOptOutToggle(c)}
                        >
                          {c.opted_out ? "הוסר" : "רשום"}
                        </button>
                      </td>
                    </>
                  )}
                  <td>
                    {showArchived ? (
                      <>
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() =>
                            setEditing({
                              id: c.id,
                              business_name: c.business_name,
                              contact_name: c.contact_name ?? "",
                              phone: c.phone ?? "",
                              city: c.city ?? "",
                              categoryIds: c.categories.map((cat) => cat.id),
                            })
                          }
                        >
                          עריכה
                        </button>
                        {" · "}
                        <button type="button" className="btn-link" onClick={() => void handleRestore(c)}>
                          שחזור
                        </button>
                        {" · "}
                        <button type="button" className="btn-link btn-link-danger" onClick={() => void handleDelete(c)}>
                          מחיקה לצמיתות
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() =>
                            setEditing({
                              id: c.id,
                              business_name: c.business_name,
                              contact_name: c.contact_name ?? "",
                              phone: c.phone ?? "",
                              city: c.city ?? "",
                              categoryIds: c.categories.map((cat) => cat.id),
                            })
                          }
                        >
                          עריכה
                        </button>
                        {" · "}
                        <button type="button" className="btn-link btn-link-danger" onClick={() => void handleDelete(c)}>
                          מחיקה
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {sortedFiltered.length === 0 && (
                <tr>
                  <td colSpan={showArchived ? 8 : 9} className="muted" style={{ textAlign: "center", padding: "2rem" }}>
                    {showArchived ? "הארכיון ריק" : "אין אנשי קשר תואמים"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <Modal title={editing.id ? "עריכת איש קשר" : "איש קשר חדש"} onClose={() => setEditing(null)}>
          <form onSubmit={handleSave}>
            <div className="field">
              <label>שם העסק</label>
              <input required value={editing.business_name} onChange={(e) => setEditing({ ...editing, business_name: e.target.value })} />
            </div>
            <div className="field">
              <label>איש קשר</label>
              <input value={editing.contact_name} onChange={(e) => setEditing({ ...editing, contact_name: e.target.value })} />
            </div>
            <div className="field">
              <label>טלפון</label>
              <input required value={editing.phone} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} />
            </div>
            <div className="field">
              <label>עיר</label>
              <input value={editing.city} onChange={(e) => setEditing({ ...editing, city: e.target.value })} />
            </div>
            <div className="field">
              <label>קטגוריות (אפשר לבחור כמה)</label>
              <div className="chip-row">
                {categories.map((cat) => {
                  const selected = editing.categoryIds.includes(cat.id);
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      className={`chip${selected ? " chip-selected" : ""}`}
                      onClick={() => toggleCategoryInForm(cat.id)}
                    >
                      {selected ? "✓ " : ""}
                      {cat.name}
                    </button>
                  );
                })}
                {categories.length === 0 && <span className="muted">אין קטגוריות עדיין — הוסיפו אחת מהתפריט</span>}
              </div>
            </div>
            <button className="btn btn-with-spinner" type="submit" disabled={saving}>
              {saving && <span className="spinner" />}
              {saving ? "שומר..." : "שמירה"}
            </button>
          </form>
        </Modal>
      )}

      {managingCategories && (
        <Modal title="ניהול קטגוריות" onClose={() => setManagingCategories(false)}>
          <p className="muted">אפשר למחוק רק קטגוריה ריקה. הספירה כוללת גם אנשי קשר בארכיון ושביקשו הסרה.</p>
          {categories.length === 0 ? (
            <span className="muted">אין קטגוריות</span>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>קטגוריה</th>
                  <th>אנשי קשר</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {categories.map((cat) => {
                  const count = cat.contact_count;
                  const isEmpty = count === 0;
                  return (
                    <tr key={cat.id}>
                      <td>{cat.name}</td>
                      <td>{count ?? "—"}</td>
                      <td>
                        {isEmpty ? (
                          <button
                            type="button"
                            className="btn-link"
                            title="מחיקת קטגוריה"
                            disabled={deletingCategoryId !== null}
                            onClick={() => void handleDeleteCategory(cat)}
                          >
                            {deletingCategoryId === cat.id ? "מוחק..." : "🗑 מחיקה"}
                          </button>
                        ) : (
                          <span className="muted">{count === undefined ? "" : "לא ריקה"}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Modal>
      )}

      {importing && (
        <ContactsImportModal
          sessionToken={sessionToken}
          existingCategoryNames={categories.map((c) => c.name)}
          onClose={() => setImporting(false)}
          onImported={() => void load()}
        />
      )}
    </div>
  );
}
