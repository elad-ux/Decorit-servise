-- Sewing holidays, per the owner (19 Dec 2026):
-- * ערב יום העצמאות (יום הזיכרון, the day before the moved date) is a day off too.
-- * חול המועד is a day off by default; the office removes days by hand each year as decided.
--   Turns the setting on and adds the chol hamoed days of the years already generated.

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
    (yh - 1,      'ערב יום העצמאות (יום הזיכרון)', 'erev'),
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


update public.sewing_settings set value = '1', updated_at = now(), updated_by = 'migration'
 where key = 'holiday_include_chol_hamoed';

-- The years already generated get the new days now; later years get them when generated.
insert into public.sewing_holidays (day, name, kind, source)
select h.day, h.name, h.kind, 'auto'
  from public.sewing_holiday_years y
  cross join lateral public.sewing_holidays_for_year(y.year) h
 where h.kind = 'chol_hamoed' or h.name like 'ערב יום העצמאות%'
on conflict (day) do nothing;

update public.sewing_orders set due_date = public.sewing_add_business_days(order_date, sewing_days)
 where status not in ('delivered','cancelled');
