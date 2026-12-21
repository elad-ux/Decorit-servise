-- =====================================================================
-- מודול ספירת מלאי — שלב 1
-- קטלוג פריטים (ייבוא מקובץ SSMS), ספירות, אזורים, שורות סריקה מהמסוף,
-- שיוך ברקודים, עריכת שם/מצב לפריטים לבירור ולא פעילים, ונתונים לאקסל.
--
-- Same shape as the sewing / fleet / product-files modules:
--   * tables are RLS-on with no policies (service_role only)
--   * all logic is in inventory_gateway (session + permission) -> inventory_api
--   * n8n "Dashboard API — Inventory" only forwards the webhook body to
--     inventory_gateway and returns {http_status, body}
--
-- Permissions: inventory.count (scanning), inventory.manage (everything
-- else). A key comes from role_permissions OR from user_feature_grants (a
-- per-user extra key, so a user keeps their role and can also count).
-- admin bypasses. Every call re-checks that the user is still active.
--
-- New role `counter` ("סופר מלאי") with inventory.count only.
--
-- Stage 2 (balances, review) and stage 3 (send to Hashavshevet) add tables;
-- nothing here needs to change for them. The count status column already
-- allows their values.
--
-- Nothing here touches existing tables except one INSERT into
-- role_permissions. No item data is seeded: the catalog is loaded in
-- production through the import screen only (the repository is public).
-- =====================================================================

-- ---------------------------------------------------------------- tables

create table if not exists public.inventory_settings (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);
comment on table public.inventory_settings is 'הגדרות מודול ספירת מלאי; catalog_version עולה בכל שינוי בקטלוג, כדי שהמסוף ידע לרענן';
insert into public.inventory_settings (key, value) values ('catalog_version', '0') on conflict (key) do nothing;

create table if not exists public.inventory_items (
  item_key        text primary key,
  item_name       text,
  foreign_name    text,
  barcode         text,
  sort_group      text,
  model           text,
  color           text,
  size            text,
  stop_buying     text,
  show_in_app     text,
  defective       text,
  item_status     text not null default 'active' check (item_status in ('active', 'review', 'inactive')),
  status_reason   text,
  custom_name     text,
  status_override text check (status_override in ('active', 'review', 'inactive')),
  edited_by       text,
  edited_at       timestamptz,
  imported_at     timestamptz,
  last_import_id  uuid
);
comment on table public.inventory_items is 'קטלוג פריטים מחשבשבת (ייבוא מקובץ). custom_name / status_override נערכים בדקורית בלבד ולא נדרסים בייבוא';
create index if not exists inventory_items_barcode_idx on public.inventory_items (barcode);

create table if not exists public.inventory_barcode_links (
  barcode    text primary key,
  item_key   text not null references public.inventory_items (item_key),
  created_by text,
  created_at timestamptz not null default now()
);
comment on table public.inventory_barcode_links is 'ברקוד ששויך ידנית לפריט (למשל ברקוד שנסרק כלא מוכר). גובר על ברקוד הקטלוג';

create table if not exists public.inventory_counts (
  id          uuid primary key default gen_random_uuid(),
  count_date  date not null,
  warehouse   int not null default 1,
  status      text not null default 'open'
              check (status in ('open', 'closed', 'approved', 'queued', 'imported', 'updated', 'failed', 'unknown')),
  note        text,
  created_by  text,
  created_at  timestamptz not null default now(),
  closed_by   text,
  closed_at   timestamptz,
  exported_at timestamptz
);
comment on table public.inventory_counts is 'ספירת מלאי. בשלב 1 רק open / closed; שאר הערכים לשלבים 2-3';

create table if not exists public.inventory_count_zones (
  count_id   uuid not null references public.inventory_counts (id) on delete cascade,
  zone       text not null,
  status     text not null default 'active' check (status in ('active', 'done')),
  claimed_by text,
  claimed_at timestamptz,
  done_at    timestamptz,
  primary key (count_id, zone)
);
comment on table public.inventory_count_zones is 'אזורים בספירה: מי תפס, בספירה או הסתיים. אזור בלי שורה כאן = טרם התחיל';

create table if not exists public.inventory_count_lines (
  id              uuid primary key,              -- created on the device; a resend is a no-op
  count_id        uuid not null references public.inventory_counts (id) on delete cascade,
  zone            text not null,
  item_key        text references public.inventory_items (item_key),  -- null = לא מזוהה
  scanned_barcode text not null,
  free_text       text,
  quantity        numeric(12,3) not null default 1 check (quantity >= 0),
  quantity_edited boolean not null default false,
  entry_kind      text not null default 'scan' check (entry_kind in ('scan', 'set', 'assign')),
  replaces        uuid,
  device_at       timestamptz,
  created_by      text not null,
  created_at      timestamptz not null default now(),
  voided_at       timestamptz,
  voided_by       text,
  void_reason     text check (void_reason in ('undo', 'replaced', 'deleted', 'assigned'))
);
comment on table public.inventory_count_lines is
  'שורה = ירייה אחת (entry_kind scan, כמות 1). תיקון כמות כוללת = ביטול השורות התקפות של הפריט באזור ושורה אחת set עם הכמות. לא מוחקים, רק מבטלים';
create index if not exists inventory_count_lines_count_idx on public.inventory_count_lines (count_id, zone) where voided_at is null;
create index if not exists inventory_count_lines_unknown_idx on public.inventory_count_lines (scanned_barcode) where item_key is null and voided_at is null;
create index if not exists inventory_count_lines_item_idx on public.inventory_count_lines (item_key) where voided_at is null;

create table if not exists public.inventory_unknown_notes (
  count_id   uuid not null references public.inventory_counts (id) on delete cascade,
  barcode    text not null,
  note       text not null,
  updated_by text,
  updated_at timestamptz not null default now(),
  primary key (count_id, barcode)
);
comment on table public.inventory_unknown_notes is 'הערת הסופר על ברקוד לא מוכר בספירה (תגיות + טקסט חופשי)';

create table if not exists public.inventory_imports (
  id            uuid primary key default gen_random_uuid(),
  started_by    text,
  started_at    timestamptz not null default now(),
  file_name     text,
  expected_rows int not null check (expected_rows > 0),
  received_rows int not null default 0,
  status        text not null default 'staging' check (status in ('staging', 'committed', 'abandoned')),
  committed_at  timestamptz,
  summary       jsonb
);
comment on table public.inventory_imports is 'ייבוא קטלוג במנות. רק ייבוא שהגיעו כל שורותיו יכול להיות committed, ורק אז פריטים חסרים מסומנים לא פעילים';

create table if not exists public.inventory_import_rows (
  import_id    uuid not null references public.inventory_imports (id) on delete cascade,
  item_key     text not null,
  item_name    text,
  foreign_name text,
  barcode      text,
  sort_group   text,
  model        text,
  color        text,
  size         text,
  stop_buying  text,
  show_in_app  text,
  defective    text,
  primary key (import_id, item_key)
);

create table if not exists public.user_feature_grants (
  user_id     uuid not null references public.authorized_users (id) on delete cascade,
  feature_key text not null check (feature_key in ('inventory.count')),
  granted_by  text,
  granted_at  timestamptz not null default now(),
  primary key (user_id, feature_key)
);
comment on table public.user_feature_grants is
  'הרשאה אישית נוספת על התפקיד (למשל סופר מלאי למי שתפקידו whatsapp). רק admin נותן או מסיר. כרגע נבדקת רק ב-inventory_gateway';

alter table public.inventory_settings      enable row level security;
alter table public.inventory_items         enable row level security;
alter table public.inventory_barcode_links enable row level security;
alter table public.inventory_counts        enable row level security;
alter table public.inventory_count_zones   enable row level security;
alter table public.inventory_count_lines   enable row level security;
alter table public.inventory_unknown_notes enable row level security;
alter table public.inventory_imports       enable row level security;
alter table public.inventory_import_rows   enable row level security;
alter table public.user_feature_grants     enable row level security;

-- ---------------------------------------------------------------- helpers

create or replace function public.inventory_actor_name(p_phone text)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select name from authorized_users where phone = p_phone limit 1
$$;

create or replace function public.inventory_bump_version()
returns void language sql security definer set search_path = public, pg_temp as $$
  update inventory_settings set value = (value::bigint + 1)::text, updated_at = now() where key = 'catalog_version'
$$;

/** Item status from the Hashavshevet name and sort group, in the order the owner decided. */
create or replace function public.inventory_compute_status(p_name text, p_sort_group text, out status text, out reason text)
language plpgsql immutable set search_path = public, pg_temp as $$
begin
  if coalesce(btrim(p_name), '') = '' then
    status := 'inactive'; reason := 'שם ריק';
  elsif p_name like '%מבוטל%' then
    status := 'inactive'; reason := 'כתוב "מבוטל" בשם';
  elsif p_name like '%לא פעיל%' then
    status := 'inactive'; reason := 'כתוב "לא פעיל" בשם';
  elsif btrim(coalesce(p_sort_group, '')) = '9999' then
    status := 'review'; reason := 'קוד מיון 9999';
  else
    status := 'active'; reason := null;
  end if;
end $$;

create or replace function public.inventory_txt(p jsonb, k text, maxlen int default 200)
returns text language sql immutable set search_path = public, pg_temp as $$
  select left(nullif(btrim(p->>k), ''), maxlen)
$$;

/** Quantity from a payload: >= 0, at most 3 decimals. Raises in Hebrew otherwise. */
create or replace function public.inventory_qty(p jsonb, k text)
returns numeric language plpgsql immutable set search_path = public, pg_temp as $$
declare v numeric;
begin
  begin
    v := (p->>k)::numeric;
  exception when others then
    raise exception 'כמות לא תקינה';
  end;
  if v is null or v < 0 then raise exception 'כמות חייבת להיות 0 ומעלה'; end if;
  if v <> round(v, 3) then raise exception 'עד 3 ספרות אחרי הנקודה'; end if;
  if v >= 1000000000 then raise exception 'כמות גדולה מדי'; end if;
  return v;
end $$;

/** Locks the count row and checks it accepts writes. */
create or replace function public.inventory_open_count(p_count uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_status text;
begin
  select status into v_status from inventory_counts where id = p_count for share;
  if v_status is null then raise exception 'הספירה לא נמצאה'; end if;
  if v_status <> 'open' then raise exception 'הספירה סגורה. אי אפשר לרשום בה'; end if;
end $$;

/**
 * Sets the total of one product (or one unknown barcode) in a zone: voids the
 * valid lines and writes one 'set' line with the new quantity, in the calling
 * transaction. p_owner = a phone limits it to that counter's lines; null = all.
 */
create or replace function public.inventory_set_total(
  p_id uuid, p_count uuid, p_zone text, p_item text, p_barcode text, p_qty numeric,
  p_phone text, p_owner text, p_device_at timestamptz)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n int;
begin
  update inventory_count_lines set voided_at = now(), voided_by = p_phone, void_reason = 'replaced'
   where count_id = p_count and zone = p_zone and voided_at is null
     and (p_owner is null or created_by = p_owner)
     and (case when p_item is null then item_key is null and scanned_barcode = p_barcode else item_key = p_item end);
  get diagnostics v_n = row_count;
  insert into inventory_count_lines (id, count_id, zone, item_key, scanned_barcode, quantity, quantity_edited,
                                     entry_kind, device_at, created_by)
  values (p_id, p_count, p_zone, p_item, p_barcode, p_qty, true, 'set', p_device_at, p_phone);
  return v_n;
end $$;

/** One queued operation from a device. Raises on a rejected op; the caller turns that into a per-op error. */
create or replace function public.inventory_apply_op(p_op jsonb, p_phone text, p_manage boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_kind text := p_op->>'op';
  v_id uuid; v_count uuid; v_zone text; v_item text; v_bc text; v_at timestamptz; v_line record; v_qty numeric;
begin
  if v_kind in ('scan', 'set') then
    v_id := (p_op->>'id')::uuid;
    if v_id is null then raise exception 'חסר מזהה שורה'; end if;
    -- A resend of a line the server already has is a no-op, even if the count was closed since.
    if exists (select 1 from inventory_count_lines where id = v_id) then
      return jsonb_build_object('ok', true, 'dup', true);
    end if;
  end if;
  if v_kind in ('scan', 'set', 'note', 'claim') then
    v_count := (p_op->>'count_id')::uuid;
    perform inventory_open_count(v_count);
  end if;
  if v_kind in ('scan', 'set', 'claim') then
    v_zone := inventory_txt(p_op, 'zone', 20);
    if v_zone is null then raise exception 'חסר אזור'; end if;
  end if;
  if v_kind in ('scan', 'set') then
    v_item := inventory_txt(p_op, 'item_key', 64);
    v_bc := inventory_txt(p_op, 'barcode', 64);
    if v_bc is null then raise exception 'אי אפשר לרשום שורה בלי ברקוד'; end if;
    if v_item is not null and not exists (select 1 from inventory_items where item_key = v_item) then
      raise exception 'הפריט לא קיים בקטלוג';
    end if;
    begin
      v_at := (p_op->>'at')::timestamptz;
    exception when others then
      v_at := null;
    end;
  end if;

  if v_kind = 'scan' then
    insert into inventory_count_lines (id, count_id, zone, item_key, scanned_barcode, quantity, entry_kind, device_at, created_by)
    values (v_id, v_count, v_zone, v_item, v_bc, 1, 'scan', v_at, p_phone);
    return jsonb_build_object('ok', true);

  elsif v_kind = 'set' then
    v_qty := inventory_qty(p_op, 'quantity');
    perform inventory_set_total(v_id, v_count, v_zone, v_item, v_bc, v_qty, p_phone, p_phone, v_at);
    return jsonb_build_object('ok', true);

  elsif v_kind = 'void' then
    select l.*, c.status as count_status into v_line
      from inventory_count_lines l join inventory_counts c on c.id = l.count_id
     where l.id = (p_op->>'line_id')::uuid;
    if v_line.id is null then raise exception 'השורה לא נמצאה'; end if;
    if v_line.count_status <> 'open' then raise exception 'הספירה סגורה. אי אפשר לרשום בה'; end if;
    if not p_manage and v_line.created_by <> p_phone then raise exception 'אפשר לבטל רק שורות שלך'; end if;
    update inventory_count_lines set voided_at = now(), voided_by = p_phone,
           void_reason = case when p_op->>'reason' = 'deleted' then 'deleted' else 'undo' end
     where id = v_line.id and voided_at is null;
    return jsonb_build_object('ok', true);

  elsif v_kind = 'note' then
    v_bc := inventory_txt(p_op, 'barcode', 64);
    if v_bc is null then raise exception 'חסר ברקוד'; end if;
    if inventory_txt(p_op, 'note', 500) is null then
      delete from inventory_unknown_notes where count_id = v_count and barcode = v_bc;
    else
      insert into inventory_unknown_notes (count_id, barcode, note, updated_by)
      values (v_count, v_bc, inventory_txt(p_op, 'note', 500), p_phone)
      on conflict (count_id, barcode) do update set note = excluded.note, updated_by = excluded.updated_by, updated_at = now();
    end if;
    return jsonb_build_object('ok', true);

  elsif v_kind = 'claim' then
    -- Queued while offline: claim only if nobody has; no conflict prompt is possible here.
    insert into inventory_count_zones (count_id, zone, status, claimed_by, claimed_at)
    values (v_count, v_zone, 'active', p_phone, now())
    on conflict (count_id, zone) do nothing;
    return jsonb_build_object('ok', true);
  end if;

  raise exception 'פעולה לא מוכרת בתור';
end $$;

-- ---------------------------------------------------------------- api

create or replace function public.inventory_api(
  p_action text, p_payload jsonb, p_phone text, p_role text, p_user_id uuid,
  p_admin boolean, p_can_count boolean, p_can_manage boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_count uuid; v_zone text; v_item text; v_bc text; v_qty numeric; v_n int; v_id uuid;
  v_row record; v_res jsonb; v_op jsonb; v_results jsonb := '[]'::jsonb; v_limit int;
  v_imp record; v_received int; v_dup int;
begin
  -- ============================================================ any user
  if p_action = 'me' then
    return jsonb_build_object('ok', true, 'data', jsonb_build_object(
      'name', inventory_actor_name(p_phone), 'role', p_role, 'is_admin', p_admin,
      'can_count', p_can_count or p_can_manage, 'can_manage', p_can_manage));

  -- ============================================================ inventory.count
  elsif p_action = 'counts_list' then
    return jsonb_build_object('ok', true, 'data', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'count_date', c.count_date, 'warehouse', c.warehouse, 'status', c.status, 'note', c.note,
        'created_at', c.created_at, 'created_by_name', inventory_actor_name(c.created_by),
        'closed_at', c.closed_at, 'closed_by_name', inventory_actor_name(c.closed_by), 'exported_at', c.exported_at,
        'lines', (select count(*) from inventory_count_lines l where l.count_id = c.id and l.voided_at is null),
        'my_lines', (select count(*) from inventory_count_lines l where l.count_id = c.id and l.voided_at is null and l.created_by = p_phone),
        'zones_active', (select count(*) from inventory_count_zones z where z.count_id = c.id and z.status = 'active'),
        'zones_done', (select count(*) from inventory_count_zones z where z.count_id = c.id and z.status = 'done'))
        order by c.count_date desc, c.created_at desc)
      from inventory_counts c
      where p_can_manage or c.status = 'open'), '[]'::jsonb));

  elsif p_action = 'items_version' then
    return jsonb_build_object('ok', true, 'data', jsonb_build_object(
      'version', (select value from inventory_settings where key = 'catalog_version'),
      'items', (select count(*) from inventory_items),
      'links', coalesce((select jsonb_agg(jsonb_build_array(barcode, item_key)) from inventory_barcode_links), '[]'::jsonb)));

  elsif p_action = 'items_page' then
    v_limit := least(greatest(coalesce((p->>'limit')::int, 5000), 1), 5000);
    select coalesce(jsonb_agg(jsonb_build_array(
             i.item_key, coalesce(i.custom_name, i.item_name), i.barcode, i.color, i.size,
             coalesce(i.status_override, i.item_status),
             case when i.custom_name is not null then i.item_name end, i.model) order by i.item_key), '[]'::jsonb),
           max(i.item_key), count(*)
      into v_res, v_item, v_n
      from (select * from inventory_items where p->>'after' is null or item_key > p->>'after'
            order by item_key limit v_limit) i;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object(
      'items', v_res, 'next', case when v_n = v_limit then v_item end));

  elsif p_action = 'lines_push' then
    if jsonb_typeof(p->'ops') <> 'array' then raise exception 'חסרה רשימת פעולות'; end if;
    if jsonb_array_length(p->'ops') > 500 then raise exception 'יותר מדי פעולות בבת אחת'; end if;
    for v_op in select value from jsonb_array_elements(p->'ops') loop
      begin
        v_res := inventory_apply_op(v_op, p_phone, p_can_manage);
      exception when others then
        v_res := jsonb_build_object('ok', false, 'error', sqlerrm);
      end;
      v_results := v_results || jsonb_build_array(v_res || jsonb_build_object('uid', v_op->>'uid'));
    end loop;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('results', v_results));

  elsif p_action = 'lines_list' then
    v_count := (p->>'count_id')::uuid;
    if not exists (select 1 from inventory_counts where id = v_count and (p_can_manage or status = 'open')) then
      raise exception 'הספירה לא נמצאה או סגורה';
    end if;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object(
      'count', (select jsonb_build_object('id', id, 'count_date', count_date, 'warehouse', warehouse, 'status', status, 'note', note)
                  from inventory_counts where id = v_count),
      'mine', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', l.id, 'zone', l.zone, 'item_key', l.item_key, 'barcode', l.scanned_barcode, 'quantity', l.quantity,
          'kind', l.entry_kind, 'edited', l.quantity_edited, 'at', coalesce(l.device_at, l.created_at)) order by l.created_at)
        from inventory_count_lines l
        where l.count_id = v_count and l.created_by = p_phone and l.voided_at is null), '[]'::jsonb),
      -- Ids of my lines the server has voided, so a queued op whose answer was lost does not come back.
      'voided_ids', coalesce((select jsonb_agg(id) from inventory_count_lines
                               where count_id = v_count and created_by = p_phone and voided_at is not null), '[]'::jsonb),
      -- Scans replaced by a correction still count as scans on the row.
      'mine_replaced', coalesce((
        select jsonb_agg(jsonb_build_object('zone', zone, 'item_key', item_key, 'barcode', scanned_barcode, 'scans', n))
        from (select zone, item_key, case when item_key is null then scanned_barcode end as scanned_barcode, count(*) as n
                from inventory_count_lines
               where count_id = v_count and created_by = p_phone and entry_kind = 'scan' and void_reason = 'replaced'
               group by 1, 2, 3) r), '[]'::jsonb),
      'elsewhere', coalesce((
        select jsonb_agg(jsonb_build_object('zone', zone, 'item_key', item_key, 'barcode', bc, 'quantity', q))
        from (select zone, item_key, case when item_key is null then scanned_barcode end as bc, sum(quantity) as q
                from inventory_count_lines
               where count_id = v_count and voided_at is null and created_by <> p_phone
               group by 1, 2, 3) e), '[]'::jsonb),
      'notes', coalesce((select jsonb_agg(jsonb_build_object('barcode', barcode, 'note', note))
                           from inventory_unknown_notes where count_id = v_count), '[]'::jsonb),
      'zones', coalesce((select jsonb_agg(jsonb_build_object('zone', zone, 'status', status,
                           'claimed_by_name', inventory_actor_name(claimed_by), 'mine', claimed_by = p_phone) order by zone)
                           from inventory_count_zones where count_id = v_count), '[]'::jsonb)));

  elsif p_action = 'line_void' then
    v_res := inventory_apply_op(jsonb_build_object('op', 'void', 'line_id', p->>'line_id', 'reason', p->>'reason'), p_phone, p_can_manage);
    return jsonb_build_object('ok', true, 'data', v_res);

  elsif p_action = 'zone_claim' then
    v_count := (p->>'count_id')::uuid;
    v_zone := inventory_txt(p, 'zone', 20);
    if v_zone is null then raise exception 'חסר אזור'; end if;
    perform inventory_open_count(v_count);
    select * into v_row from inventory_count_zones where count_id = v_count and zone = v_zone for update;
    if v_row.zone is null then
      insert into inventory_count_zones (count_id, zone, status, claimed_by, claimed_at) values (v_count, v_zone, 'active', p_phone, now());
      return jsonb_build_object('ok', true, 'data', jsonb_build_object('status', 'claimed'));
    end if;
    if v_row.claimed_by = p_phone and v_row.status = 'active' then
      return jsonb_build_object('ok', true, 'data', jsonb_build_object('status', 'mine'));
    end if;
    if coalesce((p->>'force')::boolean, false) is not true then
      return jsonb_build_object('ok', true, 'data', jsonb_build_object(
        'status', 'conflict', 'zone_status', v_row.status,
        'claimed_by_name', inventory_actor_name(v_row.claimed_by), 'claimed_at', v_row.claimed_at, 'done_at', v_row.done_at));
    end if;
    -- Explicitly confirmed. A finished zone goes back to "in count" under this counter;
    -- a zone someone else is counting stays theirs (both count, quantities add up).
    if v_row.status = 'done' then
      update inventory_count_zones set status = 'active', claimed_by = p_phone, claimed_at = now(), done_at = null
       where count_id = v_count and zone = v_zone;
    end if;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('status', 'joined'));

  elsif p_action = 'zone_done' then
    v_count := (p->>'count_id')::uuid;
    v_zone := inventory_txt(p, 'zone', 20);
    perform inventory_open_count(v_count);
    insert into inventory_count_zones (count_id, zone, status, claimed_by, claimed_at, done_at)
    values (v_count, v_zone, 'done', p_phone, now(), now())
    on conflict (count_id, zone) do update set status = 'done', done_at = now();
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('zone', v_zone));

  -- ============================================================ inventory.manage
  elsif p_action = 'count_create' then
    insert into inventory_counts (count_date, warehouse, note, created_by)
    values (coalesce((p->>'count_date')::date, (now() at time zone 'Asia/Jerusalem')::date),
            coalesce((p->>'warehouse')::int, 1), inventory_txt(p, 'note', 500), p_phone)
    returning id into v_id;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('id', v_id));

  elsif p_action = 'count_close' then
    update inventory_counts set status = 'closed', closed_by = p_phone, closed_at = now()
     where id = (p->>'count_id')::uuid and status = 'open';
    get diagnostics v_n = row_count;
    if v_n = 0 then raise exception 'רק ספירה פתוחה אפשר לסגור'; end if;
    return jsonb_build_object('ok', true, 'data', null);

  elsif p_action = 'count_reopen' then
    update inventory_counts set status = 'open', closed_by = null, closed_at = null
     where id = (p->>'count_id')::uuid and status = 'closed';
    get diagnostics v_n = row_count;
    if v_n = 0 then raise exception 'רק ספירה סגורה אפשר לפתוח מחדש'; end if;
    return jsonb_build_object('ok', true, 'data', null);

  elsif p_action = 'zone_release' then
    v_count := (p->>'count_id')::uuid;
    perform inventory_open_count(v_count);
    delete from inventory_count_zones where count_id = v_count and zone = inventory_txt(p, 'zone', 20);
    return jsonb_build_object('ok', true, 'data', null);

  elsif p_action = 'zone_item_set' then
    -- Manager correction of one product (or unknown barcode) in a zone, across all counters.
    -- quantity null = delete (void every valid line).
    v_count := (p->>'count_id')::uuid;
    v_zone := inventory_txt(p, 'zone', 20);
    v_item := inventory_txt(p, 'item_key', 64);
    v_bc := inventory_txt(p, 'barcode', 64);
    perform inventory_open_count(v_count);
    if v_item is null and v_bc is null then raise exception 'חסר פריט או ברקוד'; end if;
    if p->'quantity' is null or jsonb_typeof(p->'quantity') = 'null' then
      update inventory_count_lines set voided_at = now(), voided_by = p_phone, void_reason = 'deleted'
       where count_id = v_count and zone = v_zone and voided_at is null
         and (case when v_item is null then item_key is null and scanned_barcode = v_bc else item_key = v_item end);
      get diagnostics v_n = row_count;
    else
      v_qty := inventory_qty(p, 'quantity');
      if v_bc is null then
        select coalesce(max(scanned_barcode), v_item) into v_bc from inventory_count_lines
         where count_id = v_count and zone = v_zone and item_key = v_item;
      end if;
      v_n := inventory_set_total(gen_random_uuid(), v_count, v_zone, v_item, v_bc, v_qty, p_phone, null, null);
    end if;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('voided', v_n));

  elsif p_action = 'line_assign_item' then
    v_bc := inventory_txt(p, 'barcode', 64);
    v_item := inventory_txt(p, 'item_key', 64);
    if v_bc is null or v_item is null then raise exception 'חסר ברקוד או פריט'; end if;
    if not exists (select 1 from inventory_items where item_key = v_item) then raise exception 'הפריט לא קיים בקטלוג'; end if;
    insert into inventory_barcode_links (barcode, item_key, created_by) values (v_bc, v_item, p_phone)
    on conflict (barcode) do update set item_key = excluded.item_key, created_by = excluded.created_by, created_at = now();
    -- Unknown lines of this barcode in open counts: void and write the same line with the item (history kept).
    with old as (
      update inventory_count_lines l set voided_at = now(), voided_by = p_phone, void_reason = 'assigned'
        from inventory_counts c
       where c.id = l.count_id and c.status = 'open'
         and l.item_key is null and l.scanned_barcode = v_bc and l.voided_at is null
      returning l.*
    )
    insert into inventory_count_lines (id, count_id, zone, item_key, scanned_barcode, quantity, quantity_edited,
                                       entry_kind, replaces, device_at, created_by, created_at)
    select gen_random_uuid(), count_id, zone, v_item, scanned_barcode, quantity, quantity_edited,
           case when entry_kind = 'set' then 'set' else 'assign' end, id, device_at, created_by, created_at
      from old;
    get diagnostics v_n = row_count;
    perform inventory_bump_version();
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('relinked_lines', v_n));

  elsif p_action = 'link_remove' then
    delete from inventory_barcode_links where barcode = inventory_txt(p, 'barcode', 64);
    perform inventory_bump_version();
    return jsonb_build_object('ok', true, 'data', null);

  elsif p_action = 'count_summary' or p_action = 'export_data' then
    v_count := (p->>'count_id')::uuid;
    if not exists (select 1 from inventory_counts where id = v_count) then raise exception 'הספירה לא נמצאה'; end if;
    if p_action = 'export_data' then
      update inventory_counts set exported_at = now() where id = v_count;
    end if;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object(
      'count', (select jsonb_build_object('id', id, 'count_date', count_date, 'warehouse', warehouse, 'status', status,
                         'note', note, 'closed_at', closed_at, 'exported_at', exported_at)
                  from inventory_counts where id = v_count),
      -- One row per product (or unknown barcode) per zone.
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
          'zone', g.zone, 'item_key', g.item_key, 'barcode', g.bc, 'quantity', g.q, 'scans', g.scans,
          'edited', g.edited, 'counters', g.counters, 'last_at', g.last_at,
          'item_name', i.item_name, 'custom_name', i.custom_name, 'color', i.color, 'size', i.size,
          'status', coalesce(i.status_override, i.item_status), 'item_barcode', i.barcode,
          'note', n.note) order by g.zone, coalesce(i.custom_name, i.item_name), g.bc)
        from (select l.zone, l.item_key, case when l.item_key is null then l.scanned_barcode end as bc,
                     coalesce(sum(l.quantity) filter (where l.voided_at is null), 0) as q,
                     count(*) filter (where l.entry_kind in ('scan', 'assign') and (l.voided_at is null or l.void_reason in ('replaced', 'assigned'))) as scans,
                     bool_or(l.entry_kind = 'set' and l.voided_at is null) as edited,
                     jsonb_agg(distinct inventory_actor_name(l.created_by)) filter (where l.voided_at is null) as counters,
                     max(coalesce(l.device_at, l.created_at)) as last_at
                from inventory_count_lines l
               where l.count_id = v_count
               group by 1, 2, 3
              having count(*) filter (where l.voided_at is null) > 0) g
        left join inventory_items i on i.item_key = g.item_key
        left join inventory_unknown_notes n on n.count_id = v_count and g.item_key is null and n.barcode = g.bc), '[]'::jsonb),
      'zones', coalesce((
        select jsonb_agg(jsonb_build_object('zone', z.zone, 'status', z.status, 'claimed_by_name', inventory_actor_name(z.claimed_by),
                         'claimed_at', z.claimed_at, 'done_at', z.done_at) order by z.zone)
        from inventory_count_zones z where z.count_id = v_count), '[]'::jsonb),
      'active_without_barcode', (select count(*) from inventory_items
                                  where coalesce(status_override, item_status) = 'active' and coalesce(btrim(barcode), '') = '')));

  elsif p_action = 'items_search' then
    v_limit := least(greatest(coalesce((p->>'limit')::int, 100), 1), 300);
    return jsonb_build_object('ok', true, 'data', coalesce((
      select jsonb_agg(to_jsonb(r))
      from (select i.item_key, i.item_name, i.custom_name, i.barcode, i.model, i.color, i.size, i.sort_group,
                   i.item_status, i.status_override, coalesce(i.status_override, i.item_status) as status, i.status_reason,
                   inventory_actor_name(i.edited_by) as edited_by_name, i.edited_at,
                   exists (select 1 from inventory_count_lines l where l.item_key = i.item_key and l.voided_at is null) as scanned
              from inventory_items i
             where (case coalesce(p->>'status', 'nonactive')
                      when 'nonactive' then i.item_status <> 'active' or coalesce(i.status_override, 'active') <> 'active'
                      when 'all' then true
                      else coalesce(i.status_override, i.item_status) = p->>'status' end)
               and (inventory_txt(p, 'q') is null or
                    concat_ws(' ', i.item_key, i.item_name, i.custom_name, i.barcode, i.model, i.color, i.size)
                      ilike '%' || replace(replace(inventory_txt(p, 'q'), '%', ''), '_', '') || '%')
             order by scanned desc, i.item_key
             limit v_limit offset greatest(coalesce((p->>'offset')::int, 0), 0)) r), '[]'::jsonb));

  elsif p_action = 'item_edit' then
    v_item := inventory_txt(p, 'item_key', 64);
    if p ? 'status_override' and p->>'status_override' is not null
       and p->>'status_override' not in ('active', 'review', 'inactive') then
      raise exception 'מצב לא מוכר';
    end if;
    update inventory_items set
      custom_name = case when p ? 'custom_name' then inventory_txt(p, 'custom_name', 200) else custom_name end,
      status_override = case when p ? 'status_override' then nullif(p->>'status_override', '') else status_override end,
      edited_by = p_phone, edited_at = now()
     where item_key = v_item;
    get diagnostics v_n = row_count;
    if v_n = 0 then raise exception 'הפריט לא נמצא'; end if;
    perform inventory_bump_version();
    return jsonb_build_object('ok', true, 'data', null);

  elsif p_action = 'items_import' then
    if p->>'step' = 'begin' then
      insert into inventory_imports (started_by, file_name, expected_rows)
      values (p_phone, inventory_txt(p, 'file_name', 200), (p->>'expected_rows')::int)
      returning id into v_id;
      return jsonb_build_object('ok', true, 'data', jsonb_build_object('import_id', v_id));
    end if;

    select * into v_imp from inventory_imports where id = (p->>'import_id')::uuid for update;
    if v_imp.id is null then raise exception 'הייבוא לא נמצא'; end if;
    if v_imp.status <> 'staging' then raise exception 'הייבוא כבר הסתיים'; end if;

    if p->>'step' = 'chunk' then
      if jsonb_typeof(p->'rows') <> 'array' or jsonb_array_length(p->'rows') > 2000 then
        raise exception 'מנה לא תקינה';
      end if;
      if exists (select 1 from jsonb_array_elements(p->'rows') r where jsonb_array_length(r.value) <> 11) then
        raise exception 'בכל שורה צריכות להיות 11 עמודות';
      end if;
      insert into inventory_import_rows (import_id, item_key, item_name, foreign_name, barcode, sort_group, model,
                                         color, size, stop_buying, show_in_app, defective)
      select v_imp.id, k, max(c1), max(c2), max(c3), max(c4), max(c5), max(c6), max(c7), max(c8), max(c9), max(c10)
        from (select left(nullif(btrim(r->>0), ''), 64) as k, nullif(btrim(r->>1), '') as c1, nullif(btrim(r->>2), '') as c2,
                     nullif(btrim(r->>3), '') as c3, nullif(btrim(r->>4), '') as c4, nullif(btrim(r->>5), '') as c5,
                     nullif(btrim(r->>6), '') as c6, nullif(btrim(r->>7), '') as c7, nullif(btrim(r->>8), '') as c8,
                     nullif(btrim(r->>9), '') as c9, nullif(btrim(r->>10), '') as c10
                from jsonb_array_elements(p->'rows') as t(r)) s
       where k is not null
       group by k
      on conflict (import_id, item_key) do update set
        item_name = excluded.item_name, foreign_name = excluded.foreign_name, barcode = excluded.barcode,
        sort_group = excluded.sort_group, model = excluded.model, color = excluded.color, size = excluded.size,
        stop_buying = excluded.stop_buying, show_in_app = excluded.show_in_app, defective = excluded.defective;
      update inventory_imports set received_rows = received_rows + jsonb_array_length(p->'rows') where id = v_imp.id
      returning received_rows into v_received;
      return jsonb_build_object('ok', true, 'data', jsonb_build_object('received_rows', v_received));

    elsif p->>'step' in ('summary', 'commit') then
      select count(*) into v_n from inventory_import_rows where import_id = v_imp.id;
      v_dup := v_imp.received_rows - v_n;
      select jsonb_build_object(
        'expected_rows', v_imp.expected_rows, 'received_rows', v_imp.received_rows, 'distinct_items', v_n,
        'duplicate_rows', v_dup, 'complete', v_imp.received_rows = v_imp.expected_rows,
        'active', count(*) filter (where (s).status = 'active'),
        'active_with_barcode', count(*) filter (where (s).status = 'active' and r.barcode is not null),
        'active_without_barcode', count(*) filter (where (s).status = 'active' and r.barcode is null),
        'review', count(*) filter (where (s).status = 'review'),
        'inactive', count(*) filter (where (s).status = 'inactive'),
        'new_items', count(*) filter (where i.item_key is null),
        'kept_custom_name', count(*) filter (where i.custom_name is not null),
        'kept_status_override', count(*) filter (where i.status_override is not null),
        'missing_to_inactivate', (select count(*) from inventory_items x
                                   where x.item_status <> 'inactive'
                                     and not exists (select 1 from inventory_import_rows y where y.import_id = v_imp.id and y.item_key = x.item_key)),
        'note', 'duplicate_rows = שורות כפולות או בלי מפתח')
        into v_res
        from (select r.*, inventory_compute_status(r.item_name, r.sort_group) as s
                from inventory_import_rows r where r.import_id = v_imp.id) r
        left join inventory_items i on i.item_key = r.item_key;

      if p->>'step' = 'summary' then
        return jsonb_build_object('ok', true, 'data', v_res);
      end if;

      if v_imp.received_rows <> v_imp.expected_rows then
        raise exception 'הייבוא לא הושלם: התקבלו % מתוך % שורות. אף פריט לא סומן כלא פעיל', v_imp.received_rows, v_imp.expected_rows;
      end if;
      insert into inventory_items as t (item_key, item_name, foreign_name, barcode, sort_group, model, color, size,
                                        stop_buying, show_in_app, defective, item_status, status_reason, imported_at, last_import_id)
      select r.item_key, r.item_name, r.foreign_name, r.barcode, r.sort_group, r.model, r.color, r.size,
             r.stop_buying, r.show_in_app, r.defective, (s).status, (s).reason, now(), v_imp.id
        from (select r.*, inventory_compute_status(r.item_name, r.sort_group) as s
                from inventory_import_rows r where r.import_id = v_imp.id) r
      on conflict (item_key) do update set
        item_name = excluded.item_name, foreign_name = excluded.foreign_name, barcode = excluded.barcode,
        sort_group = excluded.sort_group, model = excluded.model, color = excluded.color, size = excluded.size,
        stop_buying = excluded.stop_buying, show_in_app = excluded.show_in_app, defective = excluded.defective,
        item_status = excluded.item_status, status_reason = excluded.status_reason,
        imported_at = excluded.imported_at, last_import_id = excluded.last_import_id;
        -- custom_name, status_override, edited_* are never touched by an import.
      update inventory_items set item_status = 'inactive', status_reason = 'חסר בקובץ הייבוא האחרון'
       where last_import_id is distinct from v_imp.id and item_status <> 'inactive';
      update inventory_imports set status = 'committed', committed_at = now(), summary = v_res where id = v_imp.id;
      delete from inventory_import_rows where import_id = v_imp.id;
      perform inventory_bump_version();
      return jsonb_build_object('ok', true, 'data', v_res);

    elsif p->>'step' = 'abandon' then
      update inventory_imports set status = 'abandoned' where id = v_imp.id;
      delete from inventory_import_rows where import_id = v_imp.id;
      return jsonb_build_object('ok', true, 'data', null);
    end if;
    raise exception 'שלב ייבוא לא מוכר';

  -- ============================================================ admin
  elsif p_action = 'user_grants_list' then
    return jsonb_build_object('ok', true, 'data', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', user_id, 'feature_key', feature_key,
                       'granted_by_name', inventory_actor_name(granted_by), 'granted_at', granted_at))
      from user_feature_grants), '[]'::jsonb));

  elsif p_action = 'user_grant_set' then
    v_id := (p->>'user_id')::uuid;
    select id, name into v_row from authorized_users where id = v_id;
    if v_row.id is null then raise exception 'המשתמש לא נמצא'; end if;
    if coalesce(p->>'feature_key', '') <> 'inventory.count' then raise exception 'אפשר לתת כך רק הרשאת סופר מלאי'; end if;
    if coalesce((p->>'enabled')::boolean, false) then
      insert into user_feature_grants (user_id, feature_key, granted_by) values (v_id, 'inventory.count', p_phone)
      on conflict do nothing;
    else
      delete from user_feature_grants where user_id = v_id and feature_key = 'inventory.count';
    end if;
    insert into broadcast_activity_log (actor_phone, actor_role, action, entity_type, entity_id, entity_label, details)
    values (p_phone, p_role, case when (p->>'enabled')::boolean then 'grant_user_permission' else 'revoke_user_permission' end,
            'user_permission', v_id::text, v_row.name || ':inventory.count',
            jsonb_build_object('user_id', v_id, 'feature_key', 'inventory.count', 'enabled', coalesce((p->>'enabled')::boolean, false)));
    return jsonb_build_object('ok', true, 'data', null);
  end if;

  raise exception 'פעולה לא מוכרת';
exception
  when raise_exception then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
  when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
    return jsonb_build_object('ok', false, 'error', 'ערך לא תקין בבקשה');
  when foreign_key_violation then
    return jsonb_build_object('ok', false, 'error', 'פריט או ספירה לא קיימים');
end $$;

/** Entry point called by n8n: session, active user, permission check, then inventory_api. */
create or replace function public.inventory_gateway(p_session_token text, p_action text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_phone text; v_role text; v_user uuid; v_key text; v_admin boolean; v_count boolean; v_manage boolean; v_res jsonb;
begin
  if coalesce(p_session_token, '') = '' then
    return jsonb_build_object('http_status', 401, 'body', jsonb_build_object('ok', false, 'error', 'הסשן פג תוקף'));
  end if;
  -- The current role and the active flag come from authorized_users on every call,
  -- so a deactivated user or a changed role takes effect immediately.
  select u.phone, u.role, u.id into v_phone, v_role, v_user
    from dashboard_sessions s join authorized_users u on u.phone = s.phone
   where s.session_token = p_session_token and s.expires_at > now() and u.active is true
   limit 1;
  if v_phone is null then
    return jsonb_build_object('http_status', 401, 'body', jsonb_build_object('ok', false, 'error', 'הסשן פג תוקף'));
  end if;
  v_admin := v_role = 'admin';
  v_count := v_admin
    or exists (select 1 from role_permissions where role = v_role and feature_key = 'inventory.count')
    or exists (select 1 from user_feature_grants where user_id = v_user and feature_key = 'inventory.count');
  v_manage := v_admin or exists (select 1 from role_permissions where role = v_role and feature_key = 'inventory.manage');
  v_key := case
    when p_action in ('me') then 'any'
    when p_action in ('counts_list', 'items_page', 'items_version', 'lines_push', 'lines_list', 'line_void',
                      'zone_claim', 'zone_done') then 'inventory.count'
    when p_action in ('count_create', 'count_close', 'count_reopen', 'zone_release', 'zone_item_set',
                      'line_assign_item', 'link_remove', 'items_import', 'item_edit', 'items_search',
                      'count_summary', 'export_data') then 'inventory.manage'
    when p_action in ('user_grants_list', 'user_grant_set') then 'admin'
    else null end;
  if v_key is null then
    return jsonb_build_object('http_status', 400, 'body', jsonb_build_object('ok', false, 'error', 'פעולה לא מוכרת'));
  end if;
  if (v_key = 'admin' and not v_admin)
     or (v_key = 'inventory.manage' and not v_manage)
     or (v_key = 'inventory.count' and not (v_count or v_manage)) then
    return jsonb_build_object('http_status', 403, 'body', jsonb_build_object('ok', false, 'error', 'אין הרשאה לפעולה זו'));
  end if;
  v_res := inventory_api(p_action, coalesce(p_payload, '{}'::jsonb), v_phone, v_role, v_user, v_admin, v_count, v_manage);
  return jsonb_build_object('http_status', case when (v_res->>'ok')::boolean then 200 else 400 end, 'body', v_res);
end $$;

-- Only n8n (service_role) may call these.
do $$
declare f text;
begin
  foreach f in array array[
    'inventory_actor_name(text)', 'inventory_bump_version()', 'inventory_compute_status(text,text)',
    'inventory_txt(jsonb,text,integer)', 'inventory_qty(jsonb,text)', 'inventory_open_count(uuid)',
    'inventory_set_total(uuid,uuid,text,text,text,numeric,text,text,timestamptz)',
    'inventory_apply_op(jsonb,text,boolean)',
    'inventory_api(text,jsonb,text,text,uuid,boolean,boolean,boolean)', 'inventory_gateway(text,text,jsonb)']
  loop
    execute format('revoke all on function public.%s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function public.%s from anon, authenticated', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function public.%s to service_role', f);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- permissions
-- New role "סופר מלאי": scanning only. Nothing else is granted to it.
insert into public.role_permissions (role, feature_key) values ('counter', 'inventory.count')
on conflict do nothing;
