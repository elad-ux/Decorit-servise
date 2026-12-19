-- Sewing: holidays generated every year from the Hebrew calendar.
--
-- * Each Gregorian year's list is computed (Israel, one-day festivals): ראש השנה
--   (2 days), יום כיפור, סוכות, שמיני עצרת, פסח, שביעי של פסח, שבועות, each with
--   its ערב, plus יום העצמאות (with the official moves). חול המועד is generated
--   only when the setting holiday_include_chol_hamoed is 1.
-- * The current year and the next one are generated once each (so due dates in
--   December already skip January's holidays). A day removed by hand is not
--   brought back. Manual add / remove works as before.
-- * The settings page shows the current year all year, and next year's list
--   beside it; on 1 January the list moves to the new year.

alter table public.sewing_holidays add column if not exists kind text not null default 'manual'
  check (kind in ('chag','erev','chol_hamoed','national','manual'));
alter table public.sewing_holidays add column if not exists source text not null default 'manual'
  check (source in ('auto','manual'));

create table if not exists public.sewing_holiday_years (
  year          int primary key,
  generated_at  timestamptz not null default now()
);
alter table public.sewing_holiday_years enable row level security;
revoke all on public.sewing_holiday_years from anon, authenticated;

insert into public.sewing_settings (key, value, description) values
  ('holiday_include_chol_hamoed', '0', 'האם ימי חול המועד (סוכות ופסח) לא נספרים כימי עבודה: 1 = לא עובדים, 0 = עובדים')
on conflict (key) do nothing;

/** Days from the Hebrew epoch to the molad-based start of year p_year. */
create or replace function public.sewing_hebrew_elapsed_days(p_year int)
returns bigint language plpgsql immutable as $$
declare months bigint; parts bigint; days bigint;
begin
  months := floor((235::numeric * p_year - 234) / 19);
  parts := 12084 + 13753 * months;
  days := 29 * months + floor(parts::numeric / 25920);
  if ((3 * (days + 1)) % 7) < 3 then days := days + 1; end if;
  return days;
end $$;

/**
 * 1 Tishrei of Hebrew year p_year (Rosh Hashana), by the fixed arithmetic of the
 * Hebrew calendar (Reingold & Dershowitz): molad, the dehiyyot and the
 * year-length corrections. Hebrew epoch is R.D. -1373427; R.D. 1 is 0001-01-01.
 */
create or replace function public.sewing_hebrew_new_year(p_year int)
returns date language plpgsql immutable as $$
declare ny0 bigint; ny1 bigint; ny2 bigint; corr int;
begin
  ny0 := sewing_hebrew_elapsed_days(p_year - 1);
  ny1 := sewing_hebrew_elapsed_days(p_year);
  ny2 := sewing_hebrew_elapsed_days(p_year + 1);
  corr := case when ny2 - ny1 = 356 then 2 when ny1 - ny0 = 382 then 1 else 0 end;
  return date '0001-01-01' + (-1373427 + ny1 + corr - 1)::int;
end $$;

/** Every holiday-related day of Gregorian year p_year (Israel). Includes days that fall on Friday or Saturday. */
create or replace function public.sewing_holidays_for_year(p_year int)
returns table (day date, name text, kind text) language plpgsql immutable as $$
declare
  rh date := sewing_hebrew_new_year(p_year + 3761);       -- autumn of p_year
  pesach date := sewing_hebrew_new_year(p_year + 3761) - 163;  -- 15 Nisan, spring of p_year
  yh date; dow int;
begin
  -- 5 Iyar, moved: Friday/Saturday -> Thursday, Monday -> Tuesday.
  yh := pesach + 20;
  dow := extract(dow from yh)::int;
  yh := yh + case dow when 5 then -1 when 6 then -2 when 1 then 1 else 0 end;

  return query
  select x.d, x.n, x.k from (values
    (pesach - 1,  'ערב פסח',               'erev'),
    (pesach,      'פסח',                    'chag'),
    (pesach + 1,  'חול המועד פסח',          'chol_hamoed'),
    (pesach + 2,  'חול המועד פסח',          'chol_hamoed'),
    (pesach + 3,  'חול המועד פסח',          'chol_hamoed'),
    (pesach + 4,  'חול המועד פסח',          'chol_hamoed'),
    (pesach + 5,  'ערב שביעי של פסח',       'erev'),
    (pesach + 6,  'שביעי של פסח',           'chag'),
    (yh,          'יום העצמאות',            'national'),
    (pesach + 49, 'ערב שבועות',             'erev'),
    (pesach + 50, 'שבועות',                 'chag'),
    (rh - 1,      'ערב ראש השנה',           'erev'),
    (rh,          'ראש השנה א׳',            'chag'),
    (rh + 1,      'ראש השנה ב׳',            'chag'),
    (rh + 8,      'ערב יום כיפור',          'erev'),
    (rh + 9,      'יום כיפור',              'chag'),
    (rh + 13,     'ערב סוכות',              'erev'),
    (rh + 14,     'סוכות',                  'chag'),
    (rh + 15,     'חול המועד סוכות',        'chol_hamoed'),
    (rh + 16,     'חול המועד סוכות',        'chol_hamoed'),
    (rh + 17,     'חול המועד סוכות',        'chol_hamoed'),
    (rh + 18,     'חול המועד סוכות',        'chol_hamoed'),
    (rh + 19,     'חול המועד סוכות',        'chol_hamoed'),
    (rh + 20,     'ערב שמחת תורה (הושענא רבה)', 'erev'),
    (rh + 21,     'שמיני עצרת ושמחת תורה',  'chag')
  ) as x(d, n, k)
  where extract(year from x.d)::int = p_year;
end $$;

/** Adds one Gregorian year's holidays once; returns how many days were added. */
create or replace function public.sewing_holidays_generate(p_year int)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n int := 0; v_first date; v_chol boolean := sewing_setting_num('holiday_include_chol_hamoed', 0) = 1;
begin
  if exists (select 1 from sewing_holiday_years where year = p_year) then return 0; end if;
  with ins as (
    insert into sewing_holidays (day, name, kind, source)
    select h.day, h.name, h.kind, 'auto' from sewing_holidays_for_year(p_year) h
     where h.kind <> 'chol_hamoed' or v_chol
    on conflict (day) do update set name = excluded.name, kind = excluded.kind, source = 'auto'
      where sewing_holidays.created_by is null and sewing_holidays.source = 'manual'   -- the first seeded days only
    returning day)
  select count(*), min(day) into v_n, v_first from ins;
  insert into sewing_holiday_years (year) values (p_year) on conflict do nothing;
  if v_first is not null then
    update sewing_orders set due_date = sewing_add_business_days(order_date, sewing_days)
     where status not in ('delivered','cancelled') and due_date >= v_first;
  end if;
  return v_n;
end $$;

/** Makes sure this year's and next year's lists exist. Cheap when they do. */
create or replace function public.sewing_holidays_ensure()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare y int := extract(year from (now() at time zone 'Asia/Jerusalem'))::int;
begin
  perform sewing_holidays_generate(y);
  perform sewing_holidays_generate(y + 1);
end $$;

select public.sewing_holidays_ensure();

-- ---------------------------------------------------------------- gateway
create or replace function public.sewing_gateway(p_session_token text, p_action text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_phone text; v_role text; v_key text; v_admin boolean; v_res jsonb;
        p jsonb := coalesce(p_payload, '{}'::jsonb); v_contact uuid; v_order uuid; v_link boolean := false;
        v_val numeric; v_ids uuid[]; v_item uuid; v_n int := 0; v_year int; v_first date;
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
    when p_action in ('lookups','list','get','customers_suggest','orderers','export_items','factory_load') then 'sewing.view'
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

  -- This year's and next year's holidays exist before any due date is computed or shown.
  if p_action in ('lookups','create','update') then
    perform sewing_holidays_ensure();
  end if;

  if p_action = 'orderers' then
    return jsonb_build_object('http_status', 200, 'body', jsonb_build_object('ok', true, 'data', sewing_orderers()));
  end if;

  if p_action = 'export_items' then
    begin
      select array_agg(x::uuid) into v_ids from (select jsonb_array_elements_text(coalesce(p->'ids', '[]'::jsonb)) x limit 2000) s;
    exception when invalid_text_representation then
      return jsonb_build_object('http_status', 400, 'body', jsonb_build_object('ok', false, 'error', 'מזהה הזמנה לא תקין'));
    end;
    return jsonb_build_object('http_status', 200, 'body', jsonb_build_object('ok', true, 'data', coalesce((
      select jsonb_agg(jsonb_build_object(
               'order_id', o.id, 'order_number', o.order_number, 'customer_name', o.customer_name,
               'line_no', i.line_no, 'sewing_type', i.sewing_type,
               'fabric_name', fb.name, 'color_name', c.color_name, 'fabric_text', i.fabric_text,
               'customer_fabric', i.customer_fabric, 'fullness', i.fullness, 'panels', i.panels,
               'is_repair', i.is_repair, 'split', i.split,
               'fabric_qty', coalesce(i.fabric_qty_final, i.fabric_qty_calc),
               'sewing_qty', coalesce(i.sewing_qty_final, i.sewing_qty_calc), 'sewing_unit', i.sewing_unit,
               'rings', i.rings_calc, 'workshop_name', ws.name, 'notes', i.notes)
             order by o.order_number, i.line_no)
        from sewing_order_items i
        join sewing_orders o on o.id = i.order_id
        left join cutting_fabrics fb on fb.id = i.fabric_id
        left join cutting_fabric_colors c on c.id = i.fabric_color_id
        left join sewing_workshops ws on ws.id = i.workshop_id
       where i.order_id = any(coalesce(v_ids, '{}'))), '[]'::jsonb)));
  end if;

  -- Chol hamoed on or off: add or remove the generated chol hamoed days of the generated years.
  if p_action = 'settings_set' and p->>'key' = 'holiday_include_chol_hamoed' then
    if coalesce(p->>'value', '') not in ('0', '1') then
      return jsonb_build_object('http_status', 400, 'body', jsonb_build_object('ok', false, 'error', 'הערך הוא 1 (לא עובדים) או 0 (עובדים)'));
    end if;
    update sewing_settings set value = p->>'value', updated_at = now(), updated_by = v_phone where key = p->>'key';
    if p->>'value' = '1' then
      for v_year in select year from sewing_holiday_years loop
        insert into sewing_holidays (day, name, kind, source)
        select h.day, h.name, h.kind, 'auto' from sewing_holidays_for_year(v_year) h where h.kind = 'chol_hamoed'
        on conflict (day) do nothing;
      end loop;
    else
      delete from sewing_holidays where kind = 'chol_hamoed' and source = 'auto';
    end if;
    select min(make_date(year, 1, 1)) into v_first from sewing_holiday_years;
    update sewing_orders set due_date = sewing_add_business_days(order_date, sewing_days)
     where status not in ('delivered','cancelled') and due_date >= coalesce(v_first, current_date);
    return jsonb_build_object('http_status', 200, 'body', jsonb_build_object('ok', true,
      'data', (select jsonb_object_agg(key, value) from sewing_settings)));
  end if;

  if p_action = 'settings_set' and coalesce(p->>'key', '') like 'calc\_%' then
    if not exists (select 1 from sewing_settings where key = p->>'key') then
      return jsonb_build_object('http_status', 400, 'body', jsonb_build_object('ok', false, 'error', 'הגדרה לא מוכרת'));
    end if;
    if coalesce(p->>'value', '') !~ '^[0-9]+(\.[0-9]{1,3})?$' then
      return jsonb_build_object('http_status', 400, 'body', jsonb_build_object('ok', false, 'error', 'הערך הוא מספר במטרים, למשל 0.30'));
    end if;
    v_val := (p->>'value')::numeric;
    if (p->>'key' = 'calc_ring_spacing_m' and (v_val < 0.05 or v_val > 0.5))
       or (p->>'key' <> 'calc_ring_spacing_m' and v_val > 1) then
      return jsonb_build_object('http_status', 400, 'body', jsonb_build_object('ok', false, 'error',
        case when p->>'key' = 'calc_ring_spacing_m' then 'מרווח טבעות בין 0.05 ל-0.50 מטר' else 'תוספת עד 1 מטר' end));
    end if;
    update sewing_settings set value = v_val::text, updated_at = now(), updated_by = v_phone where key = p->>'key';
    for v_item in select i.id from sewing_order_items i join sewing_orders o on o.id = i.order_id
                   where o.status in ('draft','awaiting_approval') loop
      perform sewing_recalc_item(v_item);
      v_n := v_n + 1;
    end loop;
    return jsonb_build_object('http_status', 200, 'body', jsonb_build_object('ok', true, 'recalculated', v_n,
      'data', (select jsonb_object_agg(key, value) from sewing_settings)));
  end if;

  if p_action in ('create','update') and coalesce(p->>'customer_contact_id', '') <> '' then
    begin
      select id into v_contact from broadcast_contacts where id = (p->>'customer_contact_id')::uuid;
    exception when invalid_text_representation then v_contact := null;
    end;
    if v_contact is null then
      return jsonb_build_object('http_status', 400, 'body', jsonb_build_object('ok', false, 'error', 'המזמין שנבחר לא נמצא ברשימה'));
    end if;
    p := p || jsonb_build_object('customer_name', (select business_name from broadcast_contacts where id = v_contact));
  end if;
  v_link := p_action = 'create' or (p_action = 'update' and (p ? 'customer_name' or p ? 'customer_contact_id'));

  v_res := sewing_api(p_action, p, v_phone, v_admin);

  -- The holiday list: this whole year and next year (the generic list only goes 30 days back).
  if p_action = 'lookups' and (v_res->>'ok')::boolean then
    v_year := extract(year from (now() at time zone 'Asia/Jerusalem'))::int;
    v_res := jsonb_set(v_res, '{data,holidays}', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.day) from sewing_holidays h
       where h.day >= make_date(v_year, 1, 1) and h.day < make_date(v_year + 2, 1, 1)), '[]'::jsonb));
  end if;

  if v_link and (v_res->>'ok')::boolean then
    v_order := (v_res->'data'->>'id')::uuid;
    if v_contact is null then
      select c.id into v_contact from sewing_orders o join broadcast_contacts c on c.id = o.customer_contact_id
       where o.id = v_order and lower(btrim(c.business_name)) = lower(btrim(o.customer_name));
    end if;
    if v_contact is null then
      v_contact := sewing_orderer_resolve((select customer_name from sewing_orders where id = v_order), v_phone);
    end if;
    update sewing_orders set customer_contact_id = v_contact where id = v_order
      and customer_contact_id is distinct from v_contact;
    v_res := jsonb_set(v_res, '{data}', (v_res->'data') || jsonb_build_object('customer_contact_id', v_contact));
  end if;
  return jsonb_build_object('http_status', case when (v_res->>'ok')::boolean then 200 else 400 end, 'body', v_res);
end $$;

-- Only n8n (service_role) may call these.
do $$
declare f text;
begin
  foreach f in array array['sewing_hebrew_elapsed_days(integer)', 'sewing_hebrew_new_year(integer)',
                           'sewing_holidays_for_year(integer)', 'sewing_holidays_generate(integer)',
                           'sewing_holidays_ensure()', 'sewing_gateway(text,text,jsonb)']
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
