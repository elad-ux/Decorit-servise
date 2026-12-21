import { useState } from "react";
import { useAuth } from "../../lib/auth";
import { importStep, type ImportSummary } from "../../lib/inventory";
import { IMPORT_COLUMNS, parseCatalogFile, type ImportRow } from "../../lib/inventoryCsv";
import { InvHeader } from "./InvHeader";

const CHUNK = 1000;
const n = (x: number) => x.toLocaleString("he-IL");

/**
 * Catalog import from the file saved in SSMS. Sends the rows in chunks of
 * ~1,000 to a staging area, shows the summary, and only on confirmation
 * updates the catalog. An import cut off in the middle never marks items
 * inactive (the server refuses to commit an incomplete import).
 */
export default function Import() {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const [file, setFile] = useState<{ name: string; rows: ImportRow[]; errors: { line: number; columns: number }[]; emptyKeys: number } | null>(null);
  const [importId, setImportId] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [done, setDone] = useState<ImportSummary | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const read = async (f: File) => {
    setError("");
    setSummary(null);
    setDone(null);
    setImportId(null);
    const text = new TextDecoder("utf-8").decode(await f.arrayBuffer());
    const p = parseCatalogFile(text);
    setFile({ name: f.name, ...p });
  };

  const upload = async () => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const { import_id } = await importStep<{ import_id: string }>(token, { step: "begin", expected_rows: file.rows.length, file_name: file.name });
      setImportId(import_id);
      for (let i = 0; i < file.rows.length; i += CHUNK) {
        setProgress(`שולח… ${n(Math.min(i + CHUNK, file.rows.length))} מתוך ${n(file.rows.length)}`);
        await importStep(token, { step: "chunk", import_id, rows: file.rows.slice(i, i + CHUNK) });
      }
      setProgress("");
      setSummary(await importStep<ImportSummary>(token, { step: "summary", import_id }));
    } catch (e) {
      setError(`${(e as Error).message}. הקטלוג לא השתנה; אפשר לנסות שוב.`);
      setProgress("");
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!importId) return;
    setBusy(true);
    setError("");
    try {
      setDone(await importStep<ImportSummary>(token, { step: "commit", import_id: importId }));
      setSummary(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const abandon = async () => {
    if (importId) await importStep(token, { step: "abandon", import_id: importId }).catch(() => {});
    setImportId(null);
    setSummary(null);
    setFile(null);
  };

  return (
    <>
      <InvHeader title="ייבוא קטלוג פריטים" />
      <div className="broadcast-page inv-page">
        <div className="notice-box">
          קובץ שנשמר מ-SSMS: UTF-8, פסיקים, ערכים במירכאות, בלי שורת כותרת, NULL במקום ריק. סדר העמודות: <span className="mono">{IMPORT_COLUMNS.join(", ")}</span>.
          פריט שחסר בקובץ מסומן לא פעיל ולא נמחק. שם ומצב שנערכו בדקורית לא נדרסים.
        </div>
        {error && <div className="error-box">{error}</div>}

        <div className="field">
          <label htmlFor="imp-file">קובץ</label>
          <input id="imp-file" type="file" accept=".csv,.txt,text/csv" disabled={busy} onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
        </div>

        {file && !summary && !done && (
          <div className="card">
            <p>
              <b>{file.name}</b>: {n(file.rows.length)} שורות לייבוא.
            </p>
            {file.emptyKeys > 0 && <p className="muted">{n(file.emptyKeys)} שורות בלי מפתח פריט דולגו.</p>}
            {file.errors.length > 0 && (
              <div className="error-box">
                {n(file.errors.length)} שורות עם מספר עמודות שגוי (צריך {IMPORT_COLUMNS.length}). לדוגמה שורה {file.errors[0].line}: {file.errors[0].columns} עמודות. בדוק את
                הקובץ לפני ייבוא.
              </div>
            )}
            {file.rows.length > 0 && (
              <p className="muted">
                לדוגמה: <span className="mono">{file.rows[0][0]}</span> · {file.rows[0][1]} · ברקוד {file.rows[0][3] ?? "—"}
              </p>
            )}
            <button type="button" className="btn inv-btn-auto" disabled={busy || !file.rows.length || file.errors.length > 0} onClick={() => void upload()}>
              העלה וחשב סיכום
            </button>
            {progress && <p className="muted">{progress}</p>}
          </div>
        )}

        {summary && (
          <div className="card">
            <h2 className="section-title">סיכום לפני אישור</h2>
            {!summary.complete && <div className="error-box">הייבוא לא הושלם ({n(summary.received_rows)} מתוך {n(summary.expected_rows)}). אי אפשר לאשר.</div>}
            <ul className="inv-summary">
              <li>
                {n(summary.distinct_items)} פריטים בקובץ{summary.duplicate_rows ? ` (${n(summary.duplicate_rows)} שורות כפולות אוחדו)` : ""}, מתוכם {n(summary.new_items)} חדשים
              </li>
              <li>
                פעילים: {n(summary.active)} ({n(summary.active_with_barcode)} עם ברקוד, {n(summary.active_without_barcode)} בלי ברקוד, שלא ייספרו)
              </li>
              <li>לבירור (קוד מיון 9999): {n(summary.review)}</li>
              <li>לא פעילים (שם ריק, "מבוטל" או "לא פעיל" בשם): {n(summary.inactive)}</li>
              <li>פריטים קיימים שחסרים בקובץ ויסומנו לא פעילים: {n(summary.missing_to_inactivate)}</li>
              <li>
                נשמרים בלי שינוי: {n(summary.kept_custom_name)} שמות שנערכו, {n(summary.kept_status_override)} מצבים שנקבעו ידנית
              </li>
            </ul>
            <div className="button-row">
              <button type="button" className="btn inv-btn-auto" disabled={busy || !summary.complete} onClick={() => void commit()}>
                אשר ועדכן את הקטלוג
              </button>
              <button type="button" className="btn-link" disabled={busy} onClick={() => void abandon()}>
                בטל
              </button>
            </div>
          </div>
        )}

        {done && (
          <div className="notice-box">
            הקטלוג עודכן: {n(done.distinct_items)} פריטים. {n(done.missing_to_inactivate)} פריטים שחסרו בקובץ סומנו לא פעילים. המסופים יורידו את הרשימה החדשה בפתיחה הבאה.
          </div>
        )}
      </div>
    </>
  );
}
