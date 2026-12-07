import { useRef, useState } from "react";
import { ApiError } from "../../lib/api";
import {
  DOC_TYPE_LABEL,
  FILE_MAX_BYTES,
  SENSITIVE_DOC_TYPES,
  type DocType,
  type ProductDetail,
  type ProductDocument,
  deleteDocument,
  formatDate,
  getDocUrl,
  updateDocument,
  uploadDocument,
} from "../../lib/products";

interface Pending {
  key: string;
  file: File;
  title: string;
  doc_type: DocType;
  sensitive: boolean;
  status: "ready" | "uploading" | "done" | "error";
  error?: string;
}

function guessType(file: File): DocType {
  const n = file.name.toLowerCase();
  if (/invoice|חשבונית|\bpi\b|proforma/.test(n)) return "invoice";
  if (/quot|offer|הצעת/.test(n)) return "quote";
  if (/\bce\b|_ce|ce_/.test(n)) return "ce";
  if (/fcc/.test(n)) return "fcc";
  if (/manual|מדריך/.test(n)) return "manual";
  if (/datasheet|spec|מפרט/.test(n)) return "datasheet";
  if (/report|test|דוח/.test(n)) return "lab_test_report";
  if (/origin|מקור/.test(n)) return "certificate_of_origin";
  if (/doc|declaration|הצהרה/.test(n)) return "declaration_of_conformity";
  if (file.type.startsWith("image/")) return "photo";
  return "other";
}

const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";

export default function DocumentsSection({
  p,
  token,
  canEdit,
  isAdmin,
  onChanged,
}: {
  p: ProductDetail;
  token: string;
  canEdit: boolean;
  isAdmin: boolean;
  onChanged: () => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("");
  const urls = p.urls ?? {};

  function addFiles(files: FileList | null) {
    if (!files) return;
    const next: Pending[] = [];
    for (const f of Array.from(files)) {
      const ok = /\.(pdf|jpe?g|png|webp)$/i.test(f.name);
      next.push({
        key: `${f.name}-${f.size}-${Math.random()}`,
        file: f,
        title: f.name.replace(/\.[^.]+$/, ""),
        doc_type: guessType(f),
        sensitive: false,
        status: !ok || f.size > FILE_MAX_BYTES ? "error" : "ready",
        error: !ok ? "רק PDF או תמונה (JPG / PNG / WEBP)" : f.size > FILE_MAX_BYTES ? "הקובץ גדול מ-8MB" : undefined,
      });
    }
    setPending((p0) => [...p0, ...next]);
    if (input.current) input.current.value = "";
  }

  function patch(key: string, patch0: Partial<Pending>) {
    setPending((list) => list.map((x) => (x.key === key ? { ...x, ...patch0 } : x)));
  }

  async function uploadAll() {
    setError(null);
    let any = false;
    for (const item of pending) {
      if (item.status !== "ready" && item.status !== "error") continue;
      if (item.error && item.status === "error" && (item.file.size > FILE_MAX_BYTES || !/\.(pdf|jpe?g|png|webp)$/i.test(item.file.name))) continue;
      if (!item.title.trim()) {
        patch(item.key, { status: "error", error: "חובה לתת שם לקובץ" });
        continue;
      }
      patch(item.key, { status: "uploading", error: undefined });
      try {
        await uploadDocument(token, p.id, item.file, { title: item.title.trim(), doc_type: item.doc_type, sensitive: item.sensitive });
        patch(item.key, { status: "done" });
        any = true;
      } catch (err) {
        patch(item.key, { status: "error", error: err instanceof ApiError ? err.message : "ההעלאה נכשלה" });
      }
    }
    if (any) {
      await onChanged();
      setPending((list) => list.filter((x) => x.status !== "done"));
    }
  }

  const uploading = pending.some((x) => x.status === "uploading");
  const docs = filter ? p.documents.filter((d) => d.doc_type === filter) : p.documents;
  const typesInUse = Array.from(new Set(p.documents.map((d) => d.doc_type)));

  return (
    <div className="pf-panel">
      {error && <div className="error-box">{error}</div>}
      {canEdit && (
        <div className="pf-upload">
          <input ref={input} type="file" accept={ACCEPT} multiple hidden onChange={(e) => addFiles(e.target.files)} />
          <div
            className="pf-dropzone"
            role="button"
            tabIndex={0}
            onClick={() => input.current?.click()}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              addFiles(e.dataTransfer.files);
            }}
          >
            📎 לחצו או גררו לכאן קבצים — PDF או תמונות, עד 8MB לקובץ
          </div>
          {pending.length > 0 && (
            <div className="pf-pending">
              {pending.map((x) => (
                <div key={x.key} className={`pf-pending-row pf-pending-${x.status}`}>
                  <span className="fleet-days pf-pending-file">{x.file.name}</span>
                  <input
                    className="input-inline"
                    placeholder="מה יש בקובץ? (חובה)"
                    value={x.title}
                    disabled={x.status === "uploading" || x.status === "done"}
                    onChange={(e) => patch(x.key, { title: e.target.value, status: "ready", error: undefined })}
                  />
                  <select
                    className="input-inline"
                    value={x.doc_type}
                    disabled={x.status === "uploading" || x.status === "done"}
                    onChange={(e) => patch(x.key, { doc_type: e.target.value as DocType })}
                  >
                    {(Object.keys(DOC_TYPE_LABEL) as DocType[]).map((k) => (
                      <option key={k} value={k}>
                        {DOC_TYPE_LABEL[k]}
                      </option>
                    ))}
                  </select>
                  {isAdmin && !SENSITIVE_DOC_TYPES.includes(x.doc_type) && (
                    <label className="pf-check" title="רק מנהל מערכת יראה את הקובץ">
                      <input type="checkbox" checked={x.sensitive} onChange={(e) => patch(x.key, { sensitive: e.target.checked })} />
                      🔒 רגיש
                    </label>
                  )}
                  {SENSITIVE_DOC_TYPES.includes(x.doc_type) && <span className="fleet-tag fleet-tag-orange">🔒 מנהל מערכת בלבד</span>}
                  <span className="pf-pending-status">
                    {x.status === "uploading" && "מעלה..."}
                    {x.status === "done" && "✓"}
                    {x.status === "error" && <span className="btn-link-danger">{x.error}</span>}
                  </span>
                  {x.status !== "uploading" && (
                    <button type="button" className="btn-link" onClick={() => setPending((l) => l.filter((y) => y.key !== x.key))} aria-label="הסר מהרשימה">
                      ✕
                    </button>
                  )}
                </div>
              ))}
              <button type="button" className="btn btn-sm" style={{ width: "auto" }} disabled={uploading} onClick={uploadAll}>
                {uploading ? "מעלה..." : `העלאת ${pending.filter((x) => x.status === "ready").length} קבצים`}
              </button>
            </div>
          )}
        </div>
      )}

      {typesInUse.length > 1 && (
        <div className="chip-row" style={{ margin: "1rem 0 0.5rem" }}>
          <button type="button" className={`chip${filter === "" ? " chip-selected" : ""}`} onClick={() => setFilter("")}>
            הכל ({p.documents.length})
          </button>
          {typesInUse.map((t) => (
            <button key={t} type="button" className={`chip${filter === t ? " chip-selected" : ""}`} onClick={() => setFilter(t)}>
              {DOC_TYPE_LABEL[t]} ({p.documents.filter((d) => d.doc_type === t).length})
            </button>
          ))}
        </div>
      )}

      {p.documents.length === 0 && <p className="muted" style={{ marginTop: "1rem" }}>אין עדיין מסמכים בתיק.</p>}
      <div className="pf-docs">
        {docs.map((d) => (
          <DocRow key={d.id} d={d} thumb={d.mime_type?.startsWith("image/") ? urls[d.file_path] : undefined} token={token} canEdit={canEdit} isAdmin={isAdmin} onChanged={onChanged} onError={setError} />
        ))}
      </div>
    </div>
  );
}

function DocRow({
  d,
  thumb,
  token,
  canEdit,
  isAdmin,
  onChanged,
  onError,
}: {
  d: ProductDocument;
  thumb?: string;
  token: string;
  canEdit: boolean;
  isAdmin: boolean;
  onChanged: () => Promise<void>;
  onError: (m: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(d.title);
  const [type, setType] = useState<DocType>(d.doc_type);
  const [busy, setBusy] = useState(false);

  async function open() {
    // open the tab synchronously so mobile popup blockers allow it, then point it at the signed URL
    const w = window.open("", "_blank");
    try {
      const url = await getDocUrl(token, d.id);
      if (w) w.location.href = url;
      else window.location.href = url;
    } catch (err) {
      w?.close();
      onError(err instanceof ApiError ? err.message : "לא ניתן לפתוח את הקובץ");
    }
  }

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    onError(null);
    try {
      await fn();
      await onChanged();
      setEditing(false);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "הפעולה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pf-doc">
      <button type="button" className="pf-doc-thumb" onClick={open} aria-label={`פתיחת ${d.title}`}>
        {thumb ? <img src={thumb} alt="" loading="lazy" /> : <span className="pf-doc-icon">{d.mime_type === "application/pdf" ? "PDF" : "📄"}</span>}
      </button>
      <div className="pf-doc-body">
        {editing ? (
          <div className="pf-doc-edit">
            <input className="input-inline" value={title} onChange={(e) => setTitle(e.target.value)} />
            <select className="input-inline" value={type} onChange={(e) => setType(e.target.value as DocType)}>
              {(Object.keys(DOC_TYPE_LABEL) as DocType[]).map((k) => (
                <option key={k} value={k}>
                  {DOC_TYPE_LABEL[k]}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-sm" style={{ width: "auto" }} disabled={busy || !title.trim()} onClick={() => run(() => updateDocument(token, d.id, { title, doc_type: type }))}>
              שמירה
            </button>
            <button type="button" className="btn-link" onClick={() => setEditing(false)}>
              ביטול
            </button>
          </div>
        ) : (
          <button type="button" className="pf-doc-title" onClick={open}>
            {d.title}
          </button>
        )}
        <div className="pf-doc-meta">
          <span className="fleet-tag fleet-tag-off">{DOC_TYPE_LABEL[d.doc_type] ?? d.doc_type}</span>
          {d.sensitive && <span className="fleet-tag fleet-tag-orange">🔒 מנהל מערכת בלבד</span>}
          <span className="fleet-days">
            {formatDate(d.uploaded_at)}
            {d.uploaded_by_name ? ` · ${d.uploaded_by_name}` : ""}
            {d.size_kb ? ` · ${d.size_kb >= 1024 ? (d.size_kb / 1024).toFixed(1) + "MB" : d.size_kb + "KB"}` : ""}
            {d.source === "whatsapp" ? " · מוואטסאפ" : ""}
          </span>
        </div>
      </div>
      {canEdit && !editing && (
        <div className="pf-doc-actions">
          <button type="button" className="btn-link" onClick={() => setEditing(true)}>
            ✏️
          </button>
          {isAdmin && !SENSITIVE_DOC_TYPES.includes(d.doc_type) && (
            <button
              type="button"
              className="btn-link"
              disabled={busy}
              title={d.sensitive ? "להפוך לגלוי לכל מי שרואה את התיק" : "להסתיר — רק מנהל מערכת יראה"}
              onClick={() => run(() => updateDocument(token, d.id, { sensitive: !d.sensitive }))}
            >
              {d.sensitive ? "🔓" : "🔒"}
            </button>
          )}
          <button
            type="button"
            className="btn-link btn-link-danger"
            disabled={busy}
            onClick={() => {
              if (confirm(`למחוק את "${d.title}" מהתיק?`)) void run(() => deleteDocument(token, d.id));
            }}
          >
            🗑
          </button>
        </div>
      )}
    </div>
  );
}
