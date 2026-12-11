-- 1) Open earlier months: bill a student (or every active student) from an earlier month,
--    so payments made before the portal can be recorded against the right months.
--    Never goes before the current academic year (April). Safe to repeat.
create or replace function fees.open_past_months(p_student uuid default null, p_from date default null)
returns integer
language plpgsql security definer set search_path = fees as $$
declare
  s record;
  ay_start date := (fees.academic_year_start(fees.today_ist()));
  cur date := date_trunc('month', fees.today_ist())::date;
  start_m date;
  m date;
  n int := 0;
begin
  if auth.uid() is not null and not fees.is_admin() then
    raise exception 'Only an admin can open earlier months';
  end if;
  for s in select * from fees.students
           where status = 'active' and (p_student is null or id = p_student) loop
    start_m := greatest(date_trunc('month', coalesce(p_from, s.admission_date))::date, ay_start);
    if s.fee_start_month is null or start_m < s.fee_start_month then
      update fees.students set fee_start_month = start_m where id = s.id;
    end if;
    m := start_m;
    while m <= cur loop
      n := n + fees.generate_dues_for_student(s.id, m);
      m := (m + interval '1 month')::date;
    end loop;
  end loop;
  return n;
end $$;

create or replace function fees.academic_year_start(d date)
returns date language sql immutable as $$
  select make_date(case when extract(month from d) >= 4 then extract(year from d)::int
                        else extract(year from d)::int - 1 end, 4, 1);
$$;

-- 2) A change in the fee structure applies to every month of the current academic year,
--    past months included. Fees someone edited by hand (amount different from the old
--    class amount) and waived fees are left alone. Payments are re-applied automatically
--    (oldest fee first) by the existing dues_changed trigger.
create or replace function fees.trg_class_fee_reprice()
returns trigger
language plpgsql security definer set search_path = fees as $$
declare
  ay_start date := fees.academic_year_start(fees.today_ist());
  h fees.fee_heads%rowtype;
begin
  if tg_op = 'UPDATE' and new.amount is not distinct from old.amount then
    return null;
  end if;
  select * into h from fees.fee_heads where id = new.fee_head_id;

  update fees.dues d
     set amount   = new.amount,
         discount = case when h.discountable then round(new.amount * s.concession_pct / 100, 0) else d.discount end
    from fees.students s
   where s.id = d.student_id
     and s.class_id = new.class_id
     and d.fee_head_id = new.fee_head_id
     and d.period >= ay_start
     and not d.waived
     and (tg_op = 'INSERT' or d.amount = old.amount);
  return null;
end $$;

drop trigger if exists class_fees_reprice on fees.class_fees;
create trigger class_fees_reprice after insert or update of amount on fees.class_fees
for each row execute function fees.trg_class_fee_reprice();

revoke all on function fees.open_past_months(uuid, date) from public, anon;
grant execute on function fees.open_past_months(uuid, date) to authenticated, service_role;

-- 3) Bring this year's bills in line with the current fee structure once
--    (e.g. Euro Junior tuition changed 1,800 → 2,100 after December was billed).
update fees.dues d
   set amount   = cf.amount,
       discount = case when fh.discountable then round(cf.amount * s.concession_pct / 100, 0) else d.discount end
  from fees.students s, fees.class_fees cf, fees.fee_heads fh
 where s.id = d.student_id
   and cf.class_id = s.class_id and cf.fee_head_id = d.fee_head_id
   and fh.id = d.fee_head_id
   and d.period >= fees.academic_year_start(fees.today_ist())
   and not d.waived
   and d.amount <> cf.amount;
