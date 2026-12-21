import { useEffect, useState } from "react";
import { itemsPage, itemsVersion } from "../../lib/inventory";
import { buildCatalog, type Catalog, type ItemTuple } from "../../lib/inventoryMatch";
import { loadCatalog, saveCatalog } from "../../lib/inventoryStore";

export interface CatalogState {
  catalog: Catalog | null;
  version: string | null;
  /** Shown while loading / when offline. */
  message: string;
  error: boolean;
}

/**
 * The item list on this device. Uses the copy in IndexedDB at once, then asks
 * the server for the version and downloads the pages only when it changed.
 * Works offline with the stored copy.
 */
export function useCatalog(token: string, reloadKey = 0): CatalogState {
  const [st, setSt] = useState<CatalogState>({ catalog: null, version: null, message: "טוען את רשימת הפריטים…", error: false });

  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const again = () => setRetry((n) => n + 1);
    (async () => {
      let stored = null as Awaited<ReturnType<typeof loadCatalog>> | null;
      try {
        stored = (await loadCatalog()) ?? null;
      } catch {
        stored = null;
      }
      if (stored && !cancelled)
        setSt({ catalog: buildCatalog(stored.items, stored.links), version: stored.version, message: "", error: false });
      try {
        const v = await itemsVersion(token);
        if (cancelled) return;
        if (stored && stored.version === v.version && stored.items.length === v.items) {
          // Same items; links may still have changed (they bump the version, but be safe).
          if (JSON.stringify(stored.links) !== JSON.stringify(v.links)) {
            await saveCatalog({ ...stored, links: v.links });
            if (!cancelled) setSt({ catalog: buildCatalog(stored.items, v.links), version: v.version, message: "", error: false });
          }
          return;
        }
        const items: ItemTuple[] = [];
        let after: string | null = null;
        do {
          setSt((s) => ({ ...s, message: `מעדכן את רשימת הפריטים… ${items.length.toLocaleString("he-IL")} מתוך ${v.items.toLocaleString("he-IL")}` }));
          const page: { items: ItemTuple[]; next: string | null } = await itemsPage(token, after);
          if (cancelled) return;
          items.push(...page.items);
          after = page.next;
        } while (after);
        await saveCatalog({ version: v.version, items, links: v.links, savedAt: new Date().toISOString() });
        if (!cancelled) setSt({ catalog: buildCatalog(items, v.links), version: v.version, message: "", error: false });
      } catch {
        if (cancelled) return;
        // Try again when the network is back, and every 30 seconds meanwhile.
        retryTimer = setTimeout(again, 30_000);
        addEventListener("online", again, { once: true });
        setSt((s) =>
          s.catalog
            ? { ...s, message: "אין חיבור לשרת. עובדים עם רשימת הפריטים השמורה במכשיר.", error: false }
            : { ...s, message: "רשימת הפריטים לא נטענה ואין עותק במכשיר. התחבר לרשת ונסה שוב.", error: true },
        );
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      removeEventListener("online", again);
    };
  }, [token, reloadKey, retry]);

  return st;
}
