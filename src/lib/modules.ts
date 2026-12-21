/**
 * The dashboard's areas (the Hub tiles) and who sees which. Shared by the Hub
 * and by the "back to menu" links, so a user whose permissions cover a single
 * area lands straight in it and never sees the tiles (e.g. the broadcast team).
 *
 * UI visibility only — the server still enforces every key on every call.
 */
export interface ModuleCard {
  title: string;
  description: string;
  /** Any one of these feature keys grants visibility. Admin always sees everything. Omit for always-visible. */
  requiredFeatureKeys?: string[];
  to?: string;
  /** Modules without `to` aren't built yet. */
  available: boolean;
}

export const MODULES: ModuleCard[] = [
  { title: "מכולות", description: "מעקב, פרטי מכולה ועדכון סטטוס", requiredFeatureKeys: ["containers"], to: "/containers", available: true },
  { title: "תיקי מוצר", description: "מפרט, מסמכים, ספקים ורגולציה לכל מוצר", requiredFeatureKeys: ["products.view"], to: "/products", available: true },
  { title: "משתמשים", description: "ניהול צוות המערכת", requiredFeatureKeys: ["users"], to: "/users", available: true },
  {
    title: "תפוצות",
    description: "אנשי קשר, תבניות ושליחת קמפיינים",
    requiredFeatureKeys: ["broadcast.contacts", "broadcast.templates", "broadcast.send", "broadcast.status"],
    to: "/broadcast",
    available: true,
  },
  {
    title: "חיתוך בד",
    description: "משימות גזירה, קטלוג בדים ומלאי",
    requiredFeatureKeys: [
      "cutting.tasks.view",
      "cutting.tasks.create",
      "cutting.tasks.edit",
      "cutting.tasks.report",
      "cutting.catalog.manage",
      "cutting.stock.update",
      "cutting.settings.manage",
    ],
    to: "/cutting",
    available: true,
  },
  {
    title: "תפירות",
    description: "הזמנות תפירה, חישוב בד, שיבוץ למתפרות ומעקב מסירה",
    requiredFeatureKeys: ["sewing.view", "sewing.edit"],
    to: "/sewing",
    available: true,
  },
  {
    title: "ניהול רכבים",
    description: "רמזור טסטים וביטוחים, רכבים מושבתים",
    requiredFeatureKeys: ["fleet.view", "fleet.manage"],
    to: "/fleet",
    available: true,
  },
  {
    title: "ספירת מלאי",
    description: "ספירה בסורק לפי אזורים, סיכום וייצוא לחשבשבת",
    requiredFeatureKeys: ["inventory.count", "inventory.manage"],
    to: "/inventory",
    available: true,
  },
];

export const ADMIN_MODULES: ModuleCard[] = [
  { title: "הרשאות", description: "קביעת מי רואה מה, לכל תפקיד", to: "/permissions", available: true },
  { title: "לוג פעילות", description: "מי עשה מה ומתי בדשבורד", to: "/activity-log", available: true },
];

/** The tiles a user sees. Admin sees every tile; everyone else only tiles one of their keys unlocks. */
export function visibleModules(role: string, keys: ReadonlySet<string>): ModuleCard[] {
  if (role === "admin") return MODULES.concat(ADMIN_MODULES);
  return MODULES.filter((m) => !m.requiredFeatureKeys || m.requiredFeatureKeys.some((k) => keys.has(k))).map((m) => {
    // Cutters have no use for the office task board — send them to their queue.
    if (m.title === "חיתוך בד" && role === "cutter") return { ...m, to: "/cutting/station" };
    // Counting without managing: straight to the scan screen.
    if (m.title === "ספירת מלאי" && !keys.has("inventory.manage")) return { ...m, to: "/inventory/count" };
    return m;
  });
}

/**
 * Where a user whose permissions open exactly one area should land instead of
 * the Hub, or null when they have several areas (or none) or are admin.
 */
export function singleAreaPath(role: string, keys: ReadonlySet<string>): string | null {
  if (role === "admin") return null;
  const open = visibleModules(role, keys).filter((m) => m.available && m.to);
  return open.length === 1 ? open[0].to! : null;
}
