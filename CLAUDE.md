# CLAUDE.md — Decorit ops dashboard

Read this first, then `docs/decisions.md` (what was decided and why) and `SECURITY.md` (trust model).
**Every PR that changes behaviour, schema or a workflow also updates `docs/decisions.md`** (one dated entry) and this file when the structure changes.

Never put secrets in this repo or in these docs: no API keys, service-role keys, tokens, passwords, print-agent keys or personal phone numbers.

## What this is

Internal operations dashboard for Decorit (curtains, fabrics, imports). Hebrew, right-to-left UI.
Live at GitHub Pages (`elad-ux/Decorit-servise`); a move to `app.vilonot.co.il` is pending (PR 61).

- **Frontend**: Vite + React 18 + TypeScript, `HashRouter`, no UI library, styles in `src/styles/global.css` (CSS variables: `--paper`, `--cream`, `--linen`, `--clay-*`, `--radius-md`, `--shadow-md` …). Runtime dependencies are only react, react-dom, react-router-dom: don't add packages without the owner's yes (e.g. the Excel export in `src/lib/xlsx.ts` is hand-written for this reason).
- **API**: n8n webhooks under `/webhook/dashboard/…` on the n8n server (`src/lib/config.ts` → `ENDPOINTS`). The client calls `postAction(url, session_token, action, payload)` (`src/lib/api.ts`).
- **Database**: Supabase Postgres. All tables have RLS on with no policies; only n8n (service role) reaches them.
- **Print agent**: `print-agent/` — a Node script on the office Windows PC that polls n8n for cutting-slip print jobs.

## Auth and permissions

- Login: phone + WhatsApp OTP → `dashboard_sessions` row with `session_token`, `role`, `expires_at`. Token kept in `localStorage`.
- Every n8n call re-validates the session. Client-side checks are UI only; the server enforces.
- `authorized_users.role`: `admin` (bypasses all checks), `manager`, `warehouse`, `cutter`, `cutting_office`, `whatsapp`, `counter` (סופר מלאי: `inventory.count` only), and others managed in the Users page.
- `role_permissions(role, feature_key)` decides what a non-admin role sees. Keys in use: `containers`, `users`, `products.view|edit`, `broadcast.contacts|templates|send|status`, `cutting.tasks.view|create|edit|report`, `cutting.catalog.manage`, `cutting.stock.update`, `cutting.settings.manage`, `sewing.view|edit`, `fleet.view|manage`, `inventory.count|manage`.
- `user_feature_grants(user_id → authorized_users.id ON DELETE CASCADE, feature_key)`: a per-user grant on top of the role. Only `inventory.count` so far; only admin grants (checkbox "סופר מלאי" in Users). Read by `inventory_gateway`, which also requires the user to be `active`.
- `src/lib/modules.ts`: the Hub tiles and who sees them. A non-admin with exactly one area lands straight in it (`singleAreaPath`); cutters land on `/cutting/station`; a count-only user (`isCountOnly`, or role `counter`) is kept on `/inventory/count` by `StationOnlyGate`.

## Modules (routes → backend)

| Area | Routes | n8n workflow | Logic lives in |
|---|---|---|---|
| מכולות (containers) | `/containers`, `/containers/:id` | several "Dashboard API — Container…/Upload…/Parse BL" | n8n nodes |
| תיקי מוצר (products) | `/products…` | Dashboard API — Product Files | Postgres `products_gateway` / `products_api` |
| תפוצות (broadcast) | `/broadcast/contacts|templates|send|status` | Dashboard API — Broadcast Contacts / Templates / Send / Process Send Queue | n8n nodes + `bcard_*` functions (business-card intake by WhatsApp) |
| חיתוך בד (cutting) | `/cutting`, `/cutting/station`, `/cutting/settings` | Dashboard API — Cutting, Print Agent, Print Key | n8n + `cutting_*` tables |
| תפירות (sewing) | `/sewing`, `/sewing/:id`, `/sewing/settings`, `/sewing-print/:id` | Dashboard API — Sewing (forwards only) | Postgres `sewing_gateway` → `sewing_api` |
| ניהול רכבים (fleet) | `/fleet` | Dashboard API — Fleet, Fleet Documents | Postgres `fleet_gateway` / `fleet_api` |
| ספירת מלאי (inventory) | `/inventory`, `/inventory/count[/:id]`, `/inventory/review/:id`, `/inventory/items`, `/inventory/import`, `/inventory/scanner-test` | Dashboard API — Inventory (⏳ not created yet) | Postgres `inventory_gateway` → `inventory_api` |
| משתמשים / הרשאות / לוג | `/users`, `/permissions`, `/activity-log` | Manage Users, Manage Permissions | n8n |

### Newer-module pattern (products, fleet, sewing) — use it for new modules

1. A thin n8n workflow: Webhook → HTTP Request to `rpc/<module>_gateway` with the Supabase credential → Respond with `$json.body`, status `$json.http_status`.
2. `<module>_gateway(session_token, action, payload)` (SECURITY DEFINER, `search_path = public, pg_temp`): checks the session, maps each action to a feature key, returns 401/403/400, then calls `<module>_api`.
3. `EXECUTE` on these functions is granted to `service_role` only; revoked from `public`, `anon`, `authenticated`.
4. Migrations go in `supabase/migrations/YYYYMMDDHHMMSS_name.sql` and are applied to production only after the owner says yes.

### Sewing module specifics

- Tables: `sewing_settings` (key/value), `sewing_workshops` (מפעל = internal, סרטור / יבגני / קסבה = external), `sewing_holidays`, `sewing_fabric_widths` (catalog + effective roll width per `cutting_fabrics` row), `sewing_orders`, `sewing_order_items`, `sewing_handoffs`, `sewing_status_log`.
- Fabric calculation: `sewing_calc_item` (SQL) is mirrored line for line by `src/lib/sewingCalc.ts`. Change both; `scripts/sewing-calc-parity.mjs` compares them on 400 cases against a scratch database.
- Due date: `sewing_add_business_days` — Sun–Thu, minus `sewing_holidays`, counting from the day after receipt.
- Holidays: generated from the Hebrew calendar (`sewing_hebrew_new_year`, `sewing_holidays_for_year`) once per Gregorian year for this year and next (`sewing_holiday_years` records which). Chag + ערב chag + יום העצמאות and its eve (יום הזיכרון); חול המועד when `holiday_include_chol_hamoed` = 1 (on since 19 Dec 2026, per the owner). Manual add/remove is kept; a removed day is not regenerated.
- Order number: year digit (last digit of the order year, or a fixed digit) + running counter `order_next_seq` that never resets.
- Moving lines between workshops (`assign`): allowed until delivered/cancelled; factory-only types can't go external. The gateway logs each move in `sewing_status_log` with `event = 'assign'` and returns `stale_handoffs` (open handoffs whose workshop has no lines left) for the screen to offer closing.
- Orderers (מזמינים): one list shared with the distribution list — contacts in categories "דקורטורים" and "תפירות". A new name typed in sewing is added to `broadcast_contacts` with no phone, inactive, in "תפירות". A contact without a phone is always inactive (trigger), so it is never sent to.

### Inventory specifics

- **No item data in this repo** (public): no item list, barcodes, CSV/JSON with data, photos or counts, not even in tests or seeds. Tests use invented items. The catalog reaches production only through the import screen.
- Tables: `inventory_items` (from the Hashavshevet CSV; `custom_name` / `status_override` are Decorit-only and survive re-import), `inventory_barcode_links` (unknown barcode → item, set by a manager), `inventory_counts`, `inventory_count_zones`, `inventory_count_lines` (one row per scan or set; id made on the device so a resend is ignored; voided rows kept), `inventory_unknown_notes`, `inventory_imports` / `inventory_import_rows` (staging), `inventory_settings` (catalog version).
- The device keeps the catalog and a queue of operations in IndexedDB (`src/lib/inventoryStore.ts`); the screen is server snapshot + local queue (`src/lib/inventoryLines.ts`). Barcode matching: `src/lib/inventoryMatch.ts`; scanner input (keyboard wedge, Hebrew layout, no-suffix idle accept): `src/lib/inventoryScanner.ts`.
- `public/sw.js` also caches the app's own files (same origin, network first, versioned cache; registered from the inventory screens by `src/lib/appCache.ts`) so the count screen opens offline. Kill switch: `CACHING_ENABLED = false`. Check: `scripts/sw-cache-check.mjs`.
- Excel for Hashavshevet: `src/lib/inventoryExport.ts` (sheet "ספירה": date, warehouse, item key as text, original name, quantity; unknown barcodes only in their own sheet).
- Tests (scratch DB only): `scripts/inventory-gateway-test.sql` (with `scripts/inventory-test-stubs.sql`), `scripts/inventory-client-test.mjs` + `scripts/inventory-xlsx-check.py`, `scripts/inventory-e2e.mjs` (built app in Chromium, API answered by the local gateway).

### Broadcast specifics

- `broadcast_contacts` (phone unique, may be null for sewing-added orderers), categories through `broadcast_contact_categories` (the old `category` text column is legacy).
- A send targets `active = true and opted_out = false` contacts, filtered by category client-side in the workflow.

## Database tables (public schema, by area)

- Auth: `authorized_users`, `dashboard_sessions`, `otp_sessions`, `login_lockouts`, `role_permissions`, `push_subscriptions`
- Containers: `containers`, `container_line_items`, `container_suppliers`, `container_bl_autofill`, `status_history`, `documents`, `document_extractions`, `upload_chunks`, `email_intake_*`
- Products: `products`, `product_*`, `suppliers`
- Broadcast: `broadcast_*`, `wa_inbound_log`, `chat_logs`
- Cutting: `cutting_*`
- Sewing: `sewing_*`
- Fleet: `fleet_*`
- Inventory: `inventory_*`, `user_feature_grants`
- Other: `daily_checkout_*`, `pending_actions`

## Working on this repo

- `npm install`, `npm run dev`, `npm run build` (runs `tsc --noEmit` then Vite). Run the build before every push.
- Deploy: `.github/workflows/deploy.yml` builds and publishes GitHub Pages on every push to `main`. Merging is the deploy, so it waits for the owner's yes.
- Testing SQL: apply the migrations to a local Postgres 16 scratch database with small stub tables for the parts outside the module, and test the gateway functions there before production.
- Production changes (migrations, n8n workflows, data) only after the owner's yes. Check the result after applying (read-only queries).
- UI copy is Hebrew. Dates are shown dd/mm/yyyy; time zone Asia/Jerusalem.
- Don't put the n8n webhook-node ID in URLs (see `src/lib/config.ts`).
