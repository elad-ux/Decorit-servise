import { useEffect, useRef, useState } from "react";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import {
  type BroadcastBatch,
  type BroadcastCategory,
  type BroadcastTemplate,
  cancelBatch,
  countTarget,
  createBatch,
  listBatches,
  listCategories,
  listDistinctCities,
  listSendTemplates,
  uploadBroadcastMedia,
} from "../../lib/broadcast";
import { META_MEDIA_LIMITS, UPLOAD_TRANSPORT_SAFE_IMAGE_BYTES, compressImageIfNeeded } from "../../lib/mediaLimits";

const CANCELLABLE_BATCH_STATUSES = new Set(["sending", "scheduled"]);

/**
 * Carousel sends use per-card media IDs uploaded to Meta when the campaign is
 * created (n8n "Broadcast Send" → POST /media). Meta: "Media IDs returned by
 * the API expire after 30 days", so a carousel campaign must go out before
 * that. One hour of margin covers the 5-minute queue cron and the send loop.
 */
const CAROUSEL_MAX_SCHEDULE_MS = 30 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000;

/** Date → value for <input type="datetime-local"> (local time, minutes precision). */
function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const MEDIA_HEADER_TYPES = ["image", "video", "document"] as const;

const MEDIA_TYPE_LABEL: Record<(typeof MEDIA_HEADER_TYPES)[number], string> = {
  image: "תמונה",
  video: "וידאו",
  document: "מסמך",
};

const BATCH_STATUS_LABEL: Record<string, string> = {
  scheduled: "מתוזמן",
  sending: "בשליחה",
  completed: "הושלם",
  cancelled: "בוטל",
  blocked: "לא יצא",
  created: "נוצר",
};

export default function BroadcastSend() {
  const { session } = useAuth();
  const sessionToken = session?.sessionToken ?? "";

  const [templates, setTemplates] = useState<BroadcastTemplate[]>([]);
  const [categories, setCategories] = useState<BroadcastCategory[]>([]);
  const [availableCities, setAvailableCities] = useState<string[]>([]);
  const [batches, setBatches] = useState<BroadcastBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [templateId, setTemplateId] = useState("");
  const [selectedCities, setSelectedCities] = useState<string[]>([]);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [scheduledFor, setScheduledFor] = useState("");
  const [campaignMediaUrl, setCampaignMediaUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [targetCount, setTargetCount] = useState<number | null>(null);
  const [counting, setCounting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const readyTemplates = templates.filter((t) => t.status === "approved" && !!t.meta_template_name);
  const selectedTemplate = readyTemplates.find((t) => t.id === templateId);
  const needsMedia = selectedTemplate ? (MEDIA_HEADER_TYPES as readonly string[]).includes(selectedTemplate.header_type) : false;
  const isCarousel = selectedTemplate?.header_type === "carousel";
  const carouselScheduleMax = isCarousel ? toLocalInputValue(new Date(Date.now() + CAROUSEL_MAX_SCHEDULE_MS)) : undefined;
  const scheduleTooFar =
    isCarousel && !!scheduledFor && new Date(scheduledFor).getTime() - Date.now() > CAROUSEL_MAX_SCHEDULE_MS;

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [t, c, cities, b] = await Promise.all([
        listSendTemplates(sessionToken),
        listCategories(sessionToken),
        listDistinctCities(sessionToken),
        listBatches(sessionToken),
      ]);
      setTemplates(t);
      setCategories(c);
      setAvailableCities(cities.slice().sort((a, b2) => a.localeCompare(b2, "he")));
      setBatches(b);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינה");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleCity(name: string) {
    setSelectedCities((prev) => (prev.includes(name) ? prev.filter((c) => c !== name) : [...prev, name]));
    setTargetCount(null);
  }

  function toggleCategory(name: string) {
    setSelectedCategories((prev) => (prev.includes(name) ? prev.filter((c) => c !== name) : [...prev, name]));
    setTargetCount(null);
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);

    const mediaType = selectedTemplate?.header_type;
    if (mediaType !== "image" && mediaType !== "video" && mediaType !== "document") return;
    const limit = META_MEDIA_LIMITS[mediaType];

    let toUpload: File = file;
    if (mediaType === "image") {
      // Uploads go through our own n8n webhook as base64 JSON first, which
      // inflates size ~33% on top of a typical 1MB proxy body cap — a raw
      // photo well under Meta's own 5MB limit can still be big enough to
      // get silently rejected before it ever reaches our workflow.
      const compressionTarget = Math.min(limit.bytes, UPLOAD_TRANSPORT_SAFE_IMAGE_BYTES);
      if (file.size > compressionTarget) {
        toUpload = await compressImageIfNeeded(file, compressionTarget);
      }
    }

    if (toUpload.size > limit.bytes) {
      setError(
        `הקובץ גדול מדי (${(toUpload.size / 1024 / 1024).toFixed(1)}MB) — Meta מגבילה ${MEDIA_TYPE_LABEL[mediaType]} עד ${limit.label}.`,
      );
      return;
    }

    setUploading(true);
    try {
      const { url } = await uploadBroadcastMedia(sessionToken, toUpload);
      setCampaignMediaUrl(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בהעלאת הקובץ");
    } finally {
      setUploading(false);
    }
  }

  async function handleCount() {
    setCounting(true);
    setError(null);
    try {
      const count = await countTarget(sessionToken, {
        filter_cities: selectedCities.length ? selectedCities : undefined,
        filter_categories: selectedCategories.length ? selectedCategories : undefined,
      });
      setTargetCount(count);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בספירת קהל היעד");
    } finally {
      setCounting(false);
    }
  }

  async function handleCreateBatch() {
    if (!templateId) {
      setError("בחרו תבנית קודם");
      return;
    }
    if (needsMedia && !campaignMediaUrl) {
      setError("התבנית הנבחרת דורשת מדיה בכותרת — יש להעלות קובץ קודם");
      return;
    }
    if (scheduleTooFar) {
      setError("קמפיין קרוסלה ניתן לתזמון עד 30 יום קדימה (תוקף קובצי המדיה אצל Meta הוא 30 יום).");
      return;
    }
    const template = readyTemplates.find((t) => t.id === templateId);
    const confirmMsg = scheduledFor
      ? `הקמפיין יתוזמן ל-${new Date(scheduledFor).toLocaleString("he-IL")} וישלח הודעות וואטסאפ אמיתיות ללקוחות. להמשיך?`
      : `פעולה זו תשלח הודעות וואטסאפ אמיתיות ללקוחות תוך עד 5 דקות (תבנית: "${template?.name ?? ""}"). להמשיך?`;
    if (!confirm(confirmMsg)) return;

    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await createBatch(sessionToken, {
        template_id: templateId,
        filter_cities: selectedCities.length ? selectedCities : undefined,
        filter_categories: selectedCategories.length ? selectedCategories : undefined,
        scheduled_for: scheduledFor || undefined,
        campaign_media_url: needsMedia ? campaignMediaUrl : undefined,
      });
      if (res.blocked) {
        // Server refused to queue it (e.g. carousel scheduled >30 days ahead); the campaign row is kept with the reason.
        setError(res.note);
      } else {
        setNotice(`${res.queued} הודעות נכנסו לתור. ${res.note}`);
      }
      setTargetCount(null);
      setCampaignMediaUrl("");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה ביצירת הקמפיין");
    } finally {
      setCreating(false);
    }
  }

  async function handleCancelBatch(b: BroadcastBatch) {
    if (!confirm("לבטל את הקמפיין? הודעות שכבר יצאו לא יושפעו — רק הודעות שעדיין בתור יבוטלו.")) return;
    setCancellingId(b.id);
    setError(null);
    setNotice(null);
    try {
      const res = await cancelBatch(sessionToken, b.id);
      setNotice(`${res.cancelled_sends} הודעות בוטלו. ${res.note}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בביטול הקמפיין");
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <div>
      {readyTemplates.length === 0 ? (
        <div className="callout-info">
          <strong>אין כרגע תבניות מוכנות לשליחה.</strong> שליחה בפועל מחוברת ופעילה מול WhatsApp, אבל היא דורשת תבנית
          שאושרה ב-Meta ושמה המדויק (meta_template_name) עודכן בעמוד "תבניות". ברגע שתבנית תסומן כ"מאושר" עם שם תבנית
          מוזן, היא תופיע כאן לבחירה.
        </div>
      ) : (
        <div className="callout-info">
          <strong>שימו לב:</strong> שליחה בפועל מחוברת ופעילה. לחיצה על "צור קמפיין" תיצור הודעות אמיתיות שיישלחו
          בוואטסאפ ללקוחות תוך עד 5 דקות (או במועד המתוזמן, אם נבחר).
        </div>
      )}

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="notice-box">{notice}</div>}

      <h2 className="section-title">קמפיין חדש</h2>
      <div className="form-row">
        <div className="field">
          <label>תבנית</label>
          <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            <option value="">בחרו תבנית</option>
            {readyTemplates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        {needsMedia && (
          <div className="field">
            <label>מדיה לכותרת ההודעה (נדרש לתבנית זו)</label>
            <div className="toolbar" style={{ marginBottom: "0.4rem" }}>
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: "auto" }}
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? "מעלה..." : "בחירת קובץ"}
              </button>
              <input ref={fileInputRef} type="file" style={{ display: "none" }} onChange={(e) => void handleFileChange(e)} />
              {campaignMediaUrl && <span className="muted mono">הועלה ✓</span>}
            </div>
            <input className="mono" value={campaignMediaUrl} onChange={(e) => setCampaignMediaUrl(e.target.value)} placeholder="או הדביקו כתובת URL" />
          </div>
        )}
        <div className="field">
          <label>תזמון (אופציונלי)</label>
          <input type="datetime-local" value={scheduledFor} max={carouselScheduleMax} onChange={(e) => setScheduledFor(e.target.value)} />
          {isCarousel && (
            <p className="muted" style={{ marginTop: "0.25rem", color: scheduleTooFar ? "var(--danger-500)" : undefined }}>
              תבנית קרוסלה: תזמון עד 30 יום קדימה בלבד — קובצי המדיה של הכרטיסים פגים אצל Meta אחרי 30 יום.
            </p>
          )}
        </div>
      </div>

      <div className="field">
        <label>ערים (ריק = הכל)</label>
        <div className="chip-row">
          {availableCities.map((city) => {
            const selected = selectedCities.includes(city);
            return (
              <button key={city} type="button" className={`chip${selected ? " chip-selected" : ""}`} onClick={() => toggleCity(city)}>
                {selected ? "✓ " : ""}
                {city}
              </button>
            );
          })}
          {availableCities.length === 0 && <span className="muted">אין עדיין ערים באנשי הקשר</span>}
        </div>
      </div>

      <div className="field">
        <label>קהל יעד — קטגוריות (ריק = הכל)</label>
        <div className="chip-row">
          {categories.map((cat) => {
            const selected = selectedCategories.includes(cat.name);
            return (
              <button
                key={cat.id}
                type="button"
                className={`chip${selected ? " chip-selected" : ""}`}
                onClick={() => toggleCategory(cat.name)}
              >
                {selected ? "✓ " : ""}
                {cat.name}
              </button>
            );
          })}
          {categories.length === 0 && <span className="muted">אין קטגוריות עדיין</span>}
        </div>
      </div>

      <div className="toolbar">
        <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={() => void handleCount()} disabled={counting}>
          {counting ? "סופר..." : "ספירת קהל יעד"}
        </button>
        {targetCount !== null && <span className="muted">קהל יעד: {targetCount} אנשי קשר</span>}
        <button
          type="button"
          className="btn btn-sm"
          style={{ width: "auto" }}
          onClick={() => void handleCreateBatch()}
          disabled={creating || !templateId}
        >
          {creating ? "יוצר..." : "צור קמפיין"}
        </button>
      </div>

      <h2 className="section-title">קמפיינים קודמים</h2>
      {loading ? (
        <p className="muted">טוען...</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>סטטוס</th>
                <th>יעד</th>
                <th>מתוזמן ל</th>
                <th>נוצר</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id}>
                  <td>
                    <span className={`pill pill-status-${b.status}`}>{BATCH_STATUS_LABEL[b.status] ?? b.status}</span>
                    {b.status_reason && (
                      <div className="muted batch-status-reason">{b.status_reason}</div>
                    )}
                  </td>
                  <td>{b.target_count ?? "—"}</td>
                  <td>{b.scheduled_for ? new Date(b.scheduled_for).toLocaleString("he-IL") : "מיידי"}</td>
                  <td>{new Date(b.created_at).toLocaleString("he-IL")}</td>
                  <td>
                    {CANCELLABLE_BATCH_STATUSES.has(b.status) && (
                      <button
                        type="button"
                        className="btn-link btn-link-danger"
                        disabled={cancellingId === b.id}
                        onClick={() => void handleCancelBatch(b)}
                      >
                        {cancellingId === b.id ? "מבטל..." : "ביטול קמפיין"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {batches.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted" style={{ textAlign: "center", padding: "2rem" }}>
                    אין קמפיינים עדיין
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
