/**
 * Registers the panel's service worker (public/sw.js) so the inventory count
 * screen opens with no network. The same worker already handles Web Push
 * (src/lib/push.ts registers it when a user turns notifications on); this only
 * registers it earlier, from the inventory screens. It caches same-origin app
 * files only, network first: never API calls or data. Kill switch and
 * rollback: see the top of public/sw.js.
 */
export function registerAppCache(): void {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker
    .getRegistration("./")
    .then((r) => r ?? navigator.serviceWorker.register("./sw.js"))
    .catch(() => {
      // no worker: the app still works online
    });
}
