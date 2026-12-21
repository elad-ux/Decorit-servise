-- Tests for inventory_gateway on a local scratch database. Invented items only.
--
--   psql -v ON_ERROR_STOP=1 -f scripts/inventory-test-stubs.sql \
--        -f supabase/migrations/20261221120000_inventory_count_stage1.sql \
--        -f scripts/inventory-gateway-test.sql
--
-- Everything runs in one transaction that is rolled back. Never run against production.
\set QUIET on
begin;

-- Fake users: admin, a manager role, a counter, a whatsapp user (will get a personal grant), a cutter.
insert into authorized_users (phone, name, role) values
  ('t-admin', 'מנהל בדיקה', 'admin'),
  ('t-mgr', 'מנהל מלאי', 'stockmgr'),
  ('t-c1', 'סופר א', 'counter'),
  ('t-c2', 'סופר ב', 'counter'),
  ('t-wa', 'וואטסאפ', 'whatsapp'),
  ('t-cut', 'גוזר', 'cutter');
insert into role_permissions (role, feature_key) values ('stockmgr', 'inventory.manage') on conflict do nothing;
insert into dashboard_sessions (phone, role, session_token, expires_at)
select phone, role, 'tok-' || phone, now() + interval '1 hour' from authorized_users where phone like 't-%';

create function pg_temp.call(p_tok text, p_action text, p_payload jsonb default '{}') returns jsonb
language sql as $$ select inventory_gateway(p_tok, p_action, p_payload) $$;
create function pg_temp.ok(r jsonb) returns jsonb language plpgsql as $$
begin
  if (r->>'http_status')::int <> 200 then raise exception 'expected 200, got %', r; end if;
  return r->'body'->'data';
end $$;
create function pg_temp.status(r jsonb) returns int language sql as $$ select (r->>'http_status')::int $$;
create function pg_temp.uid() returns text language sql as $$ select gen_random_uuid()::text $$;

-- ------------------------------------------------------------ import (invented catalog)
do $$
declare r jsonb; imp text; s jsonb;
begin
  -- 7 rows in 2 chunks. Columns: key, name, foreign, barcode, sort, model, color, size, stop, show, defective
  r := pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', '{"step":"begin","expected_rows":7}'));
  imp := r->>'import_id';
  perform pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', jsonb_build_object('step','chunk','import_id',imp,'rows', jsonb_build_array(
    jsonb_build_array('T-100', 'כרית בדיקה כחול', null, '2000000000015', '10', 'דגם א', 'כחול', '45', null, '1', null),
    jsonb_build_array('T-101', 'כרית בדיקה אדום', null, '2000000000015', '10', 'דגם א', 'אדום', '45', null, '1', null),
    jsonb_build_array('T-102', 'וילון בדיקה', null, '2000000000022', '20', null, 'לבן', null, null, '1', null),
    jsonb_build_array('T-103', 'פריט בדיקה לבירור', null, '2000000000039', '9999', null, null, null, null, null, null)))));
  -- Incomplete import: summary says not complete, commit refuses and nothing is inactivated.
  s := pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', jsonb_build_object('step','summary','import_id',imp)));
  assert (s->>'complete')::boolean = false, 'incomplete import reported complete';
  r := pg_temp.call('tok-t-admin', 'items_import', jsonb_build_object('step','commit','import_id',imp));
  assert pg_temp.status(r) = 400, 'commit of incomplete import must fail';
  perform pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', jsonb_build_object('step','chunk','import_id',imp,'rows', jsonb_build_array(
    jsonb_build_array('T-104', 'פריט בדיקה מבוטל', null, '2000000000046', '30', 'דגם ב', 'ירוק', 'L', null, null, null),
    jsonb_build_array('T-105', null, null, '2000000000053', '30', null, null, null, null, null, null),
    jsonb_build_array('T-777-A', 'פריט בדיקה עם אות', null, null, '40', null, null, null, null, null, null)))));
  s := pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', jsonb_build_object('step','summary','import_id',imp)));
  assert (s->>'complete')::boolean, 'complete import';
  assert (s->>'active')::int = 4 and (s->>'review')::int = 1 and (s->>'inactive')::int = 2, 'status split ' || s;
  assert (s->>'active_with_barcode')::int = 3 and (s->>'active_without_barcode')::int = 1, 'barcode split ' || s;
  perform pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', jsonb_build_object('step','commit','import_id',imp)));
  assert (select item_status from inventory_items where item_key = 'T-103') = 'review';
  assert (select item_status from inventory_items where item_key = 'T-104') = 'inactive';
  assert (select item_status from inventory_items where item_key = 'T-105') = 'inactive';
  assert (select barcode from inventory_items where item_key = 'T-777-A') is null;
end $$;

-- ------------------------------------------------------------ permissions
do $$
declare r jsonb;
begin
  -- No inventory key at all: 403 on everything, also reads.
  assert pg_temp.status(pg_temp.call('tok-t-cut', 'counts_list')) = 403, 'cutter counts_list';
  assert pg_temp.status(pg_temp.call('tok-t-wa', 'lines_push', '{"ops":[]}')) = 403, 'whatsapp before grant';
  -- Counter: 403 on every manage and admin action.
  assert pg_temp.status(pg_temp.call('tok-t-c1', 'count_create')) = 403;
  assert pg_temp.status(pg_temp.call('tok-t-c1', 'item_edit', '{"item_key":"T-103","custom_name":"x"}')) = 403, 'counter item_edit';
  assert pg_temp.status(pg_temp.call('tok-t-c1', 'export_data', '{}')) = 403;
  assert pg_temp.status(pg_temp.call('tok-t-c1', 'count_summary', '{}')) = 403;
  assert pg_temp.status(pg_temp.call('tok-t-c1', 'items_import', '{"step":"begin","expected_rows":1}')) = 403;
  assert pg_temp.status(pg_temp.call('tok-t-c1', 'user_grant_set', '{}')) = 403;
  assert pg_temp.status(pg_temp.call('tok-t-mgr', 'user_grant_set', '{}')) = 403, 'only admin grants';
  -- Unknown action / bad token.
  assert pg_temp.status(pg_temp.call('tok-t-c1', 'nope')) = 400;
  assert pg_temp.status(pg_temp.call('bad-token', 'counts_list')) = 401;
  -- Personal grant for the whatsapp user.
  perform pg_temp.ok(pg_temp.call('tok-t-admin', 'user_grant_set',
    jsonb_build_object('user_id', (select id from authorized_users where phone = 't-wa'), 'feature_key', 'inventory.count', 'enabled', true)));
  assert pg_temp.status(pg_temp.call('tok-t-wa', 'counts_list')) = 200, 'whatsapp after grant';
  assert pg_temp.status(pg_temp.call('tok-t-wa', 'count_create')) = 403, 'grant gives count only';
  assert exists (select 1 from broadcast_activity_log where action = 'grant_user_permission'), 'grant logged';
  -- Only inventory.count can be granted this way.
  r := pg_temp.call('tok-t-admin', 'user_grant_set',
    jsonb_build_object('user_id', (select id from authorized_users where phone = 't-wa'), 'feature_key', 'inventory.manage', 'enabled', true));
  assert pg_temp.status(r) = 400, 'manage cannot be granted';
  r := pg_temp.ok(pg_temp.call('tok-t-wa', 'me'));
  assert (r->>'can_count')::boolean and not (r->>'can_manage')::boolean;
end $$;

-- ------------------------------------------------------------ counting flow
create temp table t_ids (k text primary key, v text);
do $$
declare r jsonb; cid text; l1 text; l4 text; lset text;
begin
  r := pg_temp.ok(pg_temp.call('tok-t-mgr', 'count_create', '{"count_date":"2026-12-21","note":"בדיקה"}'));
  cid := r->>'id';
  insert into t_ids values ('count', cid);
  -- Counter sees the open count.
  assert jsonb_array_length(pg_temp.ok(pg_temp.call('tok-t-c1', 'counts_list'))) = 1;

  -- Zones: c1 claims 1; c2 on zone 1 gets a conflict with c1's name, then joins after confirming.
  assert pg_temp.ok(pg_temp.call('tok-t-c1', 'zone_claim', jsonb_build_object('count_id', cid, 'zone', '1')))->>'status' = 'claimed';
  r := pg_temp.ok(pg_temp.call('tok-t-c2', 'zone_claim', jsonb_build_object('count_id', cid, 'zone', '1')));
  assert r->>'status' = 'conflict' and r->>'claimed_by_name' = 'סופר א', 'zone conflict ' || r;
  assert pg_temp.ok(pg_temp.call('tok-t-c2', 'zone_claim', jsonb_build_object('count_id', cid, 'zone', '1', 'force', true)))->>'status' = 'joined';

  -- One shot = 1, three shots = 3.
  l1 := pg_temp.uid();
  r := pg_temp.ok(pg_temp.call('tok-t-c1', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','scan','uid',l1,'id',l1,'count_id',cid,'zone','1','item_key','T-102','barcode','2000000000022')))));
  assert (r->'results'->0->>'ok')::boolean, 'first scan ' || r;
  perform pg_temp.ok(pg_temp.call('tok-t-c1', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','scan','uid','a','id',pg_temp.uid(),'count_id',cid,'zone','1','item_key','T-102','barcode','2000000000022'),
    jsonb_build_object('op','scan','uid','b','id',pg_temp.uid(),'count_id',cid,'zone','1','item_key','T-102','barcode','2000000000022')))));
  assert (select sum(quantity) from inventory_count_lines where count_id = cid::uuid and item_key = 'T-102' and voided_at is null) = 3;

  -- Correction: total in the zone = 10 (one set line, three scans voided as replaced), then one more shot = 11.
  lset := pg_temp.uid();
  perform pg_temp.ok(pg_temp.call('tok-t-c1', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','set','uid',lset,'id',lset,'count_id',cid,'zone','1','item_key','T-102','barcode','2000000000022','quantity',10)))));
  assert (select sum(quantity) from inventory_count_lines where count_id = cid::uuid and item_key = 'T-102' and voided_at is null) = 10;
  l4 := pg_temp.uid();
  perform pg_temp.ok(pg_temp.call('tok-t-c1', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','scan','uid',l4,'id',l4,'count_id',cid,'zone','1','item_key','T-102','barcode','2000000000022')))));
  assert (select sum(quantity) from inventory_count_lines where count_id = cid::uuid and item_key = 'T-102' and voided_at is null) = 11;
  -- Undo last shot = back to 10.
  perform pg_temp.ok(pg_temp.call('tok-t-c1', 'line_void', jsonb_build_object('line_id', l4)));
  assert (select sum(quantity) from inventory_count_lines where count_id = cid::uuid and item_key = 'T-102' and voided_at is null) = 10;
  -- The summary still counts the three replaced shots as scans, and marks the row as edited.
  r := pg_temp.ok(pg_temp.call('tok-t-mgr', 'count_summary', jsonb_build_object('count_id', cid)));
  assert (select (x->>'scans')::int from jsonb_array_elements(r->'rows') x where x->>'item_key' = 'T-102' and x->>'zone' = '1') = 3, 'scans ' || r;
  assert (select (x->>'edited')::boolean from jsonb_array_elements(r->'rows') x where x->>'item_key' = 'T-102' and x->>'zone' = '1');

  -- Same item in another zone adds up (c2 in zone 2), and c2's own correction never touches c1's lines.
  perform pg_temp.ok(pg_temp.call('tok-t-c2', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','scan','uid','c','id',pg_temp.uid(),'count_id',cid,'zone','2','item_key','T-102','barcode','2000000000022'),
    jsonb_build_object('op','scan','uid','d','id',pg_temp.uid(),'count_id',cid,'zone','2','item_key','T-102','barcode','2000000000022')))));
  perform pg_temp.ok(pg_temp.call('tok-t-c2', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','set','uid','e','id',pg_temp.uid(),'count_id',cid,'zone','1','item_key','T-102','barcode','2000000000022','quantity',0)))));
  assert (select sum(quantity) from inventory_count_lines where count_id = cid::uuid and item_key = 'T-102' and voided_at is null) = 12,
    'c2 correction must not touch c1 lines';
  -- Names on lines are right.
  assert (select count(*) from inventory_count_lines where count_id = cid::uuid and zone = '2' and created_by = 't-c2') = 2;
  -- c1 sees c2's quantity in "elsewhere".
  r := pg_temp.ok(pg_temp.call('tok-t-c1', 'lines_list', jsonb_build_object('count_id', cid)));
  assert (select sum((x->>'quantity')::numeric) from jsonb_array_elements(r->'elsewhere') x where x->>'item_key' = 'T-102') = 2;
  assert jsonb_array_length(r->'mine') = 1, 'c1 mine = the set line ' || (r->'mine');

  insert into t_ids values ('lset', lset);
end $$;

do $$
begin
  -- A counter cannot void someone else's line.
  assert pg_temp.status(pg_temp.call('tok-t-c2', 'line_void',
    jsonb_build_object('line_id', (select v from t_ids where k = 'lset')))) = 400, 'void other';
end $$;

do $$
declare r jsonb; cid text := (select v from t_ids where k = 'count'); ids text[]; ops jsonb := '[]'; i int;
begin
  -- Quantities: 0 and 1.5 are saved; negative and 4 decimals are rejected.
  r := pg_temp.ok(pg_temp.call('tok-t-c1', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','set','uid','q0','id',pg_temp.uid(),'count_id',cid,'zone','3','item_key','T-100','barcode','2000000000015','quantity',0),
    jsonb_build_object('op','set','uid','q15','id',pg_temp.uid(),'count_id',cid,'zone','3','item_key','T-101','barcode','2000000000015','quantity',1.5),
    jsonb_build_object('op','set','uid','qneg','id',pg_temp.uid(),'count_id',cid,'zone','3','item_key','T-101','barcode','2000000000015','quantity',-1),
    jsonb_build_object('op','set','uid','q4','id',pg_temp.uid(),'count_id',cid,'zone','3','item_key','T-101','barcode','2000000000015','quantity',1.2345),
    jsonb_build_object('op','scan','uid','nobc','id',pg_temp.uid(),'count_id',cid,'zone','3','item_key','T-101','barcode',''),
    jsonb_build_object('op','scan','uid','badkey','id',pg_temp.uid(),'count_id',cid,'zone','3','item_key','NO-SUCH','barcode','123')))));
  assert (select (x->>'ok')::boolean from jsonb_array_elements(r->'results') x where x->>'uid' = 'q0');
  assert (select (x->>'ok')::boolean from jsonb_array_elements(r->'results') x where x->>'uid' = 'q15');
  assert not (select (x->>'ok')::boolean from jsonb_array_elements(r->'results') x where x->>'uid' = 'qneg');
  assert not (select (x->>'ok')::boolean from jsonb_array_elements(r->'results') x where x->>'uid' = 'q4');
  assert not (select (x->>'ok')::boolean from jsonb_array_elements(r->'results') x where x->>'uid' = 'nobc'), 'line without barcode';
  assert not (select (x->>'ok')::boolean from jsonb_array_elements(r->'results') x where x->>'uid' = 'badkey');
  assert (select quantity from inventory_count_lines where count_id = cid::uuid and item_key = 'T-101' and voided_at is null) = 1.5;
  assert (select quantity from inventory_count_lines where count_id = cid::uuid and item_key = 'T-100' and voided_at is null) = 0;

  -- Offline queue: 5 lines sent twice (a resend after reconnect) = 5 lines, no duplicates.
  for i in 1..5 loop
    ids := ids || pg_temp.uid();
    ops := ops || jsonb_build_array(jsonb_build_object('op','scan','uid',ids[i],'id',ids[i],'count_id',cid,'zone','4',
                                                       'item_key','T-103','barcode','2000000000039','at', now()::text));
  end loop;
  perform pg_temp.ok(pg_temp.call('tok-t-wa', 'lines_push', jsonb_build_object('ops', ops)));
  r := pg_temp.ok(pg_temp.call('tok-t-wa', 'lines_push', jsonb_build_object('ops', ops)));
  assert (select bool_and((x->>'dup')::boolean) from jsonb_array_elements(r->'results') x), 'resend marked dup';
  assert (select count(*) from inventory_count_lines where count_id = cid::uuid and zone = '4') = 5;

  -- Unknown barcode: saved as an unidentified line with a note; manager assigns it to an item.
  perform pg_temp.ok(pg_temp.call('tok-t-c1', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','scan','uid','u1','id',pg_temp.uid(),'count_id',cid,'zone','1','barcode','9990000000001'),
    jsonb_build_object('op','scan','uid','u2','id',pg_temp.uid(),'count_id',cid,'zone','1','barcode','9990000000001'),
    jsonb_build_object('op','note','uid','n1','count_id',cid,'barcode','9990000000001','note','כרית אפור')))));
  r := pg_temp.ok(pg_temp.call('tok-t-mgr', 'count_summary', jsonb_build_object('count_id', cid)));
  assert (select x->>'note' from jsonb_array_elements(r->'rows') x where x->>'barcode' = '9990000000001') = 'כרית אפור';
  assert (select (x->>'quantity')::numeric from jsonb_array_elements(r->'rows') x where x->>'barcode' = '9990000000001') = 2;
  r := pg_temp.ok(pg_temp.call('tok-t-mgr', 'line_assign_item', '{"barcode":"9990000000001","item_key":"T-100"}'));
  assert (r->>'relinked_lines')::int = 2;
  assert (select count(*) from inventory_count_lines where scanned_barcode = '9990000000001' and item_key = 'T-100' and voided_at is null) = 2;
  assert (select item_key from inventory_barcode_links where barcode = '9990000000001') = 'T-100';
  r := pg_temp.ok(pg_temp.call('tok-t-c1', 'items_version'));
  assert jsonb_array_length(r->'links') = 1;

  -- Manager correction across counters, and delete.
  perform pg_temp.ok(pg_temp.call('tok-t-mgr', 'zone_item_set', jsonb_build_object('count_id',cid,'zone','4','item_key','T-103','quantity',7)));
  assert (select sum(quantity) from inventory_count_lines where count_id = cid::uuid and zone = '4' and voided_at is null) = 7;
  perform pg_temp.ok(pg_temp.call('tok-t-mgr', 'zone_item_set', jsonb_build_object('count_id',cid,'zone','4','item_key','T-103','quantity',null)));
  assert (select count(*) from inventory_count_lines where count_id = cid::uuid and zone = '4' and voided_at is null) = 0;

  -- Zone done and release.
  perform pg_temp.ok(pg_temp.call('tok-t-c1', 'zone_done', jsonb_build_object('count_id', cid, 'zone', '1')));
  r := pg_temp.ok(pg_temp.call('tok-t-c2', 'zone_claim', jsonb_build_object('count_id', cid, 'zone', '1')));
  assert r->>'status' = 'conflict' and r->>'zone_status' = 'done';
  perform pg_temp.ok(pg_temp.call('tok-t-mgr', 'zone_release', jsonb_build_object('count_id', cid, 'zone', '1')));
  assert not exists (select 1 from inventory_count_zones where count_id = cid::uuid and zone = '1');
end $$;

-- ------------------------------------------------------------ item edit survives re-import; export keeps the original name
do $$
declare r jsonb; imp text; cid text := (select v from t_ids where k = 'count');
begin
  perform pg_temp.ok(pg_temp.call('tok-t-mgr', 'item_edit', '{"item_key":"T-104","custom_name":"כרית ירוקה L","status_override":"active"}'));
  -- A name alone does not make an item active.
  perform pg_temp.ok(pg_temp.call('tok-t-mgr', 'item_edit', '{"item_key":"T-105","custom_name":"שם בלבד"}'));
  assert (select coalesce(status_override, item_status) from inventory_items where item_key = 'T-105') = 'inactive';
  -- Re-import without T-105 and with T-104 renamed in Hashavshevet.
  r := pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', '{"step":"begin","expected_rows":6}'));
  imp := r->>'import_id';
  perform pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', jsonb_build_object('step','chunk','import_id',imp,'rows', jsonb_build_array(
    jsonb_build_array('T-100', 'כרית בדיקה כחול', null, '2000000000015', '10', 'דגם א', 'כחול', '45', null, '1', null),
    jsonb_build_array('T-101', 'כרית בדיקה אדום', null, '2000000000015', '10', 'דגם א', 'אדום', '45', null, '1', null),
    jsonb_build_array('T-102', 'וילון בדיקה', null, '2000000000022', '20', null, 'לבן', null, null, '1', null),
    jsonb_build_array('T-103', 'פריט בדיקה לבירור', null, '2000000000039', '9999', null, null, null, null, null, null),
    jsonb_build_array('T-104', 'פריט בדיקה מבוטל 2', null, '2000000000046', '30', 'דגם ב', 'ירוק', 'L', null, null, null),
    jsonb_build_array('T-777-A', 'פריט בדיקה עם אות', null, null, '40', null, null, null, null, null, null)))));
  r := pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', jsonb_build_object('step','summary','import_id',imp)));
  assert (r->>'kept_custom_name')::int = 1 and (r->>'kept_status_override')::int = 1, 'summary kept ' || r;
  perform pg_temp.ok(pg_temp.call('tok-t-admin', 'items_import', jsonb_build_object('step','commit','import_id',imp)));
  assert (select custom_name from inventory_items where item_key = 'T-104') = 'כרית ירוקה L', 'custom name kept';
  assert (select status_override from inventory_items where item_key = 'T-104') = 'active', 'override kept';
  assert (select item_name from inventory_items where item_key = 'T-104') = 'פריט בדיקה מבוטל 2', 'original name updated';
  assert (select item_status from inventory_items where item_key = 'T-105') = 'inactive', 'missing item inactive';
  assert exists (select 1 from inventory_items where item_key = 'T-105'), 'missing item not deleted';
  -- The counter's catalog shows the custom name, with the original as the 7th field.
  r := pg_temp.ok(pg_temp.call('tok-t-c1', 'items_page', '{"limit":5000}'));
  assert (select x->>1 from jsonb_array_elements(r->'items') x where x->>0 = 'T-104') = 'כרית ירוקה L';
  assert (select x->>6 from jsonb_array_elements(r->'items') x where x->>0 = 'T-104') = 'פריט בדיקה מבוטל 2';
  assert (select x->>5 from jsonb_array_elements(r->'items') x where x->>0 = 'T-104') = 'active';
  -- Paging.
  r := pg_temp.ok(pg_temp.call('tok-t-c1', 'items_page', '{"limit":2}'));
  assert jsonb_array_length(r->'items') = 2 and r->>'next' is not null;
  -- Export data: item_name is the Hashavshevet name (the Excel uses it), custom name separate.
  perform pg_temp.ok(pg_temp.call('tok-t-c1', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','scan','uid','x','id',pg_temp.uid(),'count_id',cid,'zone','5','item_key','T-104','barcode','2000000000046')))));
  r := pg_temp.ok(pg_temp.call('tok-t-mgr', 'export_data', jsonb_build_object('count_id', cid)));
  assert (select x->>'item_name' from jsonb_array_elements(r->'rows') x where x->>'item_key' = 'T-104') = 'פריט בדיקה מבוטל 2';
  assert (select exported_at from inventory_counts where id = cid::uuid) is not null;
  -- Items screen: scanned items first.
  r := pg_temp.ok(pg_temp.call('tok-t-mgr', 'items_search', '{"status":"nonactive"}'));
  assert (r->0->>'scanned')::boolean, 'scanned first ' || r;
  assert (select count(*) from jsonb_array_elements(r) x where x->>'item_key' = 'T-105') = 1;
end $$;

-- ------------------------------------------------------------ closed count, deactivated user, cascade
do $$
declare r jsonb; cid text := (select v from t_ids where k = 'count');
begin
  perform pg_temp.ok(pg_temp.call('tok-t-mgr', 'count_close', jsonb_build_object('count_id', cid)));
  r := pg_temp.ok(pg_temp.call('tok-t-c1', 'lines_push', jsonb_build_object('ops', jsonb_build_array(
    jsonb_build_object('op','scan','uid','closed','id',pg_temp.uid(),'count_id',cid,'zone','1','item_key','T-102','barcode','2000000000022')))));
  assert not (r->'results'->0->>'ok')::boolean and r->'results'->0->>'error' like '%סגורה%', 'closed count rejects ' || r;
  assert pg_temp.status(pg_temp.call('tok-t-c1', 'zone_claim', jsonb_build_object('count_id', cid, 'zone', '9'))) = 400;
  -- A counter does not see closed counts.
  assert jsonb_array_length(pg_temp.ok(pg_temp.call('tok-t-c1', 'counts_list'))) = 0, 'counter sees only open counts';
  assert jsonb_array_length(pg_temp.ok(pg_temp.call('tok-t-mgr', 'counts_list'))) = 1;
  perform pg_temp.ok(pg_temp.call('tok-t-mgr', 'count_reopen', jsonb_build_object('count_id', cid)));
  -- Deactivated user: 401 at once, even with a live session.
  update authorized_users set active = false where phone = 't-c2';
  assert pg_temp.status(pg_temp.call('tok-t-c2', 'counts_list')) = 401, 'inactive user';
  -- Role changed away from counter: 403 at once (the role is read from authorized_users).
  update authorized_users set role = 'cutter' where phone = 't-c1';
  assert pg_temp.status(pg_temp.call('tok-t-c1', 'counts_list')) = 403, 'role change applies immediately';
  -- Deleting a user deletes their grants.
  delete from authorized_users where phone = 't-wa';
  assert not exists (select 1 from user_feature_grants g left join authorized_users u on u.id = g.user_id where u.id is null);
end $$;

-- ------------------------------------------------------------ only service_role can execute
do $$
begin
  assert not has_function_privilege('anon', 'public.inventory_gateway(text,text,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.inventory_gateway(text,text,jsonb)', 'execute');
  assert has_function_privilege('service_role', 'public.inventory_gateway(text,text,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.inventory_api(text,jsonb,text,text,uuid,boolean,boolean,boolean)', 'execute');
  assert (select bool_and(relrowsecurity) from pg_class where relname like 'inventory\_%' and relkind = 'r');
  assert (select relrowsecurity from pg_class where relname = 'user_feature_grants');
end $$;

\echo 'inventory gateway tests: all passed'
rollback;
