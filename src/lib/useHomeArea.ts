import { useEffect, useState } from "react";
import { useAuth } from "./auth";
import { myPermissions } from "./permissions";
import { singleAreaPath } from "./modules";

// One permissions fetch per session token for the Hub and the back links on a
// page, instead of one per component. Kept briefly so a role change made by an
// admin shows up on the next visit.
const cache = new Map<string, { at: number; keys: Promise<string[]> }>();
const TTL_MS = 60_000;

function cachedPermissions(token: string): Promise<string[]> {
  const hit = cache.get(token);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.keys;
  const keys = myPermissions(token);
  cache.set(token, { at: Date.now(), keys });
  keys.catch(() => cache.delete(token));
  return keys;
}

export interface HomeArea {
  /** False until permissions are known; render nothing permission-dependent before that. */
  loaded: boolean;
  /** The user's feature keys (empty for admin, who bypasses keys). */
  keys: Set<string>;
  /** Set when the user's permissions open exactly one area: they live there and never see the Hub. */
  singleArea: string | null;
}

export function useHomeArea(): HomeArea {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const role = session?.role ?? "";
  const [state, setState] = useState<HomeArea>({ loaded: role === "admin", keys: new Set(), singleArea: null });

  useEffect(() => {
    if (!token) return;
    if (role === "admin") {
      setState({ loaded: true, keys: new Set(), singleArea: null });
      return;
    }
    let cancelled = false;
    cachedPermissions(token)
      .then((list) => {
        if (cancelled) return;
        const keys = new Set(list);
        setState({ loaded: true, keys, singleArea: singleAreaPath(role, keys) });
      })
      .catch(() => {
        // Fail open to the Hub: it only decides what is shown.
        if (!cancelled) setState({ loaded: true, keys: new Set(), singleArea: null });
      });
    return () => {
      cancelled = true;
    };
  }, [token, role]);

  return state;
}
