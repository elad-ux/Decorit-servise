import { useEffect, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { isStationOnly, myPermissions } from "../lib/permissions";
import { isCountOnly } from "../lib/inventory";

type GateState = "checking" | "station-only" | "count-only" | "ok";

/**
 * Layout route for every page outside the cutting module. A cutter (a user
 * whose whole access is the cutting workstation) is sent straight to
 * /cutting/station instead of the module hub, and can't wander into other
 * modules by typing a URL. A counter (inventory.count only) is likewise kept
 * on the count screen and the scanner test. Everyone else passes through untouched.
 *
 * If the permission lookup fails we let the user through: this gate only
 * decides what is *shown*; the server rejects calls the user isn't allowed
 * to make, so failing open here can't expose any data.
 */
export default function StationOnlyGate() {
  const { session } = useAuth();
  const token = session?.sessionToken;
  const isAdmin = session?.role === "admin";
  // The built-in counter role is kept on the count screen without waiting for (or trusting a failed) lookup.
  const isCounter = session?.role === "counter";
  const [state, setState] = useState<GateState>(isAdmin ? "ok" : isCounter ? "count-only" : "checking");
  const { pathname } = useLocation();

  useEffect(() => {
    if (!token || isAdmin) {
      setState("ok");
      return;
    }
    if (isCounter) {
      setState("count-only");
      return;
    }
    let cancelled = false;
    setState("checking");
    myPermissions(token)
      .then((keys) => {
        if (!cancelled) setState(isStationOnly(keys) ? "station-only" : isCountOnly(keys) ? "count-only" : "ok");
      })
      .catch(() => {
        if (!cancelled) setState("ok");
      });
    return () => {
      cancelled = true;
    };
  }, [token, isAdmin, isCounter]);

  if (state === "checking") return null;
  if (state === "station-only") return <Navigate to="/cutting/station" replace />;
  if (state === "count-only" && !pathname.startsWith("/inventory/count") && pathname !== "/inventory/scanner-test")
    return <Navigate to="/inventory/count" replace />;
  return <Outlet />;
}
