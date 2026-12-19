-- =====================================================================
-- מודול תפירות — שלב 1
-- הזמנות תפירה, שורות, חישוב בד, סטטוסים, שיבוץ למתפרה, מסירות ואריזות,
-- תאריך יעד בימי עסקים.
--
-- Same shape as the fleet / product-files modules:
--   * tables are RLS-on with no policies (service_role only)
--   * all logic is in sewing_gateway (session + permission) -> sewing_api
--   * n8n "Dashboard API — Sewing" only forwards the webhook body to
--     sewing_gateway and returns {http_status, body}
--
-- Feature keys: sewing.view, sewing.edit. Numbering / capacity settings are
-- admin-only. cutting_office gets sewing.view + sewing.edit below.
-- Nothing here touches existing tables except two INSERTs into
-- role_permissions.
-- =====================================================================

-- ---------------------------------------------------------------- tables

create table if not exists public.sewing_settings (
  key         text primary key,
  value       text not null,
  description text,
  updated_at  timestamptz not null default now(),
  updated_by  text
);
comment on table public.sewing_settings is 'הגדרות מודול תפירות (מספור הזמנות, ימי תפירה, קיבולת מפעל). נערך ע"י admin בלבד';

insert into public.sewing_settings (key, value, description) values
  ('order_year_digit',          'auto', 'ספרת השנה משמאל למספר ההזמנה. auto = הספרה האחרונה של שנת ההזמנה (2027 = 7, 2028 = 8). אפשר לקבוע ספרה קבועה'),
  ('order_next_seq',            '7020', 'המספר הרץ הבא (ממשיך את הפנקס, לא מתחיל מחדש בתחילת שנה). מספר ההזמנה = ספרת שנה + מספר רץ, למשל 77020'),
  ('default_sewing_days',       '14',   'ימי תפירה ללקוח, בימי עסקים מקבלת ההזמנה'),
  ('factory_daily_min_wall_m',  '40',   'קיבולת מפעל — מינימום מטר קיר ליום'),
  ('factory_daily_max_wall_m',  '50',   'קיבולת מפעל — מקסימום מטר קיר ליום')
on conflict (key) do nothing;

create table if not exists public.sewing_workshops (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  kind        text not null check (kind in ('internal', 'external')),
  active      boolean not null default true,
  sort_order  int not null default 0,
  notes       text,
  created_at  timestamptz not null default now(),
  created_by  text
);
comment on table public.sewing_workshops is 'מתפרות: המפעל (internal) ומתפרות חוץ (external). רשימה מנוהלת, לא משתמשי מערכת';

insert into public.sewing_workshops (name, kind, sort_order) values
  ('מפעל',  'internal', 0),
  ('סרטור', 'external', 10),
  ('יבגני', 'external', 20),
  ('קסבה',  'external', 30)
on conflict (name) do nothing;

create table if not exists public.sewing_holidays (
  day         date primary key,
  name        text not null,
  created_at  timestamptz not null default now(),
  created_by  text
);
comment on table public.sewing_holidays is 'ימי חג שלא נספרים כימי עסקים (שישי ושבת לא נספרים תמיד)';

-- 2027 holidays that fall on Sun-Thu (Israel). Erev chag and chol hamoed are
-- NOT included; the office adds / removes days from the settings page.
insert into public.sewing_holidays (day, name) values
  ('2027-04-22', 'פסח א׳'),
  ('2027-04-28', 'שביעי של פסח'),
  ('2027-05-12', 'יום העצמאות'),
  ('2027-10-03', 'ראש השנה ב׳'),
  ('2027-10-11', 'יום כיפור')
on conflict (day) do nothing;

create table if not exists public.sewing_fabric_widths (
  fabric_id          uuid primary key references public.cutting_fabrics(id) on delete cascade,
  roll_width_m       numeric(4,2) check (roll_width_m is null or roll_width_m between 0.5 and 6),
  effective_width_m  numeric(4,2) check (effective_width_m is null or effective_width_m between 0.5 and 6),
  updated_at         timestamptz not null default now(),
  updated_by         text
);
comment on table public.sewing_fabric_widths is 'רוחב גליל לפי קטלוג ורוחב בפועל (אחרי גיהוץ, למשל טוני 3.00 -> 2.90). החישוב משתמש ברוחב בפועל';

create table if not exists public.sewing_orders (
  id                     uuid primary key default gen_random_uuid(),
  order_number           int not null unique,
  customer_name          text not null check (length(trim(customer_name)) > 0),
  customer_order_number  text,
  order_date             date not null,
  sewing_days            int not null check (sewing_days between 1 and 120),
  due_date               date not null,
  status                 text not null default 'draft' check (status in
                           ('draft','awaiting_approval','approved','waiting_fabric','cutting','cut',
                            'assigned','delivered','cancelled','on_hold')),
  status_reason          text,
  approval_sent_at       timestamptz,
  approval_sent_channel  text check (approval_sent_channel is null or approval_sent_channel in ('whatsapp','email','other')),
  approved_at            timestamptz,
  approved_channel       text check (approved_channel is null or approved_channel in ('whatsapp','email','other')),
  approval_note          text,
  notes                  text,
  delivered_at           timestamptz,
  created_by             text not null,
  created_at             timestamptz not null default now(),
  updated_by             text,
  updated_at             timestamptz not null default now()
);
comment on table public.sewing_orders is 'הזמנת תפירה (כותרת). מספר הזמנה אחד גם כשהשורות מפוצלות בין המפעל למתפרת חוץ';
create index if not exists sewing_orders_status_idx on public.sewing_orders (status, due_date);

create table if not exists public.sewing_order_items (
  id                 uuid primary key default gen_random_uuid(),
  order_id           uuid not null references public.sewing_orders(id) on delete cascade,
  line_no            int not null,
  fabric_id          uuid references public.cutting_fabrics(id),
  fabric_color_id    uuid references public.cutting_fabric_colors(id),
  customer_fabric    boolean not null default false,
  fabric_text        text,
  roll_width_m       numeric(4,2) check (roll_width_m is null or roll_width_m between 0.5 and 6),
  fullness           numeric(3,2) not null default 2 check (fullness between 1 and 4),
  sewing_type        text not null check (sewing_type in
                       ('banana','regular','flat','ring','gather_tape',
                        'roman','roman_soft','roman_double','faux_roman','austrian','london')),
  ring_color         text,
  heading            text check (heading is null or heading in ('10','12','15','no_wrap')),
  hem                text check (hem is null or hem in ('10','5','min','none')),
  split              text not null default 'whole' check (split in ('whole','split')),
  gather_side        text check (gather_side is null or gather_side in ('right','left','center')),
  panels             jsonb not null default '[]'::jsonb,
  is_repair          boolean not null default false,
  fabric_qty_calc    numeric(7,2),
  fabric_qty_final   numeric(7,2),
  sewing_qty_calc    numeric(8,2),
  sewing_qty_final   numeric(8,2),
  sewing_unit        text not null default 'wall_m' check (sewing_unit in ('wall_m','sqm')),
  rings_calc         int,
  calc_note          text,
  workshop_id        uuid references public.sewing_workshops(id),
  notes              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (order_id, line_no)
);
comment on table public.sewing_order_items is 'שורת תפירה. *_calc = מה שהמערכת חישבה, *_final = הערך שנקבע (תיקון ידני או המחושב)';
create index if not exists sewing_order_items_workshop_idx on public.sewing_order_items (workshop_id);

create table if not exists public.sewing_handoffs (
  id                 uuid primary key default gen_random_uuid(),
  order_id           uuid not null references public.sewing_orders(id) on delete cascade,
  workshop_id        uuid not null references public.sewing_workshops(id),
  handed_at          timestamptz,
  expected_return    date,
  returned_at        timestamptz,
  packages_declared  int check (packages_declared is null or packages_declared >= 0),
  packages_counted   int check (packages_counted is null or packages_counted >= 0),
  received_by        text,
  notes              text,
  created_by         text not null,
  created_at         timestamptz not null default now(),
  updated_by         text,
  updated_at         timestamptz not null default now()
);
comment on table public.sewing_handoffs is 'מסירה למתפרה וחזרה ממנה: תאריכים וחבילות (מוצהרות מול נספרות). פער = התראה';
create index if not exists sewing_handoffs_order_idx on public.sewing_handoffs (order_id);

create table if not exists public.sewing_status_log (
  id           bigint generated always as identity primary key,
  order_id     uuid not null references public.sewing_orders(id) on delete cascade,
  from_status  text,
  to_status    text not null,
  reason       text,
  actor_phone  text,
  created_at   timestamptz not null default now()
);
create index if not exists sewing_status_log_order_idx on public.sewing_status_log (order_id, created_at);

alter table public.sewing_settings      enable row level security;
alter table public.sewing_workshops     enable row level security;
alter table public.sewing_holidays      enable row level security;
alter table public.sewing_fabric_widths enable row level security;
alter table public.sewing_orders        enable row level security;
alter table public.sewing_order_items   enable row level security;
alter table public.sewing_handoffs      enable row level security;
alter table public.sewing_status_log    enable row level security;

revoke all on public.sewing_settings, public.sewing_workshops, public.sewing_holidays,
  public.sewing_fabric_widths, public.sewing_orders, public.sewing_order_items,
  public.sewing_handoffs, public.sewing_status_log from anon, authenticated;

-- ---------------------------------------------------------------- helpers

create or replace function public.sewing_setting_num(p_key text, p_default numeric)
returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select nullif(value, '')::numeric from sewing_settings where key = p_key), p_default)
$$;

/** Business days are Sun-Thu, minus sewing_holidays. Counting starts the day after p_start. */
create or replace function public.sewing_add_business_days(p_start date, p_days int)
returns date language plpgsql stable security definer set search_path = public, pg_temp as $$
declare d date := p_start; n int := 0;
begin
  if p_days <= 0 then return p_start; end if;
  while n < p_days loop
    d := d + 1;
    if extract(dow from d) between 0 and 4 and not exists (select 1 from sewing_holidays h where h.day = d) then
      n := n + 1;
    end if;
  end loop;
  return d;
end $$;

/** Fabric rounding: fraction <= 0.10 down, <= 0.50 to .50, above .50 up to the next metre. */
create or replace function public.sewing_round_fabric(p numeric)
returns numeric language sql immutable as $$
  select case
    when p is null then null
    when round(p - floor(p), 4) <= 0.10 then floor(p)
    when round(p - floor(p), 4) <= 0.50 then floor(p) + 0.5
    else floor(p) + 1 end
$$;

/** Sewing types that may only be sewn in the factory, never at an external shop. */
create or replace function public.sewing_factory_only(p_type text)
returns boolean language sql immutable as $$
  select p_type in ('ring','roman','roman_soft','roman_double','faux_roman')
$$;

/**
 * Fabric / sewing quantity for one line. Mirrors src/lib/sewingCalc.ts —
 * change both together (scripts/sewing-calc-parity.mjs checks them).
 * p_item: {sewing_type, fullness, roll_width_m, split, is_repair, panels:[{width,height,qty}]}
 */
create or replace function public.sewing_calc_item(p_item jsonb)
returns jsonb language plpgsql immutable as $$
declare
  t text := p_item->>'sewing_type';
  f numeric := coalesce(nullif(p_item->>'fullness','')::numeric, 1);
  w_roll numeric := nullif(p_item->>'roll_width_m','')::numeric;
  parts int := case when p_item->>'split' = 'split' then 2 else 1 end;
  repair boolean := coalesce((p_item->>'is_repair')::boolean, false);
  is_sqm boolean := t in ('roman','roman_soft','roman_double','faux_roman');
  pnl jsonb; w numeric; h numeric; q int; widths int; part_rings int;
  fabric numeric := 0; sew numeric := 0; rings int := 0;
  notes text[] := '{}';
  need_width boolean := false;
begin
  if jsonb_typeof(p_item->'panels') <> 'array' or jsonb_array_length(p_item->'panels') = 0 then
    return jsonb_build_object('fabric_qty', null, 'sewing_qty', null, 'sewing_unit', case when is_sqm then 'sqm' else 'wall_m' end,
                              'rings', null, 'note', 'אין מידות');
  end if;
  for pnl in select * from jsonb_array_elements(p_item->'panels') loop
    w := nullif(pnl->>'width','')::numeric;
    h := nullif(pnl->>'height','')::numeric;
    q := coalesce(nullif(pnl->>'qty','')::int, 1);
    if w is null or w <= 0 or h is null or h <= 0 or q < 1 then
      return jsonb_build_object('fabric_qty', null, 'sewing_qty', null, 'sewing_unit', case when is_sqm then 'sqm' else 'wall_m' end,
                                'rings', null, 'note', 'מידה חסרה או לא תקינה');
    end if;

    sew := sew + case when is_sqm then w * h * q else w * q end;

    if t = 'ring' then
      part_rings := ceil(round((w / parts) / 0.15, 4))::int;
      if part_rings % 2 = 1 then part_rings := part_rings + 1; end if;
      rings := rings + part_rings * parts * q;
    end if;

    if repair then continue; end if;

    if t in ('austrian','london') then
      fabric := fabric + w * f * q;
    elsif t = 'faux_roman' then
      fabric := fabric + (w + 0.18) * q;
    elsif t in ('roman','roman_soft','roman_double') then
      if w_roll is null then need_width := true;
      elsif w_roll >= h + 0.25 then
        fabric := fabric + (w + 0.30) * q;                       -- railroaded: width + 0.30 per unit
      else
        widths := ceil(round((w + 0.30) / w_roll, 4))::int;      -- narrow roll: one drop of height + 0.25 per width
        fabric := fabric + (h + 0.25) * widths * q;
      end if;
    else
      if w_roll is null then need_width := true;
      elsif w_roll >= h + 0.30 then
        fabric := fabric + w * f * q;                            -- tall fabric: width x fullness
      else
        widths := ceil(round(w * f / w_roll, 4))::int;
        fabric := fabric + (h + 0.30) * widths * q;
      end if;
    end if;
  end loop;

  if repair then notes := notes || 'תיקון: בלי בד חדש'::text; end if;
  if need_width then notes := notes || 'חסר רוחב גליל'::text; end if;
  if t = 'roman_double' then notes := notes || 'רומי כפול: הכמות היא לכל אחד משני הבדים'::text; end if;
  if t = 'faux_roman' then notes := notes || 'דמוי רומי: נוסחה ממתינה לבדיקה'::text; end if;

  return jsonb_build_object(
    'fabric_qty', case when repair then 0 when need_width then null else sewing_round_fabric(fabric) end,
    'fabric_raw', case when repair or need_width then null else round(fabric, 2) end,
    'sewing_qty', round(sew, 2),
    'sewing_unit', case when is_sqm then 'sqm' else 'wall_m' end,
    'rings', case when t = 'ring' then rings else null end,
    'note', nullif(array_to_string(notes, ' · '), ''));
end $$;

create or replace function public.sewing_actor_name(p_phone text)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select name from authorized_users where phone = p_phone limit 1
$$;

create or replace function public.sewing_log_status(p_order uuid, p_from text, p_to text, p_reason text, p_phone text)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into sewing_status_log (order_id, from_status, to_status, reason, actor_phone)
  values (p_order, p_from, p_to, nullif(trim(coalesce(p_reason, '')), ''), p_phone)
$$;

/** Full order card: header + lines + handoffs + log, with names resolved. */
create or replace function public.sewing_order_json(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(o) || jsonb_build_object(
    'created_by_name', sewing_actor_name(o.created_by),
    'updated_by_name', sewing_actor_name(o.updated_by),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) || jsonb_build_object(
               'fabric_name', f.name, 'color_name', c.color_name, 'color_in_stock', c.in_stock,
               'workshop_name', ws.name, 'workshop_kind', ws.kind,
               'factory_only', sewing_factory_only(i.sewing_type)) order by i.line_no)
      from sewing_order_items i
      left join cutting_fabrics f on f.id = i.fabric_id
      left join cutting_fabric_colors c on c.id = i.fabric_color_id
      left join sewing_workshops ws on ws.id = i.workshop_id
      where i.order_id = o.id), '[]'::jsonb),
    'handoffs', coalesce((
      select jsonb_agg(to_jsonb(h) || jsonb_build_object(
               'workshop_name', ws.name, 'workshop_kind', ws.kind,
               'created_by_name', sewing_actor_name(h.created_by),
               'package_mismatch', h.packages_declared is not null and h.packages_counted is not null
                                   and h.packages_declared <> h.packages_counted,
               'wall_m', (select round(sum(coalesce(i.sewing_qty_final, i.sewing_qty_calc, 0)), 2) from sewing_order_items i
                          where i.order_id = h.order_id and i.workshop_id = h.workshop_id and i.sewing_unit = 'wall_m'),
               'sqm', (select round(sum(coalesce(i.sewing_qty_final, i.sewing_qty_calc, 0)), 2) from sewing_order_items i
                       where i.order_id = h.order_id and i.workshop_id = h.workshop_id and i.sewing_unit = 'sqm'))
             order by h.created_at)
      from sewing_handoffs h join sewing_workshops ws on ws.id = h.workshop_id
      where h.order_id = o.id), '[]'::jsonb),
    'status_log', coalesce((
      select jsonb_agg(jsonb_build_object('from_status', l.from_status, 'to_status', l.to_status, 'reason', l.reason,
                                          'actor_name', coalesce(sewing_actor_name(l.actor_phone), l.actor_phone),
                                          'created_at', l.created_at) order by l.created_at)
      from sewing_status_log l where l.order_id = o.id), '[]'::jsonb))
  from sewing_orders o where o.id = p_id
$$;

/** Recompute *_calc for one line and default *_final to it unless it was overridden. */
create or replace function public.sewing_recalc_item(p_item_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r sewing_order_items; c jsonb; w numeric;
begin
  select * into r from sewing_order_items where id = p_item_id;
  w := r.roll_width_m;
  if w is null and r.fabric_id is not null and not r.customer_fabric then
    select coalesce(effective_width_m, roll_width_m) into w from sewing_fabric_widths where fabric_id = r.fabric_id;
  end if;
  c := sewing_calc_item(jsonb_build_object('sewing_type', r.sewing_type, 'fullness', r.fullness, 'roll_width_m', w,
                                           'split', r.split, 'is_repair', r.is_repair, 'panels', r.panels));
  update sewing_order_items set
    fabric_qty_calc = (c->>'fabric_qty')::numeric,
    sewing_qty_calc = (c->>'sewing_qty')::numeric,
    sewing_unit     = c->>'sewing_unit',
    rings_calc      = (c->>'rings')::int,
    calc_note       = c->>'note',
    updated_at      = now()
  where id = p_item_id;
end $$;

-- ---------------------------------------------------------------- API

create or replace function public.sewing_api(p_action text, p_payload jsonb, p_phone text, p_is_admin boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_id uuid; v_order sewing_orders; v_item sewing_order_items; v_ws sewing_workshops;
  v_seq int; v_digit text; v_number int; v_days int; v_default_days int; v_date date;
  v_to text; v_from text; v_res jsonb; v_line int; v_reset boolean := false; v_cnt int;
  v_panels jsonb; v_ids uuid[];
  c_post_approval constant text[] := array['approved','waiting_fabric','cutting','cut','assigned'];
  c_open constant text[] := array['draft','awaiting_approval','approved','waiting_fabric','cutting','cut','assigned','on_hold'];
begin
  -- ============ reads
  if p_action = 'lookups' then
    return jsonb_build_object('ok', true, 'data', jsonb_build_object(
      'workshops', coalesce((select jsonb_agg(to_jsonb(w) order by w.sort_order, w.name) from sewing_workshops w), '[]'::jsonb),
      'holidays', coalesce((select jsonb_agg(to_jsonb(h) order by h.day) from sewing_holidays h where h.day >= current_date - 30), '[]'::jsonb),
      'settings', coalesce((select jsonb_object_agg(s.key, s.value) from sewing_settings s), '{}'::jsonb),
      'fabrics', coalesce((
        select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name,
                 'roll_width_m', fw.roll_width_m, 'effective_width_m', fw.effective_width_m,
                 'colors', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'color_name', c.color_name, 'in_stock', c.in_stock)
                                                      order by c.color_name) from cutting_fabric_colors c where c.fabric_id = f.id), '[]'::jsonb))
               order by f.name)
        from cutting_fabrics f left join sewing_fabric_widths fw on fw.fabric_id = f.id
        where coalesce(f.active, true)), '[]'::jsonb)));

  elsif p_action = 'list' then
    return jsonb_build_object('ok', true, 'data', coalesce((
      select jsonb_agg(x order by (x->>'due_date'), (x->>'order_number')::int)
      from (
        select to_jsonb(o) || jsonb_build_object(
          'lines', (select count(*) from sewing_order_items i where i.order_id = o.id),
          'fabric_qty', (select round(sum(coalesce(i.fabric_qty_final, i.fabric_qty_calc, 0)), 2) from sewing_order_items i where i.order_id = o.id),
          'wall_m', (select round(sum(coalesce(i.sewing_qty_final, i.sewing_qty_calc, 0)), 2) from sewing_order_items i where i.order_id = o.id and i.sewing_unit = 'wall_m'),
          'sqm', (select round(sum(coalesce(i.sewing_qty_final, i.sewing_qty_calc, 0)), 2) from sewing_order_items i where i.order_id = o.id and i.sewing_unit = 'sqm'),
          'unassigned_lines', (select count(*) from sewing_order_items i where i.order_id = o.id and i.workshop_id is null),
          'workshops', (select coalesce(jsonb_agg(distinct ws.name), '[]'::jsonb) from sewing_order_items i join sewing_workshops ws on ws.id = i.workshop_id where i.order_id = o.id),
          'package_mismatch', exists (select 1 from sewing_handoffs h where h.order_id = o.id and h.packages_declared is not null
                                        and h.packages_counted is not null and h.packages_declared <> h.packages_counted),
          'out_at_workshop', exists (select 1 from sewing_handoffs h where h.order_id = o.id and h.handed_at is not null and h.returned_at is null),
          'is_late', o.due_date < current_date and o.status not in ('delivered','cancelled')) x
        from sewing_orders o
        where (coalesce(p->>'status','open') = 'all'
               or (coalesce(p->>'status','open') = 'open' and o.status = any(c_open))
               or o.status = p->>'status')
          and (coalesce(trim(p->>'q'), '') = ''
               or o.order_number::text like '%' || trim(p->>'q') || '%'
               or o.customer_name ilike '%' || trim(p->>'q') || '%'
               or coalesce(o.customer_order_number, '') ilike '%' || trim(p->>'q') || '%')
          and (nullif(p->>'workshop_id','') is null
               or exists (select 1 from sewing_order_items i where i.order_id = o.id and i.workshop_id = (p->>'workshop_id')::uuid))
        limit 1000) s), '[]'::jsonb));

  elsif p_action = 'get' then
    v_res := sewing_order_json((p->>'id')::uuid);
    if v_res is null then return jsonb_build_object('ok', false, 'error', 'ההזמנה לא נמצאה'); end if;
    return jsonb_build_object('ok', true, 'data', v_res);

  elsif p_action = 'customers_suggest' then
    return jsonb_build_object('ok', true, 'data', coalesce((
      select jsonb_agg(n) from (
        select distinct customer_name n from sewing_orders
        where customer_name ilike '%' || coalesce(p->>'q','') || '%'
        union
        select distinct customer_name from cutting_tasks
        where customer_name ilike '%' || coalesce(p->>'q','') || '%'
        order by 1 limit 15) s), '[]'::jsonb));

  elsif p_action = 'factory_load' then
    -- Open wall metres assigned to the factory (not yet delivered), against daily capacity.
    return jsonb_build_object('ok', true, 'data', jsonb_build_object(
      'wall_m', coalesce((select round(sum(coalesce(i.sewing_qty_final, i.sewing_qty_calc, 0)), 2)
                          from sewing_order_items i join sewing_orders o on o.id = i.order_id
                          join sewing_workshops ws on ws.id = i.workshop_id
                          where ws.kind = 'internal' and i.sewing_unit = 'wall_m'
                            and o.status in ('approved','waiting_fabric','cutting','cut','assigned')), 0),
      'sqm', coalesce((select round(sum(coalesce(i.sewing_qty_final, i.sewing_qty_calc, 0)), 2)
                       from sewing_order_items i join sewing_orders o on o.id = i.order_id
                       join sewing_workshops ws on ws.id = i.workshop_id
                       where ws.kind = 'internal' and i.sewing_unit = 'sqm'
                         and o.status in ('approved','waiting_fabric','cutting','cut','assigned')), 0),
      'daily_min', sewing_setting_num('factory_daily_min_wall_m', 40),
      'daily_max', sewing_setting_num('factory_daily_max_wall_m', 50)));

  -- ============ order header
  elsif p_action = 'create' then
    if coalesce(trim(p->>'customer_name'), '') = '' then
      return jsonb_build_object('ok', false, 'error', 'חסר שם מזמין');
    end if;
    v_default_days := sewing_setting_num('default_sewing_days', 14)::int;
    v_days := coalesce(nullif(p->>'sewing_days','')::int, v_default_days);
    if v_days < v_default_days and not p_is_admin then
      return jsonb_build_object('ok', false, 'error', 'קיצור ימי תפירה מתחת ל-' || v_default_days || ' דורש אישור מנהל');
    end if;
    v_date := coalesce(nullif(p->>'order_date','')::date, (now() at time zone 'Asia/Jerusalem')::date);

    update sewing_settings set value = (value::int + 1)::text, updated_at = now(), updated_by = p_phone
      where key = 'order_next_seq' returning value::int - 1 into v_seq;
    select value into v_digit from sewing_settings where key = 'order_year_digit';
    if coalesce(v_digit, 'auto') = 'auto' then
      v_digit := (extract(year from v_date)::int % 10)::text;   -- running counter never resets; only this digit changes
    end if;
    if v_seq is null or coalesce(v_digit, '') !~ '^[0-9]$' then
      return jsonb_build_object('ok', false, 'error', 'הגדרות מספור ההזמנות חסרות');
    end if;
    v_number := (v_digit || v_seq::text)::int;
    if exists (select 1 from sewing_orders where order_number = v_number) then
      return jsonb_build_object('ok', false, 'error', 'מספר ההזמנה ' || v_number || ' כבר קיים. יש לעדכן את המספר הרץ בהגדרות');
    end if;

    insert into sewing_orders (order_number, customer_name, customer_order_number, order_date, sewing_days, due_date,
                               notes, created_by, updated_by)
    values (v_number, trim(p->>'customer_name'), nullif(trim(coalesce(p->>'customer_order_number','')), ''), v_date, v_days,
            sewing_add_business_days(v_date, v_days), nullif(trim(coalesce(p->>'notes','')), ''), p_phone, p_phone)
    returning id into v_id;
    perform sewing_log_status(v_id, null, 'draft', null, p_phone);
    return jsonb_build_object('ok', true, 'data', sewing_order_json(v_id));

  elsif p_action = 'update' then
    select * into v_order from sewing_orders where id = (p->>'id')::uuid for update;
    if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'ההזמנה לא נמצאה'); end if;
    if v_order.status in ('delivered','cancelled') then
      return jsonb_build_object('ok', false, 'error', 'לא ניתן לערוך הזמנה שנמסרה או בוטלה');
    end if;
    v_default_days := sewing_setting_num('default_sewing_days', 14)::int;
    v_days := coalesce(nullif(p->>'sewing_days','')::int, v_order.sewing_days);
    if v_days < v_default_days and v_days < v_order.sewing_days and not p_is_admin then
      return jsonb_build_object('ok', false, 'error', 'קיצור ימי תפירה מתחת ל-' || v_default_days || ' דורש אישור מנהל');
    end if;
    v_date := coalesce(nullif(p->>'order_date','')::date, v_order.order_date);
    update sewing_orders set
      customer_name = case when p ? 'customer_name' and trim(p->>'customer_name') <> '' then trim(p->>'customer_name') else customer_name end,
      customer_order_number = case when p ? 'customer_order_number' then nullif(trim(coalesce(p->>'customer_order_number','')), '') else customer_order_number end,
      notes = case when p ? 'notes' then nullif(trim(coalesce(p->>'notes','')), '') else notes end,
      order_date = v_date,
      sewing_days = v_days,
      due_date = sewing_add_business_days(v_date, v_days),
      approval_sent_channel = case when p ? 'approval_sent_channel' then nullif(p->>'approval_sent_channel','') else approval_sent_channel end,
      approved_channel = case when p ? 'approved_channel' then nullif(p->>'approved_channel','') else approved_channel end,
      approval_note = case when p ? 'approval_note' then nullif(trim(coalesce(p->>'approval_note','')), '') else approval_note end,
      updated_by = p_phone, updated_at = now()
    where id = v_order.id;
    return jsonb_build_object('ok', true, 'data', sewing_order_json(v_order.id));

  elsif p_action = 'delete' then
    select * into v_order from sewing_orders where id = (p->>'id')::uuid;
    if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'ההזמנה לא נמצאה'); end if;
    if v_order.status <> 'draft' then
      return jsonb_build_object('ok', false, 'error', 'אפשר למחוק רק טיוטה. הזמנה אחרת מבטלים');
    end if;
    delete from sewing_orders where id = v_order.id;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('id', v_order.id));

  -- ============ lines
  elsif p_action = 'item_upsert' then
    select * into v_order from sewing_orders where id = (p->>'order_id')::uuid for update;
    if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'ההזמנה לא נמצאה'); end if;
    if v_order.status in ('delivered','cancelled') then
      return jsonb_build_object('ok', false, 'error', 'לא ניתן לערוך הזמנה שנמסרה או בוטלה');
    end if;
    if coalesce(p->>'sewing_type','') = '' then return jsonb_build_object('ok', false, 'error', 'חסר סוג תפירה'); end if;
    v_panels := coalesce(p->'panels', '[]'::jsonb);
    if jsonb_typeof(v_panels) <> 'array' or jsonb_array_length(v_panels) = 0 then
      return jsonb_build_object('ok', false, 'error', 'חסרות מידות');
    end if;
    if not coalesce((p->>'customer_fabric')::boolean, false) and not coalesce((p->>'is_repair')::boolean, false)
       and nullif(p->>'fabric_color_id','') is null then
      return jsonb_build_object('ok', false, 'error', 'חסר בד וצבע מהקטלוג (או לסמן בד לקוח)');
    end if;
    -- The line's shop after this save: the one sent, else the one it already has.
    select * into v_ws from sewing_workshops where id = case
      when p ? 'workshop_id' then nullif(p->>'workshop_id','')::uuid
      else (select workshop_id from sewing_order_items where id = nullif(p->>'id','')::uuid) end;
    if v_ws.kind = 'external' and sewing_factory_only(p->>'sewing_type') then
      return jsonb_build_object('ok', false, 'error', 'רינג, רומי ודמוי רומי נתפרים רק במפעל. יש לשבץ את השורה למפעל קודם');
    end if;

    if nullif(p->>'id','') is null then
      select coalesce(max(line_no), 0) + 1 into v_line from sewing_order_items where order_id = v_order.id;
      insert into sewing_order_items (order_id, line_no, sewing_type, panels) values (v_order.id, v_line, p->>'sewing_type', v_panels)
      returning id into v_id;
    else
      v_id := (p->>'id')::uuid;
      if not exists (select 1 from sewing_order_items where id = v_id and order_id = v_order.id) then
        return jsonb_build_object('ok', false, 'error', 'השורה לא נמצאה');
      end if;
    end if;

    update sewing_order_items set
      fabric_id        = case when coalesce((p->>'customer_fabric')::boolean, false) then null else nullif(p->>'fabric_id','')::uuid end,
      fabric_color_id  = case when coalesce((p->>'customer_fabric')::boolean, false) then null else nullif(p->>'fabric_color_id','')::uuid end,
      customer_fabric  = coalesce((p->>'customer_fabric')::boolean, false),
      fabric_text      = nullif(trim(coalesce(p->>'fabric_text','')), ''),
      roll_width_m     = nullif(p->>'roll_width_m','')::numeric,
      fullness         = coalesce(nullif(p->>'fullness','')::numeric, 2),
      sewing_type      = p->>'sewing_type',
      ring_color       = nullif(trim(coalesce(p->>'ring_color','')), ''),
      heading          = nullif(p->>'heading',''),
      hem              = nullif(p->>'hem',''),
      split            = coalesce(nullif(p->>'split',''), 'whole'),
      gather_side      = nullif(p->>'gather_side',''),
      panels           = v_panels,
      is_repair        = coalesce((p->>'is_repair')::boolean, false),
      fabric_qty_final = nullif(p->>'fabric_qty_final','')::numeric,
      sewing_qty_final = nullif(p->>'sewing_qty_final','')::numeric,
      workshop_id      = case when p ? 'workshop_id' then nullif(p->>'workshop_id','')::uuid else workshop_id end,
      notes            = nullif(trim(coalesce(p->>'notes','')), '')
    where id = v_id;
    perform sewing_recalc_item(v_id);

    -- A change to the order's content after the customer approved it sends it back for approval.
    if v_order.status = any(c_post_approval) then
      update sewing_orders set status = 'awaiting_approval', approved_at = null, approved_channel = null,
             updated_by = p_phone, updated_at = now() where id = v_order.id;
      perform sewing_log_status(v_order.id, v_order.status, 'awaiting_approval', 'שינוי בשורות אחרי אישור לקוח', p_phone);
      v_reset := true;
    else
      update sewing_orders set updated_by = p_phone, updated_at = now() where id = v_order.id;
    end if;
    return jsonb_build_object('ok', true, 'data', sewing_order_json(v_order.id) || jsonb_build_object('approval_reset', v_reset));

  elsif p_action = 'item_delete' then
    select o.* into v_order from sewing_orders o join sewing_order_items i on i.order_id = o.id where i.id = (p->>'id')::uuid;
    if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'השורה לא נמצאה'); end if;
    if v_order.status in ('delivered','cancelled') then
      return jsonb_build_object('ok', false, 'error', 'לא ניתן לערוך הזמנה שנמסרה או בוטלה');
    end if;
    delete from sewing_order_items where id = (p->>'id')::uuid;
    if v_order.status = any(c_post_approval) then
      update sewing_orders set status = 'awaiting_approval', approved_at = null, approved_channel = null,
             updated_by = p_phone, updated_at = now() where id = v_order.id;
      perform sewing_log_status(v_order.id, v_order.status, 'awaiting_approval', 'שורה נמחקה אחרי אישור לקוח', p_phone);
      v_reset := true;
    end if;
    return jsonb_build_object('ok', true, 'data', sewing_order_json(v_order.id) || jsonb_build_object('approval_reset', v_reset));

  -- ============ assignment (per line; one order can split between the factory and an external shop)
  elsif p_action = 'assign' then
    select * into v_order from sewing_orders where id = (p->>'order_id')::uuid for update;
    if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'ההזמנה לא נמצאה'); end if;
    if v_order.status in ('delivered','cancelled') then
      return jsonb_build_object('ok', false, 'error', 'לא ניתן לשבץ הזמנה שנמסרה או בוטלה');
    end if;
    select array_agg(x::uuid) into v_ids from jsonb_array_elements_text(coalesce(p->'item_ids', '[]'::jsonb)) x;
    if v_ids is null then return jsonb_build_object('ok', false, 'error', 'לא נבחרו שורות'); end if;
    if nullif(p->>'workshop_id','') is not null then
      select * into v_ws from sewing_workshops where id = (p->>'workshop_id')::uuid;
      if v_ws.id is null then return jsonb_build_object('ok', false, 'error', 'המתפרה לא נמצאה'); end if;
      if v_ws.kind = 'external' and exists (select 1 from sewing_order_items where id = any(v_ids) and sewing_factory_only(sewing_type)) then
        return jsonb_build_object('ok', false, 'error', 'רינג, רומי ודמוי רומי נתפרים רק במפעל ולא יוצאים למתפרת חוץ');
      end if;
    end if;
    update sewing_order_items set workshop_id = nullif(p->>'workshop_id','')::uuid, updated_at = now()
      where order_id = v_order.id and id = any(v_ids);
    -- Every line placed and the order is past approval: it is now "שובץ".
    if v_order.status in ('approved','waiting_fabric','cutting','cut')
       and not exists (select 1 from sewing_order_items where order_id = v_order.id and workshop_id is null)
       and exists (select 1 from sewing_order_items where order_id = v_order.id) then
      update sewing_orders set status = 'assigned', updated_by = p_phone, updated_at = now() where id = v_order.id;
      perform sewing_log_status(v_order.id, v_order.status, 'assigned', null, p_phone);
    else
      update sewing_orders set updated_by = p_phone, updated_at = now() where id = v_order.id;
    end if;
    return jsonb_build_object('ok', true, 'data', sewing_order_json(v_order.id));

  -- ============ status
  elsif p_action = 'set_status' then
    select * into v_order from sewing_orders where id = (p->>'id')::uuid for update;
    if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'ההזמנה לא נמצאה'); end if;
    v_to := p->>'status'; v_from := v_order.status;
    if v_to is null or v_to not in ('draft','awaiting_approval','approved','waiting_fabric','cutting','cut','assigned','delivered','cancelled','on_hold') then
      return jsonb_build_object('ok', false, 'error', 'סטטוס לא מוכר');
    end if;
    if v_to = v_from then return jsonb_build_object('ok', true, 'data', sewing_order_json(v_order.id)); end if;
    if v_from = 'delivered' and not p_is_admin then
      return jsonb_build_object('ok', false, 'error', 'רק מנהל יכול לפתוח מחדש הזמנה שנמסרה');
    end if;
    if v_to in ('cancelled','on_hold') and coalesce(trim(p->>'reason'), '') = '' then
      return jsonb_build_object('ok', false, 'error', 'נדרשת סיבה');
    end if;
    if v_to not in ('draft','cancelled','on_hold') then
      select count(*) into v_cnt from sewing_order_items where order_id = v_order.id;
      if v_cnt = 0 then return jsonb_build_object('ok', false, 'error', 'אין שורות תפירה בהזמנה'); end if;
    end if;
    if v_to in ('assigned','delivered') and exists (select 1 from sewing_order_items where order_id = v_order.id and workshop_id is null) then
      return jsonb_build_object('ok', false, 'error', 'יש שורות שלא שובצו למתפרה');
    end if;
    if v_to = 'delivered' and exists (select 1 from sewing_handoffs where order_id = v_order.id and packages_declared is not null
                                        and packages_counted is not null and packages_declared <> packages_counted)
       and not coalesce((p->>'confirm_mismatch')::boolean, false) then
      return jsonb_build_object('ok', false, 'error', 'יש פער בין החבילות שהמתפרה הצהירה לחבילות שנספרו', 'code', 'package_mismatch');
    end if;

    update sewing_orders set
      status = v_to,
      status_reason = case when v_to in ('cancelled','on_hold') then trim(p->>'reason') else null end,
      approval_sent_at = case when v_to = 'awaiting_approval' then now() else approval_sent_at end,
      approval_sent_channel = case when v_to = 'awaiting_approval' then coalesce(nullif(p->>'channel',''), approval_sent_channel) else approval_sent_channel end,
      approved_at = case when v_to = 'approved' and v_from in ('draft','awaiting_approval') then now()
                         when v_to in ('draft','awaiting_approval') then null else approved_at end,
      approved_channel = case when v_to = 'approved' and v_from in ('draft','awaiting_approval') then coalesce(nullif(p->>'channel',''), approval_sent_channel)
                              when v_to in ('draft','awaiting_approval') then null else approved_channel end,
      delivered_at = case when v_to = 'delivered' then now() when v_from = 'delivered' then null else delivered_at end,
      updated_by = p_phone, updated_at = now()
    where id = v_order.id;
    perform sewing_log_status(v_order.id, v_from, v_to, p->>'reason', p_phone);
    return jsonb_build_object('ok', true, 'data', sewing_order_json(v_order.id));

  -- ============ handoffs
  elsif p_action = 'handoff_upsert' then
    select * into v_order from sewing_orders where id = (p->>'order_id')::uuid;
    if v_order.id is null then return jsonb_build_object('ok', false, 'error', 'ההזמנה לא נמצאה'); end if;
    select * into v_ws from sewing_workshops where id = nullif(p->>'workshop_id','')::uuid;
    if v_ws.id is null then return jsonb_build_object('ok', false, 'error', 'חסרה מתפרה'); end if;
    if nullif(p->>'handed_at','') is not null and nullif(p->>'returned_at','') is not null
       and (p->>'returned_at')::timestamptz < (p->>'handed_at')::timestamptz then
      return jsonb_build_object('ok', false, 'error', 'תאריך החזרה מוקדם מתאריך המסירה');
    end if;
    if nullif(p->>'id','') is null then
      insert into sewing_handoffs (order_id, workshop_id, created_by) values (v_order.id, v_ws.id, p_phone) returning id into v_id;
    else
      v_id := (p->>'id')::uuid;
      if not exists (select 1 from sewing_handoffs where id = v_id and order_id = v_order.id) then
        return jsonb_build_object('ok', false, 'error', 'המסירה לא נמצאה');
      end if;
    end if;
    update sewing_handoffs set
      workshop_id       = v_ws.id,
      handed_at         = nullif(p->>'handed_at','')::timestamptz,
      expected_return   = nullif(p->>'expected_return','')::date,
      returned_at       = nullif(p->>'returned_at','')::timestamptz,
      packages_declared = nullif(p->>'packages_declared','')::int,
      packages_counted  = nullif(p->>'packages_counted','')::int,
      received_by       = nullif(trim(coalesce(p->>'received_by','')), ''),
      notes             = nullif(trim(coalesce(p->>'notes','')), ''),
      updated_by = p_phone, updated_at = now()
    where id = v_id;
    update sewing_orders set updated_by = p_phone, updated_at = now() where id = v_order.id;
    return jsonb_build_object('ok', true, 'data', sewing_order_json(v_order.id));

  elsif p_action = 'handoff_delete' then
    select order_id into v_id from sewing_handoffs where id = (p->>'id')::uuid;
    if v_id is null then return jsonb_build_object('ok', false, 'error', 'המסירה לא נמצאה'); end if;
    delete from sewing_handoffs where id = (p->>'id')::uuid;
    return jsonb_build_object('ok', true, 'data', sewing_order_json(v_id));

  -- ============ managed lists
  elsif p_action = 'workshop_upsert' then
    if coalesce(trim(p->>'name'), '') = '' then return jsonb_build_object('ok', false, 'error', 'חסר שם מתפרה'); end if;
    if nullif(p->>'id','') is null then
      insert into sewing_workshops (name, kind, active, sort_order, notes, created_by)
      values (trim(p->>'name'), coalesce(nullif(p->>'kind',''), 'external'), coalesce((p->>'active')::boolean, true),
              coalesce(nullif(p->>'sort_order','')::int, 100), nullif(trim(coalesce(p->>'notes','')), ''), p_phone)
      returning id into v_id;
    else
      v_id := (p->>'id')::uuid;
      update sewing_workshops set
        name = trim(p->>'name'),
        kind = coalesce(nullif(p->>'kind',''), kind),
        active = coalesce((p->>'active')::boolean, active),
        sort_order = coalesce(nullif(p->>'sort_order','')::int, sort_order),
        notes = case when p ? 'notes' then nullif(trim(coalesce(p->>'notes','')), '') else notes end
      where id = v_id;
      if not found then return jsonb_build_object('ok', false, 'error', 'המתפרה לא נמצאה'); end if;
      if exists (select 1 from sewing_workshops where id = v_id and kind = 'external')
         and exists (select 1 from sewing_order_items i join sewing_orders o on o.id = i.order_id
                     where i.workshop_id = v_id and sewing_factory_only(i.sewing_type) and o.status not in ('delivered','cancelled')) then
        raise exception 'יש במתפרה הזו שורות רינג/רומי פתוחות, ולכן היא לא יכולה להיות מתפרת חוץ';
      end if;
    end if;
    return jsonb_build_object('ok', true, 'data', (select to_jsonb(w) from sewing_workshops w where id = v_id));

  elsif p_action = 'holiday_add' then
    if nullif(p->>'day','') is null or coalesce(trim(p->>'name'), '') = '' then
      return jsonb_build_object('ok', false, 'error', 'חסר תאריך או שם');
    end if;
    insert into sewing_holidays (day, name, created_by) values ((p->>'day')::date, trim(p->>'name'), p_phone)
      on conflict (day) do update set name = excluded.name;
    -- Open orders' due dates follow the holiday list.
    update sewing_orders set due_date = sewing_add_business_days(order_date, sewing_days)
      where status not in ('delivered','cancelled') and due_date >= (p->>'day')::date;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('day', p->>'day'));

  elsif p_action = 'holiday_delete' then
    delete from sewing_holidays where day = (p->>'day')::date;
    update sewing_orders set due_date = sewing_add_business_days(order_date, sewing_days)
      where status not in ('delivered','cancelled') and due_date >= (p->>'day')::date;
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('day', p->>'day'));

  elsif p_action = 'fabric_width_set' then
    if nullif(p->>'fabric_id','') is null then return jsonb_build_object('ok', false, 'error', 'חסר בד'); end if;
    insert into sewing_fabric_widths (fabric_id, roll_width_m, effective_width_m, updated_by)
    values ((p->>'fabric_id')::uuid, nullif(p->>'roll_width_m','')::numeric, nullif(p->>'effective_width_m','')::numeric, p_phone)
    on conflict (fabric_id) do update set roll_width_m = excluded.roll_width_m, effective_width_m = excluded.effective_width_m,
      updated_by = excluded.updated_by, updated_at = now();
    -- Lines that take their width from the catalog follow the new width while still editable.
    for v_id in select i.id from sewing_order_items i join sewing_orders o on o.id = i.order_id
                where i.fabric_id = (p->>'fabric_id')::uuid and i.roll_width_m is null and o.status in ('draft','awaiting_approval') loop
      perform sewing_recalc_item(v_id);
    end loop;
    return jsonb_build_object('ok', true, 'data', (select to_jsonb(fw) from sewing_fabric_widths fw where fabric_id = (p->>'fabric_id')::uuid));

  elsif p_action = 'settings_set' then
    if p->>'key' not in ('order_year_digit','order_next_seq','default_sewing_days','factory_daily_min_wall_m','factory_daily_max_wall_m') then
      return jsonb_build_object('ok', false, 'error', 'הגדרה לא מוכרת');
    end if;
    if p->>'key' = 'order_year_digit' and coalesce(p->>'value','') !~ '^([0-9]|auto)$' then
      return jsonb_build_object('ok', false, 'error', 'ספרת שנה היא ספרה אחת, או auto');
    end if;
    if p->>'key' <> 'order_year_digit' and coalesce(p->>'value','') !~ '^[0-9]+$' then
      return jsonb_build_object('ok', false, 'error', 'הערך חייב להיות מספר שלם');
    end if;
    update sewing_settings set value = p->>'value', updated_at = now(), updated_by = p_phone where key = p->>'key';
    return jsonb_build_object('ok', true, 'data', (select jsonb_object_agg(key, value) from sewing_settings));
  end if;

  return jsonb_build_object('ok', false, 'error', 'פעולה לא מוכרת');
exception
  when invalid_text_representation or datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
    return jsonb_build_object('ok', false, 'error', 'ערך לא תקין בשדה');
  when check_violation then
    return jsonb_build_object('ok', false, 'error', 'ערך לא חוקי: ' || sqlerrm);
  when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'הערך כבר קיים');
  when raise_exception then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end $$;

/** Entry point called by n8n: session + permission check, then sewing_api. */
create or replace function public.sewing_gateway(p_session_token text, p_action text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_phone text; v_role text; v_key text; v_admin boolean; v_res jsonb;
begin
  if coalesce(p_session_token, '') = '' then
    return jsonb_build_object('http_status', 401, 'body', jsonb_build_object('ok', false, 'error', 'הסשן פג תוקף'));
  end if;
  select phone, role into v_phone, v_role from dashboard_sessions
    where session_token = p_session_token and expires_at > now() limit 1;
  if v_phone is null then
    return jsonb_build_object('http_status', 401, 'body', jsonb_build_object('ok', false, 'error', 'הסשן פג תוקף'));
  end if;
  v_admin := v_role = 'admin';
  v_key := case
    when p_action in ('lookups','list','get','customers_suggest','factory_load') then 'sewing.view'
    when p_action in ('create','update','delete','item_upsert','item_delete','assign','set_status',
                      'handoff_upsert','handoff_delete','workshop_upsert','holiday_add','holiday_delete',
                      'fabric_width_set') then 'sewing.edit'
    when p_action in ('settings_set') then 'admin'
    else null end;
  if v_key is null then
    return jsonb_build_object('http_status', 400, 'body', jsonb_build_object('ok', false, 'error', 'פעולה לא מוכרת'));
  end if;
  if not v_admin and (v_key = 'admin' or not exists (select 1 from role_permissions where role = v_role and feature_key = v_key)) then
    return jsonb_build_object('http_status', 403, 'body', jsonb_build_object('ok', false, 'error', 'אין הרשאה לפעולה זו'));
  end if;
  v_res := sewing_api(p_action, coalesce(p_payload, '{}'::jsonb), v_phone, v_admin);
  return jsonb_build_object('http_status', case when (v_res->>'ok')::boolean then 200 else 400 end, 'body', v_res);
end $$;

-- Only n8n (service_role) may call these.
do $$
declare f text;
begin
  foreach f in array array[
    'sewing_setting_num(text,numeric)', 'sewing_add_business_days(date,integer)', 'sewing_round_fabric(numeric)',
    'sewing_factory_only(text)', 'sewing_calc_item(jsonb)', 'sewing_actor_name(text)',
    'sewing_log_status(uuid,text,text,text,text)', 'sewing_order_json(uuid)', 'sewing_recalc_item(uuid)',
    'sewing_api(text,jsonb,text,boolean)', 'sewing_gateway(text,text,jsonb)']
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
insert into public.role_permissions (role, feature_key) values
  ('cutting_office', 'sewing.view'),
  ('cutting_office', 'sewing.edit')
on conflict do nothing;
