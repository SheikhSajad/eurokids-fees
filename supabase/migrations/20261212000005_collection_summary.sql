-- EuroKids Kreeri — Fee Management
-- 5. Collection summary for any period (dashboard period filter)
-- p_from / p_to are inclusive dates; pass null for p_from to mean "since the first fee or payment".

create or replace function fees.collection_summary(p_from date default null, p_to date default null)
returns jsonb
language sql stable security definer set search_path = fees as $$
  with b as (
    select coalesce(p_from,
                    least((select min(paid_on) from fees.payments where not cancelled),
                          (select min(period) from fees.dues)),
                    date_trunc('month', fees.today_ist())::date) as f,
           coalesce(p_to, fees.today_ist()) as t
  ),
  pay as (select p.* from fees.payments p, b where not p.cancelled and p.paid_on between b.f and b.t)
  select jsonb_build_object(
    'from', b.f,
    'to', b.t,
    'collected', coalesce((select sum(amount) from pay), 0),
    'receipts',  (select count(*) from pay),
    'by_method', coalesce((select jsonb_object_agg(method, total)
                           from (select method, sum(amount) as total from pay group by method) x), '{}'::jsonb),
    'billed',    coalesce((select sum(net) from fees.dues_status
                           where not waived and period between date_trunc('month', b.f)::date and b.t), 0),
    'months',    coalesce((select jsonb_agg(x order by x.month) from (
                   select m::date as month,
                          coalesce((select sum(net) from fees.dues_status
                                    where not waived and period = m::date), 0) as billed,
                          coalesce((select sum(amount) from pay
                                    where date_trunc('month', paid_on) = m), 0) as collected
                   from generate_series(date_trunc('month', b.f), date_trunc('month', b.t), interval '1 month') m
                 ) x), '[]'::jsonb)
  )
  from b
  where auth.uid() is null or fees.is_staff();
$$;

revoke execute on function fees.collection_summary(date, date) from anon, public;
grant execute on function fees.collection_summary(date, date) to authenticated, service_role;
