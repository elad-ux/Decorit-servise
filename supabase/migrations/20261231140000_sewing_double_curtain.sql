-- Sewing: double curtain (וילון כפול) = a fabric and a lining (בטנה) sewn together
-- at the head, per the owner and the office (31 Dec 2026).
--
-- * One line, one sewing type and one width; the lining has its own fabric, color
--   and fullness (e.g. fabric × 3, lining × 1.2), and may have its own hem and
--   height (panels[].lining_height; absent = same height as the fabric).
-- * The lining quantity uses the same formula with the lining's fullness and its
--   catalog roll width. Wall metres / m² and rings are counted once, on the line.
-- * Existing lines are unchanged (is_double = false).
--
-- The large functions are patched in place: each edit names the exact text it
-- replaces and the migration stops if that text is not found exactly once.

alter table public.sewing_order_items
  add column if not exists is_double        boolean not null default false,
  add column if not exists lining_fabric_id uuid references public.cutting_fabrics(id),
  add column if not exists lining_color_id  uuid references public.cutting_fabric_colors(id),
  add column if not exists lining_fullness  numeric(3,2) check (lining_fullness between 1 and 4),
  add column if not exists lining_hem       text check (lining_hem in ('10','5','min','none')),
  add column if not exists lining_qty_calc  numeric(7,2),
  add column if not exists lining_qty_final numeric(7,2);

alter table public.sewing_order_items drop constraint if exists sewing_order_items_double_check;
alter table public.sewing_order_items add constraint sewing_order_items_double_check
  check (not is_double or (lining_fabric_id is not null and lining_color_id is not null and lining_fullness is not null));

/** Recompute *_calc for one line, and for its lining when the curtain is double. */
create or replace function public.sewing_recalc_item(p_item_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r sewing_order_items; c jsonb; w numeric; lc jsonb; lw numeric; v_note text;
begin
  select * into r from sewing_order_items where id = p_item_id;
  w := r.roll_width_m;
  if w is null and r.fabric_id is not null and not r.customer_fabric then
    select coalesce(effective_width_m, roll_width_m) into w from sewing_fabric_widths where fabric_id = r.fabric_id;
  end if;
  c := sewing_calc_item(jsonb_build_object('sewing_type', r.sewing_type, 'fullness', r.fullness, 'roll_width_m', w,
                                           'split', r.split, 'is_repair', r.is_repair, 'panels', r.panels));
  v_note := c->>'note';
  if r.is_double then
    select coalesce(effective_width_m, roll_width_m) into lw from sewing_fabric_widths where fabric_id = r.lining_fabric_id;
    lc := sewing_calc_item(jsonb_build_object('sewing_type', r.sewing_type, 'fullness', r.lining_fullness, 'roll_width_m', lw,
                                              'split', r.split, 'is_repair', r.is_repair,
                                              'panels', (select jsonb_agg(x.pnl || jsonb_build_object('height', coalesce(nullif(x.pnl->'lining_height', 'null'::jsonb), x.pnl->'height')) order by x.n)
                                                           from jsonb_array_elements(r.panels) with ordinality x(pnl, n))));
    if (lc->>'fabric_qty') is null then
      v_note := concat_ws(' · ', v_note, 'בטנה: ' || coalesce(lc->>'note', 'לא חושב'));
    end if;
  end if;
  update sewing_order_items set
    fabric_qty_calc = (c->>'fabric_qty')::numeric,
    lining_qty_calc = (lc->>'fabric_qty')::numeric,
    sewing_qty_calc = (c->>'sewing_qty')::numeric,
    sewing_unit     = c->>'sewing_unit',
    rings_calc      = (c->>'rings')::int,
    calc_note       = v_note,
    updated_at      = now()
  where id = p_item_id;
end $$;

do $mig$
declare
  e record; v_def text; v_fn text; v_n int;
begin
  for e in select * from (values
    -- order card: names of the lining
    ('sewing_order_json(uuid)',
     $a$'fabric_name', f.name, 'color_name', c.color_name, 'color_in_stock', c.in_stock,$a$,
     $b$'fabric_name', f.name, 'color_name', c.color_name, 'color_in_stock', c.in_stock,
               'lining_fabric_name', (select lf.name from cutting_fabrics lf where lf.id = i.lining_fabric_id),
               'lining_color_name', (select lc.color_name from cutting_fabric_colors lc where lc.id = i.lining_color_id),
               'lining_color_in_stock', (select lc.in_stock from cutting_fabric_colors lc where lc.id = i.lining_color_id),$b$),
    -- orders list: fabric total includes linings
    ('sewing_api(text,jsonb,text,boolean)',
     $a$sum(coalesce(i.fabric_qty_final, i.fabric_qty_calc, 0))$a$,
     $b$sum(coalesce(i.fabric_qty_final, i.fabric_qty_calc, 0) + coalesce(i.lining_qty_final, i.lining_qty_calc, 0))$b$),
    -- saving a line
    ('sewing_api(text,jsonb,text,boolean)',
     $a$    select * into v_ws from sewing_workshops where id = case$a$,
     $b$    if coalesce((p->>'is_double')::boolean, false) then
      if not exists (select 1 from cutting_fabric_colors where id = nullif(p->>'lining_color_id','')::uuid
                        and fabric_id = nullif(p->>'lining_fabric_id','')::uuid) then
        return jsonb_build_object('ok', false, 'error', 'וילון כפול: חסר בד וצבע לבטנה');
      end if;
      if coalesce(nullif(p->>'lining_fullness','')::numeric, 0) not between 1 and 4 then
        return jsonb_build_object('ok', false, 'error', 'וילון כפול: פ'' של הבטנה צריך להיות בין 1 ל-4');
      end if;
    end if;
    select * into v_ws from sewing_workshops where id = case$b$),
    ('sewing_api(text,jsonb,text,boolean)',
     $a$      fabric_qty_final = nullif(p->>'fabric_qty_final','')::numeric,$a$,
     $b$      fabric_qty_final = nullif(p->>'fabric_qty_final','')::numeric,
      is_double        = coalesce((p->>'is_double')::boolean, false),
      lining_fabric_id = case when coalesce((p->>'is_double')::boolean, false) then nullif(p->>'lining_fabric_id','')::uuid end,
      lining_color_id  = case when coalesce((p->>'is_double')::boolean, false) then nullif(p->>'lining_color_id','')::uuid end,
      lining_fullness  = case when coalesce((p->>'is_double')::boolean, false) then nullif(p->>'lining_fullness','')::numeric end,
      lining_hem       = case when coalesce((p->>'is_double')::boolean, false) then nullif(p->>'lining_hem','') end,
      lining_qty_final = case when coalesce((p->>'is_double')::boolean, false) then nullif(p->>'lining_qty_final','')::numeric end,$b$),
    -- a new catalog width also refreshes lines that use the fabric as a lining
    ('sewing_api(text,jsonb,text,boolean)',
     $a$where i.fabric_id = (p->>'fabric_id')::uuid and i.roll_width_m is null and$a$,
     $b$where ((i.fabric_id = (p->>'fabric_id')::uuid and i.roll_width_m is null)
                    or (i.is_double and i.lining_fabric_id = (p->>'fabric_id')::uuid)) and$b$),
    -- Excel export
    ('sewing_gateway(text,text,jsonb)',
     $a$'is_repair', i.is_repair, 'split', i.split,$a$,
     $b$'is_repair', i.is_repair, 'split', i.split, 'is_double', i.is_double,
               'lining_fabric_name', (select lf.name from cutting_fabrics lf where lf.id = i.lining_fabric_id),
               'lining_color_name', (select lc.color_name from cutting_fabric_colors lc where lc.id = i.lining_color_id),
               'lining_fullness', i.lining_fullness, 'lining_qty', coalesce(i.lining_qty_final, i.lining_qty_calc),$b$)
  ) as t(fn, old_text, new_text) loop
    v_fn := 'public.' || e.fn;
    v_def := pg_get_functiondef(v_fn::regprocedure);
    if position(e.new_text in v_def) > 0 then continue; end if;  -- already applied
    v_n := (length(v_def) - length(replace(v_def, e.old_text, ''))) / length(e.old_text);
    if v_n <> 1 then raise exception 'sewing double curtain: expected one match in %, found %: %', e.fn, v_n, e.old_text; end if;
    execute replace(v_def, e.old_text, e.new_text);
  end loop;
end $mig$;
