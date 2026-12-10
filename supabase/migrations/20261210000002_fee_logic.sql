-- EuroKids Kreeri — Fee Management
-- 2. Fee logic: dues generation, payments, FIFO allocation, receipts, reminders

-- Today's date in Kashmir (server runs in UTC)
create or replace function fees.today_ist() returns date
language sql stable as $$ select (now() at time zone 'Asia/Kolkata')::date $$;

-- Indian academic year, April–March: 2026-12-10 -> '2026-27'
create or replace function fees.academic_year(d date) returns text
language sql immutable as $$
  select case when extract(month from d) >= 4
              then extract(year from d)::int || '-' || lpad(((extract(year from d)::int + 1) % 100)::text, 2, '0')
              else (extract(year from d)::int - 1) || '-' || lpad((extract(year from d)::int % 100)::text, 2, '0')
         end;
$$;

-- EKK/2026-27/0001 — gap-free, safe under concurrent use
create or replace function fees.next_receipt_no(d date) returns text
language plpgsql security definer set search_path = fees as $$
declare
  ay text := fees.academic_year(d);
  n  int;
  prefix text;
begin
  select receipt_prefix into prefix from fees.settings where id = 1;
  insert into fees.receipt_counters (academic_year, last_no) values (ay, 1)
  on conflict (academic_year) do update set last_no = receipt_counters.last_no + 1
  returning last_no into n;
  return prefix || '/' || ay || '/' || lpad(n::text, 4, '0');
end $$;

-- ───────────────────────── dues generation ─────────────────────────

-- Create the dues one student owes for one month. Safe to call repeatedly.
create or replace function fees.generate_dues_for_student(p_student uuid, p_month date)
returns int
language plpgsql security definer set search_path = fees as $$
declare
  s        fees.students%rowtype;
  m        date := date_trunc('month', p_month)::date;
  start_m  date;
  adm_m    date;
  dd       int;
  n        int := 0;
  k        int;
begin
  select * into s from fees.students where id = p_student;
  if not found or s.status <> 'active' then return 0; end if;

  adm_m   := date_trunc('month', s.admission_date)::date;
  start_m := date_trunc('month', coalesce(s.fee_start_month, s.admission_date))::date;
  if m < start_m then return 0; end if;

  select due_day into dd from fees.settings where id = 1;

  insert into fees.dues (student_id, fee_head_id, period, description, amount, discount, due_date)
  select s.id, fh.id, m,
         fh.name || case when fh.frequency = 'monthly' then ' – ' || to_char(m, 'Mon YYYY') else '' end,
         cf.amount,
         case when fh.discountable then round(cf.amount * s.concession_pct / 100, 0) else 0 end,
         case when fh.frequency = 'one_time' then greatest(m, s.admission_date) else m + (dd - 1) end
  from fees.class_fees cf
  join fees.fee_heads fh on fh.id = cf.fee_head_id
  where cf.class_id = s.class_id
    and fh.active
    and cf.amount > 0
    and (fh.applies_to = 'all' or (fh.applies_to = 'transport' and s.transport))
    and (fh.frequency = 'monthly'
         -- one-time fees (admission etc.) only for new admissions, in the admission month
         or (fh.frequency = 'one_time' and m = adm_m and adm_m >= start_m))
  on conflict (student_id, fee_head_id, period) do nothing;
  get diagnostics k = row_count;
  n := n + k;
  return n;
end $$;

-- Allocate a student's unused payment money to unpaid dues, oldest first.
create or replace function fees.apply_credit(p_student uuid)
returns void
language plpgsql security definer set search_path = fees as $$
declare
  pay   record;
  due   record;
  avail numeric;
  take  numeric;
begin
  for pay in
    select p.id, p.amount - coalesce((select sum(a.amount) from fees.payment_allocations a where a.payment_id = p.id), 0) as free
    from fees.payments p
    where p.student_id = p_student and not p.cancelled
    order by p.paid_on, p.created_at
  loop
    avail := pay.free;
    continue when avail <= 0;
    for due in
      select ds.id, ds.balance
      from fees.dues_status ds
      join fees.fee_heads fh on fh.id = ds.fee_head_id
      where ds.student_id = p_student and ds.balance > 0
      order by ds.period, ds.due_date, fh.sort, fh.name
    loop
      exit when avail <= 0;
      take := least(avail, due.balance);
      insert into fees.payment_allocations (payment_id, due_id, amount)
      values (pay.id, due.id, take)
      on conflict (payment_id, due_id) do update set amount = payment_allocations.amount + excluded.amount;
      avail := avail - take;
    end loop;
  end loop;
end $$;

-- Monthly job: bill every active student for the month, then use any advance paid.
create or replace function fees.generate_monthly_dues(p_month date default null)
returns int
language plpgsql security definer set search_path = fees as $$
declare
  m date := date_trunc('month', coalesce(p_month, fees.today_ist()))::date;
  s record;
  n int := 0;
begin
  if auth.uid() is not null and not fees.is_admin() then
    raise exception 'Only admins can generate dues';
  end if;
  for s in select id from fees.students where status = 'active' loop
    n := n + fees.generate_dues_for_student(s.id, m);
    perform fees.apply_credit(s.id);
  end loop;
  return n;
end $$;

-- New student: bill from their fee start month up to the current month.
create or replace function fees.trg_student_bill() returns trigger
language plpgsql security definer set search_path = fees as $$
declare m date;
begin
  new.whatsapp := fees.normalise_phone(new.whatsapp);
  new.alt_phone := fees.normalise_phone(new.alt_phone);
  if tg_op = 'INSERT' and new.fee_start_month is null then
    new.fee_start_month := date_trunc('month', new.admission_date)::date;
  end if;
  new.fee_start_month := date_trunc('month', new.fee_start_month)::date;
  return new;
end $$;

create trigger students_normalise before insert or update on fees.students
for each row execute function fees.trg_student_bill();

create or replace function fees.trg_student_after_insert() returns trigger
language plpgsql security definer set search_path = fees as $$
declare m date;
begin
  m := new.fee_start_month;
  while m <= date_trunc('month', fees.today_ist())::date loop
    perform fees.generate_dues_for_student(new.id, m);
    m := (m + interval '1 month')::date;
  end loop;
  return null;
end $$;

create trigger students_bill after insert on fees.students
for each row execute function fees.trg_student_after_insert();

-- ───────────────────────── payments ─────────────────────────

-- Record a payment at the front desk. Optionally bill ahead (advance) up to p_upto_month.
create or replace function fees.record_payment(
  p_student     uuid,
  p_amount      numeric,
  p_method      text,
  p_reference   text default null,
  p_paid_on     date default null,
  p_note        text default null,
  p_upto_month  date default null
) returns fees.payments
language plpgsql security definer set search_path = fees as $$
declare
  s   fees.students%rowtype;
  pay fees.payments%rowtype;
  m   date;
  d   date := coalesce(p_paid_on, fees.today_ist());
begin
  if auth.uid() is not null and not fees.is_staff() then
    raise exception 'Not allowed';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be more than zero';
  end if;
  select * into s from fees.students where id = p_student for update;
  if not found then raise exception 'Student not found'; end if;

  -- advance payment: create the future months' dues now so the money lands on them
  if p_upto_month is not null then
    m := greatest(s.fee_start_month, date_trunc('month', fees.today_ist())::date);
    while m <= date_trunc('month', p_upto_month)::date loop
      perform fees.generate_dues_for_student(s.id, m);
      m := (m + interval '1 month')::date;
    end loop;
  end if;

  insert into fees.payments (receipt_no, student_id, amount, method, reference, paid_on, note, received_by)
  values (fees.next_receipt_no(d), s.id, p_amount, p_method, nullif(trim(p_reference), ''), d,
          nullif(trim(p_note), ''), auth.uid())
  returning * into pay;

  perform fees.apply_credit(s.id);
  return pay;
end $$;

-- Cancel a wrong receipt (admin only). Its money is released from dues.
create or replace function fees.cancel_payment(p_payment uuid, p_reason text)
returns void
language plpgsql security definer set search_path = fees as $$
declare sid uuid;
begin
  if auth.uid() is not null and not fees.is_admin() then
    raise exception 'Only admins can cancel receipts';
  end if;
  update fees.payments set cancelled = true, cancel_reason = p_reason
  where id = p_payment and not cancelled returning student_id into sid;
  if sid is null then raise exception 'Receipt not found or already cancelled'; end if;
  delete from fees.payment_allocations where payment_id = p_payment;
  perform fees.apply_credit(sid);
end $$;

-- Re-run allocation after a due is waived / discounted / edited
create or replace function fees.trg_due_changed() returns trigger
language plpgsql security definer set search_path = fees as $$
begin
  -- if a due shrank below what was allocated to it, release the excess
  delete from fees.payment_allocations where due_id = new.id
    and (new.waived or (select sum(amount) from fees.payment_allocations where due_id = new.id)
                       > greatest(new.amount - new.discount, 0));
  perform fees.apply_credit(new.student_id);
  return null;
end $$;

create trigger dues_changed after update of amount, discount, waived on fees.dues
for each row execute function fees.trg_due_changed();

-- ───────────────────────── receipt details (for PDF + WhatsApp) ─────────────────────────
create or replace function fees.receipt_details(p_payment uuid)
returns jsonb
language sql stable security definer set search_path = fees as $$
  select jsonb_build_object(
    'payment', to_jsonb(p),
    'student', jsonb_build_object('id', s.id, 'name', s.name, 'admission_no', s.admission_no,
                                  'class', c.name, 'parent_name', s.parent_name, 'whatsapp', s.whatsapp),
    'school',  to_jsonb(st),
    'lines', coalesce((
        select jsonb_agg(jsonb_build_object('description', d.description, 'amount', a.amount)
                         order by d.period, d.due_date)
        from fees.payment_allocations a join fees.dues d on d.id = a.due_id
        where a.payment_id = p.id), '[]'::jsonb),
    'advance', p.amount - coalesce((select sum(amount) from fees.payment_allocations where payment_id = p.id), 0),
    'balance_after', (select outstanding from fees.student_balances where student_id = s.id),
    'received_by', (select name from fees.staff where user_id = p.received_by)
  )
  from fees.payments p
  join fees.students s on s.id = p.student_id
  join fees.classes  c on c.id = s.class_id
  cross join fees.settings st
  where p.id = p_payment
    and (auth.uid() is null or fees.is_staff());
$$;

-- ───────────────────────── WhatsApp reminder candidates ─────────────────────────
-- Day 1  : due notice to everyone with something payable
-- Due day: reminder to everyone still pending
-- After  : overdue reminder every N days, at most M per month
create or replace function fees.reminder_candidates(p_today date default null)
returns table (
  student_id uuid, kind text, whatsapp text, parent_name text, student_name text,
  class_name text, outstanding numeric, this_month numeric, months text, pay_by date
)
language plpgsql stable security definer set search_path = fees as $$
declare
  t   date := coalesce(p_today, fees.today_ist());
  st  fees.settings%rowtype;
  m   date := date_trunc('month', t)::date;
  day int  := extract(day from t)::int;
  k   text;
begin
  select * into st from fees.settings where id = 1;
  if not st.reminders_enabled then return; end if;

  k := case when day = 1 then 'due_notice'
            when day = st.due_day then 'reminder'
            when day > st.due_day and (day - st.due_day) % st.reminder_every_days = 0 then 'overdue'
            else null end;
  if k is null then return; end if;

  return query
  select sb.student_id, k, sb.whatsapp, sb.parent_name, sb.name, sb.class_name,
         sb.outstanding,
         coalesce((select sum(ds.balance) from fees.dues_status ds
                   where ds.student_id = sb.student_id and ds.period = m), 0),
         (select string_agg(x.lbl, ', ' order by x.period) from (
            select distinct ds.period, to_char(ds.period, 'Mon YYYY') as lbl
            from fees.dues_status ds
            where ds.student_id = sb.student_id and ds.balance > 0 and ds.period <= m) x),
         (m + (st.due_day - 1))
  from fees.student_balances sb
  where sb.status = 'active'
    and sb.outstanding > 0
    and sb.whatsapp is not null
    and (k <> 'overdue' or sb.overdue > 0)
    -- not already sent this kind today
    and not exists (select 1 from fees.wa_messages w
                    where w.student_id = sb.student_id and w.kind = k
                      and (w.created_at at time zone 'Asia/Kolkata')::date = t
                      and w.status <> 'failed')
    -- notice / due-day reminder once a month; overdue capped per month
    and (select count(*) from fees.wa_messages w
         where w.student_id = sb.student_id and w.kind = k
           and w.created_at >= (m::timestamp at time zone 'Asia/Kolkata')
           and w.status <> 'failed')
        < case when k = 'overdue' then st.max_reminders_month else 1 end;
end $$;

-- Payable summary for one student (manual "Send reminder" button)
create or replace function fees.student_due_summary(p_student uuid)
returns table (whatsapp text, parent_name text, student_name text, class_name text,
               outstanding numeric, months text)
language sql stable security definer set search_path = fees as $$
  select sb.whatsapp, sb.parent_name, sb.name, sb.class_name, sb.outstanding,
         (select string_agg(x.lbl, ', ' order by x.period) from (
            select distinct ds.period, to_char(ds.period, 'Mon YYYY') as lbl
            from fees.dues_status ds
            where ds.student_id = sb.student_id and ds.balance > 0
              and ds.period <= date_trunc('month', fees.today_ist())::date) x)
  from fees.student_balances sb
  where sb.student_id = p_student and (auth.uid() is null or fees.is_staff());
$$;

-- ───────────────────────── dashboard ─────────────────────────
create or replace function fees.dashboard_stats()
returns jsonb
language sql stable security definer set search_path = fees as $$
  with t as (select fees.today_ist() as d)
  select jsonb_build_object(
    'outstanding',      (select coalesce(sum(outstanding),0) from fees.student_balances where status='active'),
    'overdue',          (select coalesce(sum(overdue),0) from fees.student_balances where status='active'),
    'defaulters',       (select count(*) from fees.student_balances where status='active' and overdue > 0),
    'students',         (select count(*) from fees.students where status='active'),
    'fully_paid',       (select count(*) from fees.student_balances where status='active' and outstanding <= 0),
    'collected_today',  (select coalesce(sum(amount),0) from fees.payments, t where not cancelled and paid_on = t.d),
    'collected_month',  (select coalesce(sum(amount),0) from fees.payments, t where not cancelled
                           and paid_on >= date_trunc('month', t.d)),
    'billed_month',     (select coalesce(sum(net),0) from fees.dues_status, t where period = date_trunc('month', t.d)::date and not waived),
    'by_class',         (select coalesce(jsonb_agg(x order by x.sort), '[]'::jsonb) from (
                           select class_name as name, class_sort as sort, count(*) as students,
                                  count(*) filter (where outstanding > 0) as pending_students,
                                  sum(outstanding) as outstanding
                           from fees.student_balances where status='active'
                           group by class_name, class_sort) x),
    'by_method_month',  (select coalesce(jsonb_object_agg(method, total), '{}'::jsonb) from (
                           select method, sum(amount) as total from fees.payments, t
                           where not cancelled and paid_on >= date_trunc('month', t.d) group by method) x),
    'messages_month',   (select count(*) from fees.wa_messages, t
                           where created_at >= date_trunc('month', t.d) and status <> 'failed')
  )
  where auth.uid() is null or fees.is_staff();
$$;

-- ───────────────────────── staff management ─────────────────────────
-- Admin adds a portal user (who already has a login in Supabase Auth) as staff
create or replace function fees.add_staff_by_email(p_email text, p_name text, p_role text default 'staff')
returns void
language plpgsql security definer set search_path = fees, auth as $$
declare uid uuid;
begin
  if not fees.is_admin() then raise exception 'Only admins can add staff'; end if;
  select id into uid from auth.users where lower(email) = lower(trim(p_email));
  if uid is null then raise exception 'No login found for %. Invite the user first (Supabase → Authentication → Add user).', p_email; end if;
  insert into fees.staff (user_id, name, role) values (uid, p_name, p_role)
  on conflict (user_id) do update set name = excluded.name, role = excluded.role;
end $$;

-- ───────────────────────── extra charges & opening balances ─────────────────────────
-- One-off charge (books, uniform, exam) or a previous balance carried over from the old register.
-- Two charges of the same kind in the same month are merged into one line.
create or replace function fees.add_charge(p_student uuid, p_description text, p_amount numeric,
                                             p_due_date date default null, p_opening boolean default false)
returns void
language plpgsql security definer set search_path = fees as $$
declare
  s    fees.students%rowtype;
  head uuid;
  d    date;
  m    date;
begin
  if auth.uid() is not null and not fees.is_staff() then raise exception 'Not allowed'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than zero'; end if;
  select * into s from fees.students where id = p_student;
  if not found then raise exception 'Student not found'; end if;

  insert into fees.fee_heads (name, frequency, applies_to, discountable, sort, active)
  values (case when p_opening then 'Previous Balance' else 'Other Charges' end, 'one_time', 'all', false, 90, true)
  on conflict (name) do update set name = excluded.name
  returning id into head;

  if p_opening then
    m := (s.fee_start_month - interval '1 month')::date;          -- sits just before the first billed month
    d := s.fee_start_month;
  else
    d := coalesce(p_due_date, fees.today_ist());
    m := date_trunc('month', d)::date;
  end if;

  insert into fees.dues (student_id, fee_head_id, period, description, amount, due_date)
  values (s.id, head, m, coalesce(nullif(trim(p_description), ''), case when p_opening then 'Previous balance' else 'Other charges' end),
          p_amount, d)
  on conflict (student_id, fee_head_id, period) do update
    set amount = dues.amount + excluded.amount,
        description = dues.description || ', ' || excluded.description;

  perform fees.apply_credit(s.id);
end $$;

-- ───────────────────────── first admin ─────────────────────────
-- The very first person to sign in to the portal can make themselves admin (only while no staff exist).
create or replace function fees.claim_first_admin(p_name text)
returns boolean
language plpgsql security definer set search_path = fees as $$
begin
  if auth.uid() is null then return false; end if;
  lock table fees.staff in exclusive mode;
  if exists (select 1 from fees.staff) then return false; end if;
  insert into fees.staff (user_id, name, role) values (auth.uid(), coalesce(nullif(trim(p_name), ''), 'Admin'), 'admin');
  return true;
end $$;

create or replace function fees.needs_first_admin() returns boolean
language sql stable security definer set search_path = fees as $$ select not exists (select 1 from fees.staff) $$;

-- ───────────────────────── one-time tokens for the daily cron call ─────────────────────────
create table if not exists fees.cron_tokens (
  token      uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now()
);
alter table fees.cron_tokens enable row level security;   -- no policies: only service_role can read it

-- Lock down: callable by logged-in staff (checked inside), not anon
revoke execute on all functions in schema fees from anon, authenticated, public;
grant execute on function
  fees.is_staff(), fees.is_admin(), fees.today_ist(), fees.academic_year(date), fees.normalise_phone(text),
  fees.record_payment(uuid, numeric, text, text, date, text, date),
  fees.cancel_payment(uuid, text),
  fees.generate_monthly_dues(date),
  fees.receipt_details(uuid),
  fees.student_due_summary(uuid),
  fees.dashboard_stats(),
  fees.add_staff_by_email(text, text, text),
  fees.add_charge(uuid, text, numeric, date, boolean),
  fees.claim_first_admin(text), fees.needs_first_admin()
to authenticated;

grant execute on all functions in schema fees to service_role;
