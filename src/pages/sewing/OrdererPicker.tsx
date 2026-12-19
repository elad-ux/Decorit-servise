import { useEffect, useMemo, useRef, useState } from "react";
import { type Orderer, listOrderers, ordererKey } from "../../lib/sewing";

export interface OrdererValue {
  name: string;
  /** Set when the user picked a row from the list. */
  contactId: string | null;
}

const MAX_SHOWN = 8;

/**
 * Orderer field for a sewing order: one list shared with the distribution
 * list (decorators + sewing-added contacts). A name that isn't on the list
 * is added there by the server, inactive and without details.
 */
export default function OrdererPicker({
  token,
  value,
  onChange,
  autoFocus,
}: {
  token: string;
  value: OrdererValue;
  onChange: (v: OrdererValue) => void;
  autoFocus?: boolean;
}) {
  const [orderers, setOrderers] = useState<Orderer[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listOrderers(token)
      .then(setOrderers)
      .catch(() => setLoadError(true));
  }, [token]);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const q = ordererKey(value.name);
  const matches = useMemo(() => {
    if (!orderers) return [];
    const list = q
      ? orderers.filter(
          (o) =>
            ordererKey(o.name).includes(q) ||
            (o.contact_name && ordererKey(o.contact_name).includes(q)) ||
            (o.city && ordererKey(o.city).includes(q)),
        )
      : orderers;
    // Exact name first, then names that start with the text, then the rest.
    const rank = (o: Orderer) => (ordererKey(o.name) === q ? 0 : ordererKey(o.name).startsWith(q) ? 1 : 2);
    return [...list].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_SHOWN);
  }, [orderers, q]);

  const exact = orderers ? orderers.filter((o) => ordererKey(o.name) === q) : [];
  const picked = value.contactId && orderers ? orderers.find((o) => o.id === value.contactId) ?? null : null;

  let hint: string | null = null;
  if (picked) {
    hint = [picked.city, picked.contact_name].filter(Boolean).join(" · ") || "נבחר מהרשימה";
  } else if (q && orderers) {
    if (exact.length > 1) hint = `יש ${exact.length} מזמינים בשם הזה. כדאי לבחור מהרשימה לפי העיר.`;
    else if (exact.length === 1) hint = "נמצא ברשימה ויקושר אליו.";
    else hint = "שם חדש. בשמירה הוא יתווסף לתפוצה כלא פעיל, בקטגוריה תפירות, בלי טלפון ואזור.";
  }

  return (
    <div className="orderer-picker" ref={boxRef}>
      <input
        value={value.name}
        onChange={(e) => {
          onChange({ name: e.target.value, contactId: null });
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
        placeholder={orderers ? "הקלידו שם או עיר" : "טוען רשימת מזמינים…"}
        autoFocus={autoFocus}
        autoComplete="off"
      />
      {open && matches.length > 0 && (
        <ul className="orderer-list" role="listbox">
          {matches.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                className={o.id === value.contactId ? "selected" : undefined}
                onClick={() => {
                  onChange({ name: o.name, contactId: o.id });
                  setOpen(false);
                }}
              >
                <span>{o.name}</span>
                <span className="muted">
                  {[o.city, o.contact_name].filter(Boolean).join(" · ")}
                  {o.from_sewing && !o.has_phone ? " · נוסף מהתפירות" : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {loadError && <p className="muted orderer-hint">לא הצלחתי לטעון את רשימת המזמינים. אפשר להקליד שם.</p>}
      {hint && <p className="muted orderer-hint">{hint}</p>}
    </div>
  );
}
