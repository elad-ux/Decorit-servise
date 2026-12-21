import { useEffect, useState } from "react";
import { useAuth } from "../../lib/auth";
import { getMe } from "../../lib/inventory";
import { useHomeArea } from "../../lib/useHomeArea";
import { isCountOnly } from "../../lib/inventory";

export interface InventoryAccess {
  loaded: boolean;
  canCount: boolean;
  canManage: boolean;
  isAdmin: boolean;
  /** Whole access is scanning: lives on the count screen, no hub, no other modules. */
  countOnly: boolean;
}

const cache = new Map<string, Promise<{ can_count: boolean; can_manage: boolean; is_admin: boolean }>>();

/**
 * What this user may do in the inventory module, as the server decides it
 * (inventory_gateway "me": role keys, the per-user grant, still active). UI only;
 * every action is checked again on the server.
 */
export function useInventoryAccess(): InventoryAccess {
  const { session } = useAuth();
  const token = session?.sessionToken ?? "";
  const home = useHomeArea();
  const [st, setSt] = useState<Omit<InventoryAccess, "countOnly">>({ loaded: false, canCount: false, canManage: false, isAdmin: false });

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let p = cache.get(token);
    if (!p) {
      p = getMe(token);
      cache.set(token, p);
      p.catch(() => cache.delete(token));
    }
    p.then((m) => !cancelled && setSt({ loaded: true, canCount: m.can_count, canManage: m.can_manage, isAdmin: m.is_admin })).catch(
      () => !cancelled && setSt({ loaded: true, canCount: false, canManage: false, isAdmin: false }),
    );
    return () => {
      cancelled = true;
    };
  }, [token]);

  // The built-in counter role is count-only whatever the lookups say (they fail open when the server is unreachable).
  const countOnly =
    session?.role === "counter" ||
    (home.loaded && session?.role !== "admin" && (isCountOnly([...home.keys]) || (st.loaded && st.canCount && !st.canManage && home.keys.size === 0)));
  return { ...st, loaded: st.loaded && home.loaded, countOnly };
}
