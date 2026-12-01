import { useState, useEffect, useRef, type FormEvent } from "react";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import Modal from "../../components/Modal";
import {
  type AiContentSuggestion,
  type BroadcastTemplate,
  type TemplateButton,
  type TemplateCarouselCard,
  archiveTemplate,
  deleteTemplate,
  forceSyncTemplate,
  listTemplates,
  refreshTemplateStatus,
  submitTemplateToMeta,
  suggestTemplateContent,
  unarchiveTemplate,
  uploadBroadcastMedia,
  upsertTemplate,
} from "../../lib/broadcast";
import { META_MEDIA_LIMITS, UPLOAD_TRANSPORT_SAFE_IMAGE_BYTES, compressImageIfNeeded } from "../../lib/mediaLimits";

type HeaderType = "none" | "text" | "image" | "video" | "document" | "carousel";

type FormState = {
  id?: string;
  name: string;
  category: string;
  language: string;
  header_type: HeaderType;
  header_text: string;
  header_sample_media_url: string;
  body_text: string;
  footer_text: string;
  has_optout_line: boolean;
  buttons: TemplateButton[];
  carousel_cards: TemplateCarouselCard[];
  /** UI-only — not sent to the server, just powers the live preview. */
  variable_examples: Record<string, string>;
};

const EMPTY_FORM: FormState = {
  name: "",
  category: "marketing",
  language: "he",
  header_type: "none",
  header_text: "",
  header_sample_media_url: "",
  body_text: "",
  footer_text: "",
  has_optout_line: false,
  buttons: [],
  carousel_cards: [],
  variable_examples: {},
};

const EMPTY_CAROUSEL_CARD: TemplateCarouselCard = { header_type: "image", header_sample_media_url: "", body_text: "", buttons: [] };
const DEFAULT_CARD_BUTTON: TemplateButton = { type: "quick_reply", text: "מעוניין/ת", value: "" };
const CARD_BODY_MAX = 160;
/** Meta Cloud API supported media types (Supported Media Types): image = JPEG/PNG, video = MP4/3GPP (H.264 + AAC). */
const META_IMAGE_TYPES = ["image/jpeg", "image/png"];
const META_VIDEO_TYPES = ["video/mp4", "video/3gpp"];
const CARD_ACCEPT = { image: META_IMAGE_TYPES.join(","), video: META_VIDEO_TYPES.join(",") } as const;
const BUTTON_TEXT_MAX = 25;

const STATUS_LABEL: Record<BroadcastTemplate["status"], string> = {
  draft: "טיוטה",
  pending: "ממתין לאישור מ-Meta",
  approved: "מאושר",
  rejected: "נדחה",
  deleted_from_meta: "נמחקה מ-Meta",
};

const HEADER_TYPE_LABEL: Record<HeaderType, string> = {
  none: "ללא כותרת",
  text: "טקסט",
  image: "תמונה",
  video: "וידאו",
  document: "מסמך",
  carousel: "קרוסלה (כמה כרטיסים)",
};

const BUTTON_TYPE_LABEL: Record<TemplateButton["type"], string> = {
  quick_reply: "תשובה מהירה",
  url: "קישור",
  phone: "חיוג",
};

/**
 * Meta's actual template categories. AUTHENTICATION isn't offered here —
 * it requires a fixed OTP-style structure Meta auto-generates, not the
 * free-form body/buttons this editor builds.
 */
const TEMPLATE_CATEGORY_LABEL: Record<string, string> = {
  marketing: "MARKETING — שיווקי",
  utility: "UTILITY — עדכון שירות",
};

const OPT_OUT_TEXT = 'השב "הסר" להסרה מרשימת התפוצות';

function extractVariables(text: string): string[] {
  const matches = [...text.matchAll(/\{\{\s*([a-zA-Z_א-ת]+)\s*\}\}/g)].map((m) => m[1]);
  return [...new Set(matches)];
}

// Replaces {{var}} with the real example value the user typed, falling back
// to a generic placeholder only if they haven't filled it in yet — this is
// what actually lets you "understand what's in the template" instead of
// staring at a wall of {{שם_עסק}} tokens.
function substituteVars(text: string, examples: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-zA-Z_א-ת]+)\s*\}\}/g, (_match, name: string) => {
    const val = examples[name];
    return val && val.trim() ? val : `[${name}]`;
  });
}

const SUPPORTED_VARIABLES: { key: string; label: string }[] = [
  { key: "שם_עסק", label: "שם העסק" },
  { key: "שם_איש_קשר", label: "איש קשר" },
  { key: "עיר", label: "עיר" },
  { key: "קטגוריה", label: "קטגוריה" },
];

function insertVariable(
  el: HTMLTextAreaElement | null,
  value: string,
  onChange: (next: string) => void,
  varKey: string,
) {
  const token = `{{${varKey}}}`;
  if (!el) {
    onChange(value + token);
    return;
  }
  const start = el.selectionStart ?? value.length;
  const end = el.selectionEnd ?? value.length;
  const next = value.slice(0, start) + token + value.slice(end);
  onChange(next);
  requestAnimationFrame(() => {
    el.focus();
    const pos = start + token.length;
    el.setSelectionRange(pos, pos);
  });
}

const FORMAT_BUTTONS: { label: string; marker: string; title: string; style: React.CSSProperties }[] = [
  { label: "B", marker: "*", title: "מודגש", style: { fontWeight: 700 } },
  { label: "I", marker: "_", title: "נטוי", style: { fontStyle: "italic" } },
  { label: "S", marker: "~", title: "קו חוצה", style: { textDecoration: "line-through" } },
  { label: "</>", marker: "```", title: "טקסט קוד (מונוספייס)", style: { fontFamily: "monospace" } },
];

function wrapSelection(
  el: HTMLTextAreaElement | null,
  value: string,
  onChange: (next: string) => void,
  marker: string,
) {
  if (!el) return;
  const start = el.selectionStart ?? value.length;
  const end = el.selectionEnd ?? value.length;
  const selected = value.slice(start, end);
  const inner = selected || "טקסט";
  const next = value.slice(0, start) + marker + inner + marker + value.slice(end);
  onChange(next);
  requestAnimationFrame(() => {
    el.focus();
    const newStart = start + marker.length;
    el.setSelectionRange(newStart, newStart + inner.length);
  });
}

/** Renders WhatsApp's own formatting markers (*bold*, _italic_, ~strike~, ```mono```) as real styling — WhatsApp has no underline, so it isn't offered here. */
function renderWaFormattedText(text: string): React.ReactNode {
  const parts = text.split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|```[^`\n]+```)/g);
  return parts.map((part, i) => {
    if (part.startsWith("```") && part.endsWith("```") && part.length > 6) {
      return <code key={i}>{part.slice(3, -3)}</code>;
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return <strong key={i}>{part.slice(1, -1)}</strong>;
    }
    if (part.startsWith("_") && part.endsWith("_") && part.length > 2) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    if (part.startsWith("~") && part.endsWith("~") && part.length > 2) {
      return <s key={i}>{part.slice(1, -1)}</s>;
    }
    return part;
  });
}

function templateToPreviewForm(t: BroadcastTemplate): FormState {
  return {
    id: t.id,
    name: t.name,
    category: t.category ?? "marketing",
    language: t.language,
    header_type: t.header_type,
    header_text: t.header_text ?? "",
    header_sample_media_url: t.header_sample_media_url ?? "",
    body_text: t.body_text,
    footer_text: t.footer_text ?? "",
    has_optout_line: t.has_optout_line,
    buttons: t.buttons ?? [],
    carousel_cards: t.carousel_cards ?? [],
    variable_examples: {},
  };
}

/** True if any card's button caption/link differs from card 1's. */
function cardButtonsDiffer(cards: TemplateCarouselCard[]): boolean {
  const base = cards[0];
  if (!base) return false;
  return cards.some((c) => c.buttons.some((b, k) => b.text !== base.buttons[k]?.text || b.value !== base.buttons[k]?.value));
}

function carouselWarning(cards: TemplateCarouselCard[]): string | null {
  if (cards.length === 0) return null;
  if (cards.length < 2) return "קרוסלה דורשת לפחות 2 כרטיסים.";
  if (cards.length > 10) return "קרוסלה תומכת בעד 10 כרטיסים.";
  if (cards.some((c) => !c.header_sample_media_url)) return "לכל כרטיס חייבת להיות תמונה/וידאו.";
  const headerTypes = new Set(cards.map((c) => c.header_type));
  if (headerTypes.size > 1) return "כל הכרטיסים חייבים להיות מאותו סוג מדיה (כולם תמונה או כולם וידאו).";
  const noButtonCards = cards.map((c, i) => (c.buttons.length === 0 ? i + 1 : 0)).filter((n) => n > 0);
  if (noButtonCards.length > 0) {
    return `Meta מחייבת לפחות כפתור אחד בכל כרטיס בקרוסלה. חסר כפתור ב${noButtonCards.length === 1 ? "כרטיס" : "כרטיסים"} ${noButtonCards.join(", ")}.`;
  }
  const withText = cards.filter((c) => (c.body_text ?? "").trim()).length;
  if (withText > 0 && withText < cards.length) return "אם לכרטיס אחד יש טקסט — לכל הכרטיסים חייב להיות טקסט (דרישת Meta: מבנה זהה בכל הכרטיסים).";
  const longText = cards.map((c, i) => ((c.body_text ?? "").length > CARD_BODY_MAX ? i + 1 : 0)).filter((n) => n > 0);
  if (longText.length) return `טקסט כרטיס מוגבל ל-${CARD_BODY_MAX} תווים (כרטיס ${longText.join(", ")}).`;
  if (cards.some((c) => c.buttons.some((b) => !b.text.trim()))) return "לכל כפתור חייב להיות כיתוב.";
  if (cards.some((c) => c.buttons.some((b) => b.type !== "quick_reply" && !b.value.trim()))) return "חסר קישור/טלפון בכפתור באחד הכרטיסים.";
  const signatures = new Set(cards.map((c) => c.buttons.map((b) => b.type).join(",")));
  if (signatures.size > 1) return 'לכל הכרטיסים חייב להיות אותו מספר וסוג כפתורים, באותו סדר (לפי הגבלת Meta).';
  return null;
}

/**
 * "EYtemplate_" + current time (HHMMSS, no separators) + "_" + current date
 * (DDMMYYYY, no separators) — digits only after the prefix, so every new
 * template gets a unique, valid Meta template name without the user having
 * to think one up (WhatsApp template names must be simple slugs anyway).
 */
function generateTemplateName(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const MM = String(now.getMonth() + 1).padStart(2, "0");
  const yyyy = now.getFullYear();
  return `EYtemplate_${hh}${mm}${ss}_${dd}${MM}${yyyy}`;
}

/** Short single-line preview of a template's body, for the table row (no line breaks, capped length). */
function previewText(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max).trim() + "…" : flat;
}

function buttonLimitWarning(buttons: TemplateButton[]): string | null {
  const urlCount = buttons.filter((b) => b.type === "url").length;
  const phoneCount = buttons.filter((b) => b.type === "phone").length;
  if (urlCount > 2) return "מותרים עד 2 כפתורי קישור לפי מגבלות Meta.";
  if (phoneCount > 1) return "מותר כפתור חיוג אחד בלבד לפי מגבלות Meta.";
  if (buttons.length > 10) return 'מותרים עד 10 כפתורים בסה"כ.';
  return null;
}

function TemplatePreview({ form }: { form: FormState }) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [form.header_sample_media_url]);

  const footer = form.has_optout_line
    ? form.footer_text
      ? `${form.footer_text} • ${OPT_OUT_TEXT}`
      : OPT_OUT_TEXT
    : form.footer_text;

  const fileName = (url: string) => {
    try {
      const clean = url.split("?")[0];
      return decodeURIComponent(clean.substring(clean.lastIndexOf("/") + 1)) || "מסמך";
    } catch {
      return "מסמך";
    }
  };

  return (
    <div className="wa-preview">
      <div className="wa-bubble">
        {form.header_type === "text" && form.header_text && <div className="wa-header-text">{form.header_text}</div>}

        {form.header_type === "image" && (
          <div className="wa-header-media">
            {form.header_sample_media_url && !imgFailed ? (
              <img src={form.header_sample_media_url} alt="" onError={() => setImgFailed(true)} />
            ) : (
              <span>🖼 תמונה ({imgFailed ? "הקישור לתמונה לא תקין — יש להעלות קובץ מחדש" : "יש להעלות קובץ"})</span>
            )}
          </div>
        )}

        {form.header_type === "video" && (
          <div className="wa-header-media wa-header-media-video">
            {form.header_sample_media_url ? (
              // eslint-disable-next-line jsx-a11y/media-has-caption
              <video src={form.header_sample_media_url} controls preload="metadata" />
            ) : (
              <span>🎬 וידאו (יש להעלות קובץ)</span>
            )}
          </div>
        )}

        {form.header_type === "document" && (
          <div className="wa-header-doc">
            {form.header_sample_media_url ? (
              <a href={form.header_sample_media_url} target="_blank" rel="noreferrer" className="wa-doc-link">
                📄 <span className="wa-doc-name">{fileName(form.header_sample_media_url)}</span>
              </a>
            ) : (
              <span>📄 מסמך (יש להעלות קובץ)</span>
            )}
          </div>
        )}

        <div className="wa-body">
          {form.body_text ? renderWaFormattedText(substituteVars(form.body_text, form.variable_examples)) : "(גוף ההודעה יופיע כאן)"}
        </div>
        {footer && <div className="wa-footer">{footer}</div>}
      </div>
      {form.buttons.length > 0 && (
        <div className="wa-buttons">
          {form.buttons.map((b, i) => (
            <div key={i} className="wa-button">
              {b.type === "url" && "🔗 "}
              {b.type === "phone" && "📞 "}
              {b.text || "(כיתוב כפתור)"}
            </div>
          ))}
        </div>
      )}
      {form.header_type === "carousel" && form.carousel_cards.length > 0 && (
        <div className="wa-carousel">
          {form.carousel_cards.map((card, i) => (
            <div key={i} className="wa-carousel-card">
              <div className="wa-carousel-card-media">
                {card.header_sample_media_url ? (
                  card.header_type === "video" ? (
                    // eslint-disable-next-line jsx-a11y/media-has-caption
                    <video src={card.header_sample_media_url} preload="metadata" />
                  ) : (
                    <img src={card.header_sample_media_url} alt="" />
                  )
                ) : (
                  <span>{card.header_type === "video" ? "🎬" : "🖼"}</span>
                )}
              </div>
              {card.body_text && (
                <div className="wa-carousel-card-body">{renderWaFormattedText(substituteVars(card.body_text, form.variable_examples))}</div>
              )}
              {card.buttons.length > 0 && (
                <div className="wa-carousel-card-buttons">
                  {card.buttons.map((b, bi) => (
                    <div key={bi} className="wa-carousel-card-button">
                      {b.type === "url" && "🔗 "}
                      {b.type === "phone" && "📞 "}
                      {b.text || "(כיתוב כפתור)"}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function BroadcastTemplates() {
  const { session } = useAuth();
  const sessionToken = session?.sessionToken ?? "";
  const [templates, setTemplates] = useState<BroadcastTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadingCards, setUploadingCards] = useState<Set<number>>(new Set());
  /**
   * Carousel button uniformity lock. Locked (default) = every card has exactly
   * card 1's button captions/links — the shape Meta's docs show and that's
   * known to pass review. Unlocked = each card may have its own caption/link
   * (types and order stay identical, which Meta does require).
   */
  const [cardButtonsUnlocked, setCardButtonsUnlocked] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [aiSuggesting, setAiSuggesting] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState<AiContentSuggestion | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null);
  const cardTextareaRefs = useRef<Record<number, HTMLTextAreaElement | null>>({});

  const selected = templates.find((t) => t.id === selectedId) ?? null;

  const editorOpen = editing !== null;
  useEffect(() => {
    if (!editing || editing.header_type !== "carousel") return;
    setCardButtonsUnlocked(cardButtonsDiffer(editing.carousel_cards));
    // Only when an editor session opens or switches to carousel — not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorOpen, editing?.id, editing?.header_type]);

  function openEdit(t: BroadcastTemplate) {
    setEditing({
      id: t.id,
      name: t.name,
      category: t.category && t.category in TEMPLATE_CATEGORY_LABEL ? t.category : "marketing",
      language: t.language,
      header_type: t.header_type,
      header_text: t.header_text ?? "",
      header_sample_media_url: t.header_sample_media_url ?? "",
      body_text: t.body_text,
      footer_text: t.footer_text ?? "",
      has_optout_line: t.has_optout_line,
      buttons: t.buttons ?? [],
      carousel_cards: t.carousel_cards ?? [],
      variable_examples: {},
    });
  }

  async function load() {
    setLoading(true);
    setError(null);
    setSelectedId(null);
    try {
      setTemplates(await listTemplates(sessionToken, showArchived));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בטעינת התבניות");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showArchived]);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    // A blob: URL is the local, in-tab-only preview set the instant a file
    // is picked (before the real upload finishes) — it's meaningless outside
    // this browser tab and must never be persisted. Belt-and-suspenders on
    // top of disabling the Save button while uploading, in case of a
    // race (e.g. Enter-key submit firing between the two state updates).
    if (editing.header_sample_media_url.startsWith("blob:") || editing.carousel_cards.some((c) => c.header_sample_media_url.startsWith("blob:"))) {
      setError("הקובץ עדיין מועלה לשרת — יש להמתין לסיום ההעלאה לפני השמירה.");
      return;
    }
    if (editing.header_type === "carousel") {
      const warning = carouselWarning(editing.carousel_cards);
      if (warning) {
        setError(warning);
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      await upsertTemplate(sessionToken, {
        id: editing.id,
        name: editing.name,
        category: editing.header_type === "carousel" ? "marketing" : editing.category || undefined,
        language: editing.language,
        header_type: editing.header_type,
        header_text: editing.header_type === "text" ? editing.header_text || undefined : undefined,
        header_sample_media_url:
          editing.header_type === "image" || editing.header_type === "video" || editing.header_type === "document"
            ? editing.header_sample_media_url || undefined
            : undefined,
        body_text: editing.body_text,
        footer_text: editing.header_type === "carousel" ? undefined : editing.footer_text || undefined,
        has_optout_line: editing.header_type === "carousel" ? false : editing.has_optout_line,
        buttons: editing.header_type === "carousel" ? [] : editing.buttons,
        carousel_cards: editing.header_type === "carousel" ? editing.carousel_cards : undefined,
      });
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בשמירה");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(t: BroadcastTemplate) {
    if (!confirm(`למחוק את התבנית "${t.name}"?`)) return;
    try {
      await deleteTemplate(sessionToken, t.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה במחיקה");
    }
  }

  async function handleArchive(t: BroadcastTemplate) {
    setBusyId(t.id);
    setError(null);
    try {
      await archiveTemplate(sessionToken, t.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בהעברה לארכיון");
    } finally {
      setBusyId(null);
    }
  }

  async function handleUnarchive(t: BroadcastTemplate) {
    setBusyId(t.id);
    setError(null);
    try {
      await unarchiveTemplate(sessionToken, t.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בהוצאה מהארכיון");
    } finally {
      setBusyId(null);
    }
  }

  async function handleSubmitToMeta(t: BroadcastTemplate) {
    if (t.header_type === "carousel") {
      const warning = carouselWarning(t.carousel_cards ?? []);
      if (warning) {
        setError(`לא ניתן לשלוח ל-Meta: ${warning} ערכו את התבנית ושלחו שוב.`);
        return;
      }
    }
    if (!confirm(`לשלוח את התבנית "${t.name}" לאישור Meta? לאחר השליחה לא ניתן לערוך אותה עד לקבלת תשובה.`)) return;
    setBusyId(t.id);
    setError(null);
    try {
      await submitTemplateToMeta(sessionToken, t.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בשליחה ל-Meta");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRefreshStatus(t: BroadcastTemplate) {
    setBusyId(t.id);
    setError(null);
    try {
      await refreshTemplateStatus(sessionToken, t.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בבדיקת סטטוס מול Meta");
    } finally {
      setBusyId(null);
    }
  }

  async function handleForceSync(t: BroadcastTemplate) {
    setBusyId(t.id);
    setError(null);
    try {
      await forceSyncTemplate(sessionToken, t.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בסנכרון מול Meta");
    } finally {
      setBusyId(null);
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !editing) return;
    setError(null);

    const mediaType = editing.header_type;
    if (mediaType !== "image" && mediaType !== "video" && mediaType !== "document") return;
    const limit = META_MEDIA_LIMITS[mediaType];

    let toUpload: File = file;
    if (mediaType === "image") {
      // Compress against whichever is smaller: Meta's own limit, or our
      // upload transport's own safe budget — a file well under Meta's 5MB
      // can still be large enough, once base64-inflated for the trip to
      // our webhook, to get silently rejected before Meta ever sees it.
      const compressionTarget = Math.min(limit.bytes, UPLOAD_TRANSPORT_SAFE_IMAGE_BYTES);
      if (file.size > compressionTarget) {
        toUpload = await compressImageIfNeeded(file, compressionTarget);
      }
    }

    if (toUpload.size > limit.bytes) {
      setError(
        `הקובץ גדול מדי (${(toUpload.size / 1024 / 1024).toFixed(1)}MB) — Meta מגבילה ${HEADER_TYPE_LABEL[mediaType]} עד ${limit.label}.`,
      );
      return;
    }

    // Show the picked file immediately, before the upload even starts —
    // don't make the person wait to confirm they chose the right file.
    const localPreviewUrl = URL.createObjectURL(toUpload);
    setEditing((prev) => (prev ? { ...prev, header_sample_media_url: localPreviewUrl } : prev));

    setUploading(true);
    try {
      const { url } = await uploadBroadcastMedia(sessionToken, toUpload);
      setEditing((prev) => (prev ? { ...prev, header_sample_media_url: url } : prev));
      URL.revokeObjectURL(localPreviewUrl);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "שגיאה בהעלאת הקובץ — התצוגה המקדימה עדיין מציגה את הקובץ שנבחר, אפשר לנסות שוב.",
      );
    } finally {
      setUploading(false);
    }
  }

  async function handleAiSuggest() {
    if (!editing || !editing.body_text.trim()) return;
    setAiSuggesting(true);
    setError(null);
    try {
      const { suggestion } = await suggestTemplateContent(sessionToken, editing.body_text);
      setAiSuggestion(suggestion);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "שגיאה בקבלת הצעת AI");
    } finally {
      setAiSuggesting(false);
    }
  }

  function applyAiSuggestion() {
    if (!editing || !aiSuggestion) return;
    setEditing({
      ...editing,
      body_text: aiSuggestion.suggested_text ?? editing.body_text,
      category: editing.header_type === "carousel" ? "marketing" : aiSuggestion.category,
    });
    setAiSuggestion(null);
  }

  function addButton() {
    if (!editing) return;
    setEditing({ ...editing, buttons: [...editing.buttons, { type: "quick_reply", text: "", value: "" }] });
  }

  function updateButton(i: number, patch: Partial<TemplateButton>) {
    if (!editing) return;
    const buttons = editing.buttons.map((b, idx) => (idx === i ? { ...b, ...patch } : b));
    setEditing({ ...editing, buttons });
  }

  function removeButton(i: number) {
    if (!editing) return;
    setEditing({ ...editing, buttons: editing.buttons.filter((_, idx) => idx !== i) });
  }

  // ---- Carousel: unified builder -----------------------------------------
  // Meta requires every card to share the same structure (media type,
  // button count/types/order). Instead of making the user repeat that on
  // every card and only warning afterwards, card 1 is the "structure
  // source": shared settings edit all cards at once, new cards are cloned
  // from it, and per-card fields are limited to what may actually differ
  // (media, text, button caption / link). All updates are functional so
  // bulk uploads running in parallel never overwrite each other.

  function setCards(fn: (cards: TemplateCarouselCard[]) => TemplateCarouselCard[]) {
    setEditing((prev) => (prev ? { ...prev, carousel_cards: fn(prev.carousel_cards) } : prev));
  }

  function updateCard(i: number, patch: Partial<TemplateCarouselCard>) {
    setCards((cards) => cards.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  }

  /** A blank card that already matches card 1's structure (media type + buttons). */
  function cloneStructure(cards: TemplateCarouselCard[]): TemplateCarouselCard {
    const base = cards[0];
    if (!base) return { ...EMPTY_CAROUSEL_CARD, buttons: [{ ...DEFAULT_CARD_BUTTON }] };
    return { header_type: base.header_type, header_sample_media_url: "", body_text: "", buttons: base.buttons.map((b) => ({ ...b })) };
  }

  function addCard() {
    setCards((cards) => (cards.length >= 10 ? cards : [...cards, cloneStructure(cards)]));
  }

  function duplicateCard(i: number) {
    setCards((cards) => {
      if (cards.length >= 10 || !cards[i]) return cards;
      const copy = { ...cards[i], buttons: cards[i].buttons.map((b) => ({ ...b })) };
      return [...cards.slice(0, i + 1), copy, ...cards.slice(i + 1)];
    });
  }

  function moveCard(i: number, dir: -1 | 1) {
    setCards((cards) => {
      const j = i + dir;
      if (j < 0 || j >= cards.length) return cards;
      const next = [...cards];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  function removeCard(i: number) {
    setCards((cards) => cards.filter((_, idx) => idx !== i));
  }

  function setSharedMediaType(type: TemplateCarouselCard["header_type"]) {
    // Switching media type invalidates media already uploaded for the other type.
    setCards((cards) =>
      cards.map((c) => (c.header_type === type ? c : { ...c, header_type: type, header_sample_media_url: "" })),
    );
  }

  /**
   * Edits shared button slot `slot` on every card. Caption/value only
   * propagate to cards that still hold the old shared value — a card whose
   * caption or link was customised keeps it. Type changes always apply to
   * all cards (Meta requires identical types).
   */
  function updateSharedButton(slot: number, patch: Partial<TemplateButton>) {
    setCards((cards) => {
      const old = cards[0]?.buttons[slot];
      if (!old) return cards;
      return cards.map((c) => {
        const b = c.buttons[slot];
        if (!b) return c;
        const nb: TemplateButton = { ...b };
        if (patch.type !== undefined) {
          nb.type = patch.type;
          if (patch.type === "quick_reply") nb.value = "";
          else if (patch.type !== b.type) nb.value = "";
        }
        const force = !cardButtonsUnlocked || c === cards[0];
        if (patch.text !== undefined && (force || b.text === old.text)) nb.text = patch.text;
        if (patch.value !== undefined && (force || b.value === old.value)) nb.value = patch.value;
        return { ...c, buttons: c.buttons.map((x, k) => (k === slot ? nb : x)) };
      });
    });
  }

  function addSharedButton() {
    setCards((cards) =>
      cards[0] && cards[0].buttons.length < 2
        ? cards.map((c) => ({ ...c, buttons: [...c.buttons, { ...DEFAULT_CARD_BUTTON }] }))
        : cards,
    );
  }

  function removeSharedButton(slot: number) {
    setCards((cards) => cards.map((c) => ({ ...c, buttons: c.buttons.filter((_, k) => k !== slot) })));
  }

  function updateCardButton(cardIndex: number, slot: number, patch: Partial<TemplateButton>) {
    setCards((cards) =>
      cards.map((c, idx) =>
        idx === cardIndex ? { ...c, buttons: c.buttons.map((b, k) => (k === slot ? { ...b, ...patch } : b)) } : c,
      ),
    );
  }

  function setButtonsLock(unlocked: boolean) {
    if (!editing) return;
    if (!unlocked && cardButtonsDiffer(editing.carousel_cards)) {
      if (!confirm("נעילת אחידות תחליף את הכיתוב והקישור בכל הכרטיסים לאלה של כרטיס 1. להמשיך?")) return;
      setCards((cards) => {
        const base = cards[0];
        if (!base) return cards;
        return cards.map((c) => ({ ...c, buttons: c.buttons.map((b, k) => ({ ...b, text: base.buttons[k]?.text ?? b.text, value: base.buttons[k]?.value ?? b.value })) }));
      });
    }
    setCardButtonsUnlocked(unlocked);
  }

  /** Copies card 1's text to every card that's still empty. */
  function fillEmptyCardTexts() {
    setCards((cards) => {
      const src = cards[0]?.body_text ?? "";
      if (!src.trim()) return cards;
      return cards.map((c) => ((c.body_text ?? "").trim() ? c : { ...c, body_text: src }));
    });
  }

  async function uploadCardFile(cardIndex: number, file: File, mediaType: TemplateCarouselCard["header_type"]) {
    const limit = META_MEDIA_LIMITS[mediaType];
    let toUpload: File = file;
    if (mediaType === "video" && !META_VIDEO_TYPES.includes(file.type)) {
      setError(`${file.name}: Meta מקבלת וידאו רק בפורמט MP4 או 3GPP.`);
      return;
    }
    if (mediaType === "image") {
      const compressionTarget = Math.min(limit.bytes, UPLOAD_TRANSPORT_SAFE_IMAGE_BYTES);
      if (!META_IMAGE_TYPES.includes(file.type)) {
        // WebP/HEIC/etc. aren't accepted by Meta — re-encode to JPEG (forcing a pass with a 1-byte-smaller budget triggers the encoder).
        try {
          toUpload = await compressImageIfNeeded(file, Math.min(compressionTarget, file.size - 1));
        } catch {
          setError(`${file.name}: לא ניתן להמיר את התמונה ל-JPEG — Meta מקבלת רק JPEG או PNG.`);
          return;
        }
        if (!META_IMAGE_TYPES.includes(toUpload.type)) {
          setError(`${file.name}: לא ניתן להמיר את התמונה ל-JPEG — Meta מקבלת רק JPEG או PNG.`);
          return;
        }
      } else if (file.size > compressionTarget) {
        toUpload = await compressImageIfNeeded(file, compressionTarget);
      }
    }
    if (toUpload.size > limit.bytes) {
      setError(`${file.name}: הקובץ גדול מדי (${(toUpload.size / 1024 / 1024).toFixed(1)}MB) — Meta מגבילה ${mediaType === "image" ? "תמונה" : "וידאו"} עד ${limit.label}.`);
      return;
    }

    const localPreviewUrl = URL.createObjectURL(toUpload);
    updateCard(cardIndex, { header_sample_media_url: localPreviewUrl });
    setUploadingCards((s) => new Set(s).add(cardIndex));
    try {
      const { url } = await uploadBroadcastMedia(sessionToken, toUpload);
      setCards((cards) =>
        cards.map((c) => (c.header_sample_media_url === localPreviewUrl ? { ...c, header_sample_media_url: url } : c)),
      );
      URL.revokeObjectURL(localPreviewUrl);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? `${file.name}: ${err.message}`
          : `שגיאה בהעלאת ${file.name} — התצוגה המקדימה עדיין מציגה את הקובץ, אפשר לבחור אותו שוב בכרטיס.`,
      );
    } finally {
      setUploadingCards((s) => {
        const n = new Set(s);
        n.delete(cardIndex);
        return n;
      });
    }
  }

  async function handleCardFileChange(cardIndex: number, e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !editing) return;
    setError(null);
    await uploadCardFile(cardIndex, file, editing.carousel_cards[cardIndex]?.header_type ?? "image");
  }

  /**
   * Bulk upload: every selected file becomes a card (filling empty cards
   * first, then adding new ones cloned from card 1), up to Meta's 10.
   */
  async function handleBulkCardFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length || !editing) return;
    setError(null);

    const cards = editing.carousel_cards;
    const mediaType: TemplateCarouselCard["header_type"] =
      cards[0]?.header_type ?? (files[0].type.startsWith("video/") ? "video" : "image");
    const wrongType = files.filter((f) => !f.type.startsWith(mediaType + "/"));
    const usable = files.filter((f) => f.type.startsWith(mediaType + "/"));

    const emptySlots = cards.map((c, i) => (c.header_sample_media_url ? -1 : i)).filter((i) => i >= 0);
    const capacity = emptySlots.length + (10 - cards.length);
    const accepted = usable.slice(0, capacity);
    const newCount = Math.max(0, accepted.length - emptySlots.length);

    const messages: string[] = [];
    if (wrongType.length) messages.push(`${wrongType.length} קבצים דולגו — כל הכרטיסים חייבים להיות ${mediaType === "image" ? "תמונה" : "וידאו"}.`);
    if (usable.length > capacity) messages.push(`נבחרו ${usable.length} קבצים, אך קרוסלה מוגבלת ל-10 כרטיסים — נוספו ${capacity} הראשונים.`);
    if (messages.length) setError(messages.join(" "));

    const targets: number[] = [...emptySlots.slice(0, accepted.length)];
    for (let k = 0; k < newCount; k++) targets.push(cards.length + k);

    setEditing((prev) => {
      if (!prev) return prev;
      let next = prev.carousel_cards.map((c) => (c.header_type === mediaType ? c : { ...c, header_type: mediaType }));
      for (let k = 0; k < newCount; k++) {
        const clone = cloneStructure(next);
        next = [...next, { ...clone, header_type: mediaType }];
      }
      return { ...prev, carousel_cards: next };
    });

    // Upload sequentially — the n8n upload webhook is a single small instance.
    for (let k = 0; k < accepted.length; k++) {
      await uploadCardFile(targets[k], accepted[k], mediaType);
    }
  }

  return (
    <div>
      {error && <div className="error-box">{error}</div>}

      <div className="toolbar">
        <button
          type="button"
          className="btn btn-sm"
          style={{ width: "auto" }}
          onClick={() => setEditing({ ...EMPTY_FORM, name: generateTemplateName() })}
        >
          + תבנית חדשה
        </button>
      </div>

      <nav className="tabs">
        <button type="button" className={`tab${showArchived ? "" : " active"}`} onClick={() => setShowArchived(false)}>
          פעילות
        </button>
        <button type="button" className={`tab${showArchived ? " active" : ""}`} onClick={() => setShowArchived(true)}>
          ארכיון
        </button>
      </nav>

      {loading ? (
        <p className="muted">טוען...</p>
      ) : (
        <div className="templates-layout">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>תוכן ההודעה</th>
                  <th>סטטוס</th>
                  <th>Meta</th>
                  <th>עודכן</th>
                </tr>
              </thead>
              <tbody>
                {templates.map((t) => (
                  <tr
                    key={t.id}
                    className={`template-row${t.id === selectedId ? " template-row-selected" : ""}`}
                    onClick={() => setSelectedId(t.id)}
                  >
                    <td>{previewText(t.body_text)}</td>
                    <td>
                      <span className={`pill pill-status-${t.status}`}>{STATUS_LABEL[t.status]}</span>
                    </td>
                    <td className="mono">{t.meta_template_name || "—"}</td>
                    <td>{new Date(t.updated_at).toLocaleString("he-IL")}</td>
                  </tr>
                ))}
                {templates.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted" style={{ textAlign: "center", padding: "2rem" }}>
                      {showArchived ? "אין תבניות בארכיון" : "אין תבניות עדיין"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {selected && (
            <div className="template-side-panel">
              <div className="template-side-panel-head">
                <h3>{selected.name}</h3>
                <div className="template-side-panel-badges">
                  <span className={`pill pill-status-${selected.status}`}>{STATUS_LABEL[selected.status]}</span>
                  <button type="button" className="modal-close" onClick={() => setSelectedId(null)} aria-label="סגור">
                    ×
                  </button>
                </div>
              </div>
              {selected.meta_template_name && <p className="muted mono">Meta: {selected.meta_template_name}</p>}
              {selected.status === "rejected" && selected.rejection_reason && (
                <p className="muted" style={{ color: "var(--danger-500)" }}>
                  סיבת דחייה: {selected.rejection_reason}
                </p>
              )}
              {selected.status === "deleted_from_meta" && (
                <p className="muted">
                  התבנית נמחקה ב-Meta. היא נשמרת כאן רק כי יש לה היסטוריית שליחות אמיתית — לא ניתן לערוך, לשלוח מחדש
                  או לסנכרן אותה.
                </p>
              )}

              <TemplatePreview form={templateToPreviewForm(selected)} />

              <div className="template-actions">
                {(selected.status === "draft" || selected.status === "rejected") && (
                  <>
                    <button
                      type="button"
                      className="btn-link"
                      disabled={busyId === selected.id}
                      onClick={() => void handleSubmitToMeta(selected)}
                    >
                      {busyId === selected.id ? "שולח..." : "שליחה לאישור Meta"}
                    </button>
                    {" · "}
                  </>
                )}
                {selected.status === "pending" && (
                  <>
                    <button
                      type="button"
                      className="btn-link"
                      disabled={busyId === selected.id}
                      onClick={() => void handleRefreshStatus(selected)}
                    >
                      {busyId === selected.id ? "בודק..." : "בדיקת סטטוס"}
                    </button>
                    {" · "}
                  </>
                )}
                {selected.status !== "draft" && selected.status !== "deleted_from_meta" && (
                  <>
                    <button
                      type="button"
                      className="btn-link"
                      disabled={busyId === selected.id}
                      onClick={() => void handleForceSync(selected)}
                    >
                      {busyId === selected.id ? "בודק..." : "סנכרון כפוי מול Meta"}
                    </button>
                    {" · "}
                  </>
                )}
                {selected.status !== "pending" && selected.status !== "deleted_from_meta" && (
                  <>
                    <button type="button" className="btn-link" onClick={() => openEdit(selected)}>
                      עריכה
                    </button>
                    {" · "}
                  </>
                )}
                {selected.archived ? (
                  <button
                    type="button"
                    className="btn-link"
                    disabled={busyId === selected.id}
                    onClick={() => void handleUnarchive(selected)}
                  >
                    {busyId === selected.id ? "מוציא..." : "הוצאה מארכיון"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-link"
                    disabled={busyId === selected.id}
                    onClick={() => void handleArchive(selected)}
                  >
                    {busyId === selected.id ? "מעביר..." : "העברה לארכיון"}
                  </button>
                )}
                {" · "}
                <button type="button" className="btn-link btn-link-danger" onClick={() => void handleDelete(selected)}>
                  מחיקה
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {editing && (
        <Modal title={editing.id ? "עריכת תבנית" : "תבנית חדשה"} onClose={() => setEditing(null)} wide>
          <div className="template-editor">
            <form onSubmit={handleSave}>
              <div className="field">
                <label>שם התבנית</label>
                <input
                  required
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value.replace(/[^\x20-\x7E]/g, "") })}
                />
                <p className="muted" style={{ marginTop: "0.25rem" }}>
                  מותרים רק אותיות באנגלית, מספרים ותווים מיוחדים (לא עברית).
                </p>
              </div>
              <div className="field">
                <label>קטגוריית התבנית (לפי Meta)</label>
                <select
                  value={editing.header_type === "carousel" ? "marketing" : editing.category}
                  disabled={editing.header_type === "carousel"}
                  onChange={(e) => setEditing({ ...editing, category: e.target.value })}
                >
                  {Object.entries(TEMPLATE_CATEGORY_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label>כותרת (Header)</label>
                <select
                  value={editing.header_type}
                  onChange={(e) => {
                    const ht = e.target.value as HeaderType;
                    // Meta: carousel templates exist only in the MARKETING category.
                    setEditing({ ...editing, header_type: ht, category: ht === "carousel" ? "marketing" : editing.category });
                  }}
                >
                  {(Object.keys(HEADER_TYPE_LABEL) as HeaderType[]).map((ht) => (
                    <option key={ht} value={ht}>
                      {HEADER_TYPE_LABEL[ht]}
                    </option>
                  ))}
                </select>
              </div>
              {editing.header_type === "text" && (
                <div className="field">
                  <label>טקסט הכותרת</label>
                  <input value={editing.header_text} onChange={(e) => setEditing({ ...editing, header_text: e.target.value })} />
                </div>
              )}
              {(editing.header_type === "image" || editing.header_type === "video" || editing.header_type === "document") && (
                <div className="field">
                  <label>קובץ לדוגמה (יועלה ל-Meta לצורך אישור התבנית)</label>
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
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={editing.header_type === "image" ? "image/*" : editing.header_type === "video" ? "video/*" : undefined}
                      style={{ display: "none" }}
                      onChange={(e) => void handleFileChange(e)}
                    />
                    {editing.header_sample_media_url && <span className="muted mono">הועלה ✓</span>}
                  </div>
                  <input
                    className="mono"
                    value={editing.header_sample_media_url}
                    onChange={(e) => setEditing({ ...editing, header_sample_media_url: e.target.value })}
                    placeholder="או הדביקו כתובת URL ישירות"
                  />
                </div>
              )}

              {editing.header_type === "carousel" && (() => {
                const cards = editing.carousel_cards;
                const base = cards[0];
                const mediaType = base?.header_type ?? "image";
                const warning = carouselWarning(cards);
                return (
                  <div className="field">
                    <label>כרטיסי הקרוסלה (2–10)</label>

                    {/* Step 1 — bulk media: the fastest way to get all cards in one go */}
                    <div className="carousel-bulk">
                      <div className="carousel-bulk-text">
                        <strong>{cards.length === 0 ? "התחילו מבחירת תמונות" : "הוספת כרטיסים מקבצים"}</strong>
                        <span className="muted">
                          בחרו כמה {mediaType === "video" ? "סרטונים" : "תמונות"} בבת אחת — כל קובץ הופך לכרטיס עם אותו מבנה כפתורים. עד 10.
                        </span>
                      </div>
                      <div className="button-row">
                        <label className="btn btn-sm" style={{ width: "auto", cursor: "pointer" }}>
                          בחירת קבצים
                          <input
                            type="file"
                            multiple
                            accept={cards.length === 0 ? "image/*," + CARD_ACCEPT.video : mediaType === "image" ? "image/*" : CARD_ACCEPT.video}
                            onChange={(e) => void handleBulkCardFiles(e)}
                            style={{ display: "none" }}
                            disabled={cards.length >= 10 && cards.every((c) => c.header_sample_media_url)}
                          />
                        </label>
                        {cards.length === 0 && (
                          <button
                            type="button"
                            className="btn-link"
                            onClick={() => {
                              addCard();
                              addCard();
                            }}
                          >
                            או צרו 2 כרטיסים ריקים
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Step 2 — structure shared by every card (Meta requires it identical) */}
                    {base && (
                      <div className="carousel-shared">
                        <div className="carousel-shared-title">מבנה משותף — חל על כל הכרטיסים</div>
                        <div className="button-row" style={{ marginBottom: "0.5rem" }}>
                          <span className="muted">סוג מדיה:</span>
                          {(["image", "video"] as const).map((t) => (
                            <button
                              key={t}
                              type="button"
                              className={`chip ${mediaType === t ? "chip-selected" : ""}`}
                              onClick={() => setSharedMediaType(t)}
                            >
                              {t === "image" ? "תמונה" : "וידאו"}
                            </button>
                          ))}
                        </div>

                        <label className="carousel-lock">
                          <input
                            type="checkbox"
                            checked={!cardButtonsUnlocked}
                            onChange={(e) => setButtonsLock(!e.target.checked)}
                          />
                          <span>
                            <strong>כפתורים זהים בכל הכרטיסים</strong>
                            <span className="muted">
                              {cardButtonsUnlocked
                                ? " — כבוי: לכל כרטיס כיתוב/קישור משלו. סוג וסדר הכפתורים נשארים זהים (חובה של Meta). Meta לא מתעדת במפורש אם כיתוב/קישור שונה מאושר — מומלץ להגיש תבנית בדיקה."
                                : " — מומלץ. המבנה שמופיע בדוגמאות של Meta."}
                            </span>
                          </span>
                        </label>
                        <div className="muted" style={{ marginBottom: "0.3rem" }}>
                          כפתורים (1–2){cardButtonsUnlocked ? ". שינוי כאן יתעדכן בכרטיסים שלא שיניתם בהם ידנית." : " — חלים על כל הכרטיסים."}
                        </div>
                        {base.buttons.map((b, slot) => (
                          <div key={slot} className="button-row">
                            <select value={b.type} onChange={(e) => updateSharedButton(slot, { type: e.target.value as TemplateButton["type"] })}>
                              {(Object.keys(BUTTON_TYPE_LABEL) as TemplateButton["type"][]).map((bt) => (
                                <option key={bt} value={bt}>
                                  {BUTTON_TYPE_LABEL[bt]}
                                </option>
                              ))}
                            </select>
                            <input
                              placeholder="כיתוב הכפתור"
                              maxLength={BUTTON_TEXT_MAX}
                              value={b.text}
                              onChange={(e) => updateSharedButton(slot, { text: e.target.value })}
                            />
                            {b.type !== "quick_reply" && (
                              <input
                                placeholder={b.type === "url" ? "https://..." : "מספר טלפון"}
                                value={b.value}
                                onChange={(e) => updateSharedButton(slot, { value: e.target.value })}
                              />
                            )}
                            {base.buttons.length > 1 && (
                              <button type="button" className="btn-link btn-link-danger" onClick={() => removeSharedButton(slot)}>
                                ✕
                              </button>
                            )}
                          </div>
                        ))}
                        {base.buttons.length === 0 && (
                          <p className="muted" style={{ color: "var(--danger-500)" }}>Meta מחייבת לפחות כפתור אחד בכל כרטיס.</p>
                        )}
                        {base.buttons.length < 2 && (
                          <button type="button" className="btn-link" onClick={addSharedButton}>
                            + {base.buttons.length === 0 ? "הוספת כפתור" : "כפתור שני"} לכל הכרטיסים
                          </button>
                        )}
                      </div>
                    )}

                    {/* Step 3 — per-card content: only what may actually differ */}
                    {cards.length > 0 && (
                      <div className="carousel-editor-grid">
                        {cards.map((card, i) => {
                          const len = (card.body_text ?? "").length;
                          return (
                            <div key={i} className="carousel-editor-card">
                              <div className="carousel-editor-card-head">
                                <strong>{i + 1}</strong>
                                <div className="button-row" style={{ gap: "0.15rem" }}>
                                  <button type="button" className="btn-link" title="הזזה ימינה" disabled={i === 0} onClick={() => moveCard(i, -1)}>
                                    →
                                  </button>
                                  <button type="button" className="btn-link" title="הזזה שמאלה" disabled={i === cards.length - 1} onClick={() => moveCard(i, 1)}>
                                    ←
                                  </button>
                                  <button type="button" className="btn-link" title="שכפול" disabled={cards.length >= 10} onClick={() => duplicateCard(i)}>
                                    ⧉
                                  </button>
                                  <button type="button" className="btn-link btn-link-danger" title="מחיקת כרטיס" onClick={() => removeCard(i)}>
                                    ✕
                                  </button>
                                </div>
                              </div>

                              <label className="carousel-editor-media">
                                {card.header_sample_media_url ? (
                                  card.header_type === "video" ? (
                                    <video src={card.header_sample_media_url} muted />
                                  ) : (
                                    <img src={card.header_sample_media_url} alt="" />
                                  )
                                ) : (
                                  <span>+ {card.header_type === "video" ? "וידאו" : "תמונה"}</span>
                                )}
                                {uploadingCards.has(i) && <span className="carousel-editor-uploading">מעלה...</span>}
                                <input
                                  type="file"
                                  accept={card.header_type === "image" ? "image/*" : CARD_ACCEPT.video}
                                  disabled={uploadingCards.has(i)}
                                  onChange={(e) => void handleCardFileChange(i, e)}
                                  style={{ display: "none" }}
                                />
                              </label>

                              <textarea
                                ref={(el) => {
                                  cardTextareaRefs.current[i] = el;
                                }}
                                rows={3}
                                value={card.body_text ?? ""}
                                onChange={(e) => updateCard(i, { body_text: e.target.value })}
                                placeholder="טקסט הכרטיס"
                              />
                              <div className="button-row" style={{ justifyContent: "space-between", marginBottom: "0.3rem" }}>
                                <div className="button-row" style={{ gap: "0.15rem" }}>
                                  {FORMAT_BUTTONS.slice(0, 2).map((f) => (
                                    <button
                                      key={f.marker}
                                      type="button"
                                      className="btn-link"
                                      title={f.title}
                                      style={f.style}
                                      onClick={() =>
                                        wrapSelection(cardTextareaRefs.current[i] ?? null, card.body_text ?? "", (next) => updateCard(i, { body_text: next }), f.marker)
                                      }
                                    >
                                      {f.label}
                                    </button>
                                  ))}
                                  <select
                                    value=""
                                    title="הוספת משתנה"
                                    onChange={(e) => {
                                      if (e.target.value)
                                        insertVariable(cardTextareaRefs.current[i] ?? null, card.body_text ?? "", (next) => updateCard(i, { body_text: next }), e.target.value);
                                    }}
                                    style={{ width: "auto", padding: "0 0.3rem" }}
                                  >
                                    <option value="">+ משתנה</option>
                                    {SUPPORTED_VARIABLES.map((v) => (
                                      <option key={v.key} value={v.key}>
                                        {v.label}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <span className="muted" style={{ color: len > CARD_BODY_MAX ? "var(--danger-500)" : undefined }}>
                                  {len}/{CARD_BODY_MAX}
                                </span>
                              </div>

                              {cardButtonsUnlocked && card.buttons.map((b, slot) => {
                                const shared = base.buttons[slot];
                                const custom = i > 0 && shared && (b.text !== shared.text || b.value !== shared.value);
                                return (
                                  <div key={slot} className="carousel-editor-btn">
                                    <input
                                      maxLength={BUTTON_TEXT_MAX}
                                      value={b.text}
                                      onChange={(e) => updateCardButton(i, slot, { text: e.target.value })}
                                      title={BUTTON_TYPE_LABEL[b.type]}
                                    />
                                    {b.type !== "quick_reply" && (
                                      <input
                                        className="mono"
                                        value={b.value}
                                        placeholder={b.type === "url" ? "https://..." : "טלפון"}
                                        onChange={(e) => updateCardButton(i, slot, { value: e.target.value })}
                                      />
                                    )}
                                    {custom && (
                                      <button
                                        type="button"
                                        className="btn-link"
                                        title="חזרה לערך המשותף"
                                        onClick={() => updateCardButton(i, slot, { text: shared.text, value: shared.value })}
                                      >
                                        ↺
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                              {!cardButtonsUnlocked && card.buttons.length > 0 && (
                                <div className="chip-row">
                                  {card.buttons.map((b, slot) => (
                                    <span key={slot} className="chip chip-static chip-sm">
                                      {b.text || "(ללא כיתוב)"}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                        {cards.length < 10 && (
                          <button type="button" className="carousel-editor-add" onClick={addCard}>
                            + כרטיס
                          </button>
                        )}
                      </div>
                    )}

                    {cards.length > 1 && (cards[0].body_text ?? "").trim() && cards.some((c) => !(c.body_text ?? "").trim()) && (
                      <button type="button" className="btn-link" onClick={fillEmptyCardTexts}>
                        העתקת הטקסט של כרטיס 1 לכל הכרטיסים הריקים
                      </button>
                    )}

                    {warning && (
                      <p className="muted" style={{ color: "var(--danger-500)" }}>
                        {warning}
                      </p>
                    )}
                  </div>
                );
              })()}

              <div className="field">
                <label>גוף ההודעה</label>
                <div className="button-row" style={{ marginBottom: "0.35rem" }}>
                  {FORMAT_BUTTONS.map((f) => (
                    <button
                      key={f.marker}
                      type="button"
                      className="btn-link"
                      title={f.title}
                      style={f.style}
                      onClick={() =>
                        wrapSelection(bodyTextareaRef.current, editing.body_text, (next) => setEditing({ ...editing, body_text: next }), f.marker)
                      }
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <textarea
                  ref={bodyTextareaRef}
                  required
                  rows={4}
                  value={editing.body_text}
                  onChange={(e) => setEditing({ ...editing, body_text: e.target.value })}
                />
                <div className="chip-row" style={{ marginTop: "0.35rem" }}>
                  {SUPPORTED_VARIABLES.map((v) => (
                    <button
                      key={v.key}
                      type="button"
                      className="chip"
                      onClick={() =>
                        insertVariable(bodyTextareaRef.current, editing.body_text, (next) => setEditing({ ...editing, body_text: next }), v.key)
                      }
                    >
                      + {v.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn-link"
                  disabled={aiSuggesting || !editing.body_text.trim()}
                  onClick={() => void handleAiSuggest()}
                >
                  {aiSuggesting ? "חושב..." : "✨ עזרה בניסוח AI"}
                </button>
                {aiSuggestion && (
                  <div
                    className="ai-suggestion-box"
                    style={{ border: "1px solid var(--linen)", borderRadius: 8, padding: "0.75rem", marginTop: "0.5rem" }}
                  >
                    <p style={{ margin: 0, fontWeight: 600 }}>
                      הצעת AI — קטגוריה: {aiSuggestion.category === "marketing" ? "MARKETING (שיווקי)" : "UTILITY (שירות)"}{" "}
                      ({aiSuggestion.confidence === "high" ? "ודאות גבוהה" : aiSuggestion.confidence === "medium" ? "ודאות בינונית" : "ודאות נמוכה"})
                    </p>
                    <p className="muted" style={{ fontSize: ".85rem", margin: "0.25rem 0" }}>
                      {aiSuggestion.reasoning}
                    </p>
                    {aiSuggestion.suggested_text && (
                      <p style={{ background: "var(--sand)", padding: "0.5rem", borderRadius: 6, margin: "0.5rem 0" }}>
                        {aiSuggestion.suggested_text}
                      </p>
                    )}
                    <div className="button-row">
                      <button type="button" className="btn btn-sm" style={{ width: "auto" }} onClick={applyAiSuggestion}>
                        החלפה בתוכן ובקטגוריה שהוצעו
                      </button>
                      <button type="button" className="btn-link" onClick={() => setAiSuggestion(null)}>
                        התעלמות
                      </button>
                    </div>
                  </div>
                )}
                <p className="muted" style={{ marginTop: "0.25rem" }}>
                  רק ארבעת המשתנים למעלה עובדים בפועל בשליחה — כל שם אחר בסוגריים כפולים יישלח ריק. עיצוב: *מודגש*, _נטוי_, ~קו חוצה~, ```קוד```.
                </p>
              </div>
              {extractVariables(editing.body_text).length > 0 && (
                <div className="field">
                  <label>ערכי דוגמה למשתנים (לתצוגה מקדימה בלבד)</label>
                  {extractVariables(editing.body_text).map((v) => (
                    <div key={v} className="button-row">
                      <span className="mono" style={{ minWidth: "6rem" }}>
                        {"{{" + v + "}}"}
                      </span>
                      <input
                        value={editing.variable_examples[v] ?? ""}
                        onChange={(e) =>
                          setEditing({ ...editing, variable_examples: { ...editing.variable_examples, [v]: e.target.value } })
                        }
                        placeholder={`ערך לדוגמה עבור ${v}`}
                      />
                    </div>
                  ))}
                </div>
              )}
              {editing.header_type !== "carousel" && (
                <>
                  <div className="field">
                    <label>שורת תחתית (footer, אופציונלי)</label>
                    <input value={editing.footer_text} onChange={(e) => setEditing({ ...editing, footer_text: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={editing.has_optout_line}
                        onChange={(e) => setEditing({ ...editing, has_optout_line: e.target.checked })}
                      />
                      הוספת שורת הסרה מרשימת תפוצה (נדרש לפי מדיניות שיווק ב-WhatsApp)
                    </label>
                  </div>
                </>
              )}

              {editing.header_type !== "carousel" && (
              <div className="field">
                <label>כפתורים (אופציונלי)</label>
                {editing.buttons.map((b, i) => (
                  <div key={i} className="button-row">
                    <select value={b.type} onChange={(e) => updateButton(i, { type: e.target.value as TemplateButton["type"] })}>
                      {(Object.keys(BUTTON_TYPE_LABEL) as TemplateButton["type"][]).map((bt) => (
                        <option key={bt} value={bt}>
                          {BUTTON_TYPE_LABEL[bt]}
                        </option>
                      ))}
                    </select>
                    <input placeholder="כיתוב" value={b.text} onChange={(e) => updateButton(i, { text: e.target.value })} />
                    {b.type !== "quick_reply" && (
                      <input
                        placeholder={b.type === "url" ? "https://..." : "מספר טלפון"}
                        value={b.value}
                        onChange={(e) => updateButton(i, { value: e.target.value })}
                      />
                    )}
                    <button type="button" className="btn-link btn-link-danger" onClick={() => removeButton(i)}>
                      ✕
                    </button>
                  </div>
                ))}
                <button type="button" className="btn-link" onClick={addButton}>
                  + הוספת כפתור
                </button>
                {buttonLimitWarning(editing.buttons) && (
                  <p className="muted" style={{ color: "var(--danger-500)" }}>
                    {buttonLimitWarning(editing.buttons)}
                  </p>
                )}
              </div>
              )}

              <button className="btn" type="submit" disabled={saving || uploading || uploadingCards.size > 0}>
                {saving ? "שומר..." : uploading || uploadingCards.size > 0 ? "ממתין לסיום ההעלאה..." : "שמירה"}
              </button>
            </form>

            <div>
              <label className="preview-label">תצוגה מקדימה</label>
              <TemplatePreview form={editing} />
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
