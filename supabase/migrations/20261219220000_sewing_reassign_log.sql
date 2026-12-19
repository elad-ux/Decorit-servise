-- Sewing: moving lines between workshops (factory <-> external), per the owner (19 Dec 2026).
--
-- * Each move is written to the order's history (sewing_status_log.event = 'assign'):
--   "שורה 2: יבגני ← מפעל", with who did it and when.
-- * After a move, the answer lists handoffs still out (handed, not returned) to a
--   workshop that no longer has lines of this order, so the screen can offer to
--   mark them returned or delete them. Nothing is closed automatically.

alter table public.sewing_status_log add column if not exists event text not null default 'status'
  check (event in ('status','assign'));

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
      select jsonb_agg(jsonb_build_object('event', l.event, 'from_status', l.from_status, 'to_status', l.to_status, 'reason', l.reason,
                                          'actor_name', coalesce(sewing_actor_name(l.actor_phone), l.actor_phone),
                                          'created_at', l.created_at) order by l.created_at)
      from sewing_status_log l where l.order_id = o.id), '[]'::jsonb))
  from sewing_orders o where o.id = p_id
$$;

create or replace function public.sewing_gateway(p_session_token text, p_action text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_phone text; v_role text; v_key text; v_admin boolean; v_res jsonb;
        p jsonb := coalesce(p_payload, '{}'::jsonb); v_contact uuid; v_order uuid; v_link boolean := false;
        v_val numeric; v_ids uuid[]; v_item uuid; v_n int := 0; v_year int; v_first date;
        v_before jsonb; v_status text; v_stale jsonb;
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

  -- Workshop moves: remember where each line was, to log the move and spot a handoff left open.
  if p_action = 'assign' then
    begin
      select coalesce(jsonb_object_agg(i.id::text, jsonb_build_object('line_no', i.line_no, 'ws', i.workshop_id, 'ws_name', ws.name)), '{}'::jsonb)
        into v_before
        from sewing_order_items i left join sewing_workshops ws on ws.id = i.workshop_id
       where i.order_id = (p->>'order_id')::uuid
         and i.id::text in (select jsonb_array_elements_text(coalesce(p->'item_ids', '[]'::jsonb)));
    exception when invalid_text_representation then v_before := '{}'::jsonb;
    end;
  end if;

  v_res := sewing_api(p_action, p, v_phone, v_admin);

  if p_action = 'assign' and (v_res->>'ok')::boolean then
    v_order := (p->>'order_id')::uuid;
    select status into v_status from sewing_orders where id = v_order;
    insert into sewing_status_log (order_id, from_status, to_status, reason, actor_phone, event)
    select v_order, v_status, v_status,
           'שורה ' || (b.value->>'line_no') || ': ' || coalesce(b.value->>'ws_name', 'לא שובץ') || ' ← ' || coalesce(ws.name, 'לא שובץ'),
           v_phone, 'assign'
      from jsonb_each(v_before) b
      join sewing_order_items i on i.id = b.key::uuid
      left join sewing_workshops ws on ws.id = i.workshop_id
     where (b.value->>'ws') is distinct from i.workshop_id::text;
    -- Handoffs still out (handed, not returned) to a workshop that no longer has lines of this order.
    select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'workshop_name', ws.name, 'handed_at', h.handed_at,
                                                 'packages_declared', h.packages_declared) order by h.created_at), '[]'::jsonb)
      into v_stale
      from sewing_handoffs h join sewing_workshops ws on ws.id = h.workshop_id
     where h.order_id = v_order and h.handed_at is not null and h.returned_at is null
       and not exists (select 1 from sewing_order_items i where i.order_id = v_order and i.workshop_id = h.workshop_id);
    v_res := jsonb_set(v_res, '{data}', sewing_order_json(v_order) || jsonb_build_object('stale_handoffs', v_stale));
  end if;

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
  foreach f in array array['sewing_order_json(uuid)', 'sewing_gateway(text,text,jsonb)']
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
