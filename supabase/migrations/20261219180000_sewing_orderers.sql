-- Sewing orderers list (מזמינים) — one list shared with the distribution list (תפוצה).
--
-- * The orderer picker in the sewing module reads contacts from the broadcast
--   categories "דקורטורים" and "תפירות", plus any contact already linked to a
--   sewing order.
-- * A name typed in sewing that matches no contact is added to broadcast_contacts
--   with no phone and no city, in the category "תפירות", as inactive, so the
--   broadcast team can see it and fill in details when needed.
-- * A contact without a phone can never be active, so it is never sent to.

-- ---------------------------------------------------------------- broadcast_contacts
alter table public.broadcast_contacts alter column phone drop not null;   -- unique (phone) still holds for real numbers

create or replace function public.broadcast_contacts_phone_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.phone := nullif(btrim(coalesce(new.phone, '')), '');
  if new.phone is null then
    new.active := false;        -- no phone, no sending
  end if;
  return new;
end $$;

drop trigger if exists broadcast_contacts_phone_guard on public.broadcast_contacts;
create trigger broadcast_contacts_phone_guard
  before insert or update on public.broadcast_contacts
  for each row execute function public.broadcast_contacts_phone_guard();

insert into public.broadcast_categories (name) values ('תפירות') on conflict (name) do nothing;

-- ---------------------------------------------------------------- sewing_orders link
alter table public.sewing_orders
  add column if not exists customer_contact_id uuid references public.broadcast_contacts(id) on delete set null;
create index if not exists idx_sewing_orders_customer_contact on public.sewing_orders (customer_contact_id);

/** The orderers list: decorators + sewing-added contacts + anyone already on a sewing order. */
create or replace function public.sewing_orderers()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with ids as (
    select cc.contact_id id
      from broadcast_contact_categories cc
      join broadcast_categories cat on cat.id = cc.category_id
     where cat.name in ('דקורטורים', 'תפירות')
    union
    select customer_contact_id from sewing_orders where customer_contact_id is not null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id,
           'name', c.business_name,
           'contact_name', nullif(btrim(coalesce(c.contact_name, '')), ''),
           'city', nullif(btrim(coalesce(c.city, '')), ''),
           'active', c.active,
           'has_phone', c.phone is not null,
           'from_sewing', c.added_via = 'sewing',
           'orders', (select count(*) from sewing_orders o where o.customer_contact_id = c.id))
         order by c.business_name, c.city nulls last), '[]'::jsonb)
    from broadcast_contacts c join ids on ids.id = c.id
$$;

/**
 * Find the contact for a typed name, or add it to the distribution list:
 * no phone, no city, category "תפירות", inactive.
 */
create or replace function public.sewing_orderer_resolve(p_name text, p_phone text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text := btrim(coalesce(p_name, '')); v_id uuid; v_cat uuid;
begin
  if v_name = '' then return null; end if;
  select c.id into v_id
    from broadcast_contacts c
   where lower(regexp_replace(btrim(c.business_name), '\s+', ' ', 'g')) = lower(regexp_replace(v_name, '\s+', ' ', 'g'))
   order by exists (select 1 from broadcast_contact_categories cc join broadcast_categories cat on cat.id = cc.category_id
                     where cc.contact_id = c.id and cat.name in ('דקורטורים', 'תפירות')) desc,
            c.active desc, c.created_at
   limit 1;
  if v_id is not null then return v_id; end if;

  insert into broadcast_categories (name) values ('תפירות') on conflict (name) do nothing;
  select id into v_cat from broadcast_categories where name = 'תפירות';
  insert into broadcast_contacts (business_name, contact_name, phone, city, category, active, opted_out,
                                  source_file, added_via, added_by)
  values (v_name, null, null, null, 'תפירות', false, false, 'sewing', 'sewing', p_phone)
  returning id into v_id;
  insert into broadcast_contact_categories (contact_id, category_id) values (v_id, v_cat) on conflict do nothing;
  return v_id;
end $$;

-- ---------------------------------------------------------------- gateway
/** Entry point called by n8n: session + permission check, then sewing_api; links the orderer on create/update. */
create or replace function public.sewing_gateway(p_session_token text, p_action text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_phone text; v_role text; v_key text; v_admin boolean; v_res jsonb;
        p jsonb := coalesce(p_payload, '{}'::jsonb); v_contact uuid; v_order uuid; v_link boolean := false;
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
    when p_action in ('lookups','list','get','customers_suggest','orderers','factory_load') then 'sewing.view'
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
  foreach f in array array['sewing_orderers()', 'sewing_orderer_resolve(text,text)', 'sewing_gateway(text,text,jsonb)']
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
revoke all on function public.broadcast_contacts_phone_guard() from public;
