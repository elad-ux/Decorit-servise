import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../../lib/api";
import { type Lookups, addCategory, addDocType, getLookups } from "../../lib/products";

const ADD = "__add__";

/** Module-level cache so list → detail navigation doesn't refetch; reload() after any change. */
let cache: Lookups | null = null;
const listeners = new Set<(l: Lookups) => void>();

export function useLookups(token: string) {
  const [lookups, setLookups] = useState<Lookups | null>(cache);

  const reload = useCallback(async () => {
    const l = await getLookups(token);
    cache = l;
    listeners.forEach((fn) => fn(l));
    return l;
  }, [token]);

  useEffect(() => {
    listeners.add(setLookups);
    if (!cache && token) void reload().catch(() => undefined);
    return () => {
      listeners.delete(setLookups);
    };
  }, [token, reload]);

  const docLabel = (key: string) => lookups?.doc_types.find((d) => d.key === key)?.label ?? key;
  const isSensitiveType = (key: string) => !!lookups?.doc_types.find((d) => d.key === key)?.sensitive;
  const templateFor = (category: string | null | undefined) =>
    lookups?.categories.find((c) => c.name === category)?.route_template ?? [];

  return { lookups, reload, docLabel, isSensitiveType, templateFor };
}

/**
 * Category dropdown with "+ קטגוריה חדשה…" at the bottom (for users who may edit).
 * Hidden categories stay selectable only when they're the current value.
 */
export function CategorySelect({
  token,
  value,
  onChange,
  canAdd,
  emptyLabel = "— בחרו —",
  id,
  className,
}: {
  token: string;
  value: string;
  onChange: (v: string) => void;
  canAdd: boolean;
  emptyLabel?: string;
  id?: string;
  className?: string;
}) {
  const { lookups, reload } = useLookups(token);
  const [busy, setBusy] = useState(false);
  const options = (lookups?.categories ?? []).filter((c) => c.is_active || c.name === value);
  const missing = value && !options.some((c) => c.name === value);

  async function handle(v: string) {
    if (v !== ADD) return onChange(v);
    const name = prompt("שם הקטגוריה החדשה")?.trim();
    if (!name) return;
    setBusy(true);
    try {
      const c = await addCategory(token, name);
      await reload();
      onChange(c.name);
    } catch (err) {
      alert(err instanceof ApiError ? err.message : "הוספת הקטגוריה נכשלה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <select id={id} className={className} value={value} disabled={busy} onChange={(e) => void handle(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {missing && <option value={value}>{value}</option>}
      {options.map((c) => (
        <option key={c.id} value={c.name}>
          {c.name}
        </option>
      ))}
      {canAdd && <option value={ADD}>+ קטגוריה חדשה…</option>}
    </select>
  );
}

export function DocTypeSelect({
  token,
  value,
  onChange,
  canAdd,
  className,
  disabled,
}: {
  token: string;
  value: string;
  onChange: (v: string) => void;
  canAdd: boolean;
  className?: string;
  disabled?: boolean;
}) {
  const { lookups, reload } = useLookups(token);
  const [busy, setBusy] = useState(false);
  const options = (lookups?.doc_types ?? []).filter((d) => d.is_active || d.key === value);

  async function handle(v: string) {
    if (v !== ADD) return onChange(v);
    const label = prompt("שם סוג המסמך החדש")?.trim();
    if (!label) return;
    setBusy(true);
    try {
      const d = await addDocType(token, label);
      await reload();
      onChange(d.key);
    } catch (err) {
      alert(err instanceof ApiError ? err.message : "הוספת סוג המסמך נכשלה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <select className={className} value={value} disabled={busy || disabled} onChange={(e) => void handle(e.target.value)}>
      {!options.some((d) => d.key === value) && <option value={value}>{value}</option>}
      {options.map((d) => (
        <option key={d.key} value={d.key}>
          {d.label}
          {d.sensitive ? " 🔒" : ""}
        </option>
      ))}
      {canAdd && <option value={ADD}>+ סוג מסמך חדש…</option>}
    </select>
  );
}
