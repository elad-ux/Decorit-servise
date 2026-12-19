-- Sewing: editable calculation allowances, roll widths read from fabric names,
-- and line data for the Excel export.
--
-- 1. The hem / heading allowances in the fabric calculation become settings an
--    admin can change (sewing_settings calc_*). Open draft lines are recalculated
--    when one changes; approved orders keep their quantities.
-- 2. Fabric names that end with a width ("אבידור 3.00") fill the catalog roll
--    width once, and a new or renamed fabric fills it the same way. A width that
--    was already set is never overwritten.
-- 3. sewing_gateway gets 'export_items' (sewing.view) for the export's lines sheet.

-- ---------------------------------------------------------------- 1. allowances
insert into public.sewing_settings (key, value, description) values
  ('calc_curtain_height_add_m',   '0.30', 'וילון (פלדים, שטוח, רינג, סרט כיווץ): תוספת לגובה למכפלה וכותרת. גם הסף לבד גבוה: רוחב הגליל לפחות הגובה ועוד התוספת'),
  ('calc_roman_height_add_m',     '0.25', 'רומי: תוספת לגובה בבד צר, וגם הסף לבד גבוה'),
  ('calc_roman_width_add_m',      '0.30', 'רומי: תוספת לרוחב לכל יחידה'),
  ('calc_faux_roman_width_add_m', '0.18', 'דמוי רומי: תוספת לרוחב לכל יחידה'),
  ('calc_ring_spacing_m',         '0.15', 'רינג: מרווח בין טבעות')
on conflict (key) do nothing;

/** The calculation allowances: from p_item.params when given (tests, preview), else from the settings. */
create or replace function public.sewing_calc_params(p_params jsonb)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'curtain_height_add',   coalesce(nullif(p_params->>'curtain_height_add','')::numeric,   sewing_setting_num('calc_curtain_height_add_m', 0.30)),
    'roman_height_add',     coalesce(nullif(p_params->>'roman_height_add','')::numeric,     sewing_setting_num('calc_roman_height_add_m', 0.25)),
    'roman_width_add',      coalesce(nullif(p_params->>'roman_width_add','')::numeric,      sewing_setting_num('calc_roman_width_add_m', 0.30)),
    'faux_roman_width_add', coalesce(nullif(p_params->>'faux_roman_width_add','')::numeric, sewing_setting_num('calc_faux_roman_width_add_m', 0.18)),
    'ring_spacing',         coalesce(nullif(p_params->>'ring_spacing','')::numeric,         sewing_setting_num('calc_ring_spacing_m', 0.15)))
$$;

/**
 * Fabric / sewing quantity for one line. Mirrors src/lib/sewingCalc.ts —
 * change both together (scripts/sewing-calc-parity.mjs checks them).
 * p_item: {sewing_type, fullness, roll_width_m, split, is_repair, panels:[{width,height,qty}], params?}
 */
create or replace function public.sewing_calc_item(p_item jsonb)
returns jsonb language plpgsql stable set search_path = public, pg_temp as $$
declare
  t text := p_item->>'sewing_type';
  f numeric := coalesce(nullif(p_item->>'fullness','')::numeric, 1);
  w_roll numeric := nullif(p_item->>'roll_width_m','')::numeric;
  parts int := case when p_item->>'split' = 'split' then 2 else 1 end;
  repair boolean := coalesce((p_item->>'is_repair')::boolean, false);
  is_sqm boolean := t in ('roman','roman_soft','roman_double','faux_roman');
  prm jsonb := sewing_calc_params(coalesce(p_item->'params', '{}'::jsonb));
  a_cur numeric := (prm->>'curtain_height_add')::numeric;
  a_rh numeric := (prm->>'roman_height_add')::numeric;
  a_rw numeric := (prm->>'roman_width_add')::numeric;
  a_fr numeric := (prm->>'faux_roman_width_add')::numeric;
  a_ring numeric := (prm->>'ring_spacing')::numeric;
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
      part_rings := ceil(round((w / parts) / a_ring, 4))::int;
      if part_rings % 2 = 1 then part_rings := part_rings + 1; end if;
      rings := rings + part_rings * parts * q;
    end if;

    if repair then continue; end if;

    if t in ('austrian','london') then
      fabric := fabric + w * f * q;
    elsif t = 'faux_roman' then
      fabric := fabric + (w + a_fr) * q;
    elsif t in ('roman','roman_soft','roman_double') then
      if w_roll is null then need_width := true;
      elsif w_roll >= h + a_rh then
        fabric := fabric + (w + a_rw) * q;                       -- railroaded: width + allowance per unit
      else
        widths := ceil(round((w + a_rw) / w_roll, 4))::int;      -- narrow roll: one drop of height + allowance per width
        fabric := fabric + (h + a_rh) * widths * q;
      end if;
    else
      if w_roll is null then need_width := true;
      elsif w_roll >= h + a_cur then
        fabric := fabric + w * f * q;                            -- tall fabric: width x fullness
      else
        widths := ceil(round(w * f / w_roll, 4))::int;
        fabric := fabric + (h + a_cur) * widths * q;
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

-- ---------------------------------------------------------------- 2. widths from names
/** "אבידור 3.00" -> 3.00. Only a number with two decimals at the very end of the name, between 1 and 6 metres. */
create or replace function public.sewing_width_from_name(p_name text)
returns numeric language sql immutable as $$
  select case when w between 1 and 6 then w end
  from (select (substring(btrim(coalesce(p_name, '')) from '\s([0-9]\.[0-9]{2})$'))::numeric w) s
$$;

insert into public.sewing_fabric_widths (fabric_id, roll_width_m, updated_by)
select f.id, sewing_width_from_name(f.name), 'from_name'
  from public.cutting_fabrics f
 where sewing_width_from_name(f.name) is not null
on conflict (fabric_id) do update set roll_width_m = excluded.roll_width_m, updated_by = excluded.updated_by, updated_at = now()
  where public.sewing_fabric_widths.roll_width_m is null;

create or replace function public.sewing_fabric_width_from_name()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare w numeric := sewing_width_from_name(new.name);
begin
  if w is not null then
    insert into sewing_fabric_widths (fabric_id, roll_width_m, updated_by) values (new.id, w, 'from_name')
    on conflict (fabric_id) do update set roll_width_m = excluded.roll_width_m, updated_by = excluded.updated_by, updated_at = now()
      where sewing_fabric_widths.roll_width_m is null;
  end if;
  return null;
end $$;

drop trigger if exists sewing_fabric_width_from_name on public.cutting_fabrics;
create trigger sewing_fabric_width_from_name
  after insert or update of name on public.cutting_fabrics
  for each row execute function public.sewing_fabric_width_from_name();

-- ---------------------------------------------------------------- 3. gateway
/** Entry point called by n8n: session + permission check, then sewing_api. */
create or replace function public.sewing_gateway(p_session_token text, p_action text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_phone text; v_role text; v_key text; v_admin boolean; v_res jsonb;
        p jsonb := coalesce(p_payload, '{}'::jsonb); v_contact uuid; v_order uuid; v_link boolean := false;
        v_val numeric; v_ids uuid[]; v_item uuid; v_n int := 0;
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

  if p_action = 'orderers' then
    return jsonb_build_object('http_status', 200, 'body', jsonb_build_object('ok', true, 'data', sewing_orderers()));
  end if;

  -- Lines of the given orders, for the export's second sheet.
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

  -- Calculation allowances (admin): decimals, then recalculate lines still being edited.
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

  -- A contact picked from the list: its name is the order's customer name.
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

  if v_link and (v_res->>'ok')::boolean then
    v_order := (v_res->'data'->>'id')::uuid;
    if v_contact is null then
      -- Keep the current link while the name still matches it (same-name contacts exist).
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
  foreach f in array array['sewing_calc_params(jsonb)', 'sewing_calc_item(jsonb)', 'sewing_width_from_name(text)',
                           'sewing_gateway(text,text,jsonb)']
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
revoke all on function public.sewing_fabric_width_from_name() from public;
