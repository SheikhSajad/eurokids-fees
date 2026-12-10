-- EuroKids Kreeri — Fee Management
-- 1. Schema, views, RLS
-- Everything lives in its own "fees" schema so it can share a Supabase project with other apps.

create schema if not exists fees;
grant usage on schema fees to anon, authenticated, service_role;

-- ───────────────────────── settings (single row) ─────────────────────────
create table fees.settings (
  id                   int primary key default 1 check (id = 1),
  school_name          text not null default 'EuroKids Kreeri',
  address              text not null default 'Kreeri, Baramulla, Jammu & Kashmir',
  phone                text not null default '8899008808',
  receipt_prefix       text not null default 'EKK',
  due_day              int  not null default 10 check (due_day between 1 and 28),
  reminders_enabled    boolean not null default true,
  reminder_every_days  int  not null default 5 check (reminder_every_days between 1 and 30),
  max_reminders_month  int  not null default 3,
  upi_id               text,
  updated_at           timestamptz not null default now()
);
insert into fees.settings (id) values (1);

-- ───────────────────────── staff ─────────────────────────
create table fees.staff (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  name       text not null,
  role       text not null default 'staff' check (role in ('admin','staff')),
  created_at timestamptz not null default now()
);

create or replace function fees.is_staff() returns boolean
language sql stable security definer set search_path = fees as $$
  select exists (select 1 from fees.staff where user_id = auth.uid());
$$;

create or replace function fees.is_admin() returns boolean
language sql stable security definer set search_path = fees as $$
  select exists (select 1 from fees.staff where user_id = auth.uid() and role = 'admin');
$$;

-- ───────────────────────── classes & fee structure ─────────────────────────
create table fees.classes (
  id     uuid primary key default gen_random_uuid(),
  name   text not null unique,
  sort   int  not null default 0,
  active boolean not null default true
);

create table fees.fee_heads (
  id           uuid primary key default gen_random_uuid(),
  name         text not null unique,
  frequency    text not null check (frequency in ('monthly','one_time')),
  -- 'all' = every student, 'transport' = only students using the van
  applies_to   text not null default 'all' check (applies_to in ('all','transport')),
  discountable boolean not null default true,  -- student concession % applies
  sort         int not null default 0,
  active       boolean not null default true
);

create table fees.class_fees (
  class_id    uuid not null references fees.classes(id) on delete cascade,
  fee_head_id uuid not null references fees.fee_heads(id) on delete cascade,
  amount      numeric(10,2) not null check (amount >= 0),
  primary key (class_id, fee_head_id)
);

-- ───────────────────────── students ─────────────────────────
create table fees.students (
  id              uuid primary key default gen_random_uuid(),
  admission_no    text unique,
  name            text not null,
  class_id        uuid not null references fees.classes(id),
  parent_name     text not null,
  whatsapp        text not null,           -- digits with country code, e.g. 919906012345
  alt_phone       text,
  address         text,
  admission_date  date not null default current_date,
  fee_start_month date,                    -- first month billed (defaults to admission month)
  transport       boolean not null default false,
  concession_pct  numeric(5,2) not null default 0 check (concession_pct between 0 and 100),
  status          text not null default 'active' check (status in ('active','left')),
  notes           text,
  created_at      timestamptz not null default now()
);
create index on fees.students (class_id);
create index on fees.students (status);

-- Normalise WhatsApp numbers to 91XXXXXXXXXX
create or replace function fees.normalise_phone(p text) returns text
language sql immutable as $$
  select case
    when p is null then null
    when length(regexp_replace(p, '\D', '', 'g')) = 10 then '91' || regexp_replace(p, '\D', '', 'g')
    when regexp_replace(p, '\D', '', 'g') like '0%' and length(regexp_replace(p, '\D', '', 'g')) = 11
      then '91' || substr(regexp_replace(p, '\D', '', 'g'), 2)
    else regexp_replace(p, '\D', '', 'g')
  end;
$$;

-- ───────────────────────── dues (what a student owes) ─────────────────────────
create table fees.dues (
  id          uuid primary key default gen_random_uuid(),
  student_id  uuid not null references fees.students(id) on delete cascade,
  fee_head_id uuid not null references fees.fee_heads(id),
  period      date not null,               -- first day of the month billed
  description text not null,
  amount      numeric(10,2) not null check (amount >= 0),
  discount    numeric(10,2) not null default 0 check (discount >= 0),
  due_date    date not null,
  waived      boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (student_id, fee_head_id, period)
);
create index on fees.dues (student_id, due_date);

-- ───────────────────────── payments & allocations ─────────────────────────
create table fees.payments (
  id              uuid primary key default gen_random_uuid(),
  receipt_no      text not null unique,
  student_id      uuid not null references fees.students(id),
  amount          numeric(10,2) not null check (amount > 0),
  method          text not null check (method in ('cash','upi','bank','cheque')),
  reference       text,
  paid_on         date not null default current_date,
  note            text,
  received_by     uuid references auth.users(id),
  receipt_path    text,                    -- storage path of generated PDF
  whatsapp_status text,                    -- sent / failed / skipped
  cancelled       boolean not null default false,
  cancel_reason   text,
  created_at      timestamptz not null default now()
);
create index on fees.payments (student_id);
create index on fees.payments (paid_on);

create table fees.payment_allocations (
  payment_id uuid not null references fees.payments(id) on delete cascade,
  due_id     uuid not null references fees.dues(id) on delete cascade,
  amount     numeric(10,2) not null check (amount > 0),
  primary key (payment_id, due_id)
);
create index on fees.payment_allocations (due_id);

create table fees.receipt_counters (
  academic_year text primary key,
  last_no       int not null default 0
);

-- ───────────────────────── WhatsApp message log ─────────────────────────
create table fees.wa_messages (
  id            uuid primary key default gen_random_uuid(),
  student_id    uuid references fees.students(id) on delete set null,
  payment_id    uuid references fees.payments(id) on delete set null,
  kind          text not null check (kind in ('receipt','due_notice','reminder','overdue','manual')),
  to_number     text not null,
  template      text,
  params        jsonb,
  status        text not null default 'queued' check (status in ('queued','sent','delivered','read','failed')),
  wa_message_id text unique,
  error         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index on fees.wa_messages (student_id, created_at desc);

-- ───────────────────────── views ─────────────────────────
create or replace view fees.dues_status with (security_invoker = true) as
select d.*,
       fh.name as fee_head,
       greatest(d.amount - d.discount, 0) as net,
       coalesce((select sum(a.amount) from fees.payment_allocations a where a.due_id = d.id), 0) as paid,
       case when d.waived then 0
            else greatest(d.amount - d.discount, 0)
                 - coalesce((select sum(a.amount) from fees.payment_allocations a where a.due_id = d.id), 0)
       end as balance
from fees.dues d
join fees.fee_heads fh on fh.id = d.fee_head_id;

create or replace view fees.student_balances with (security_invoker = true) as
select s.id as student_id,
       s.name, s.admission_no, s.class_id, c.name as class_name, c.sort as class_sort,
       s.parent_name, s.whatsapp, s.transport, s.concession_pct, s.status,
       coalesce(sum(ds.balance) filter (where ds.period <= date_trunc('month', current_date)::date), 0) as outstanding,
       coalesce(sum(ds.balance) filter (where ds.due_date < current_date), 0)                         as overdue,
       min(ds.due_date) filter (where ds.balance > 0 and ds.period <= date_trunc('month', current_date)::date) as oldest_due,
       count(distinct ds.period) filter (where ds.balance > 0 and ds.period <= date_trunc('month', current_date)::date) as months_pending,
       coalesce((select sum(p.amount) from fees.payments p where p.student_id = s.id and not p.cancelled), 0)
         - coalesce((select sum(a.amount) from fees.payment_allocations a
                     join fees.payments p on p.id = a.payment_id
                     where p.student_id = s.id and not p.cancelled), 0) as credit,
       (select max(p.paid_on) from fees.payments p where p.student_id = s.id and not p.cancelled) as last_paid_on
from fees.students s
join fees.classes c on c.id = s.class_id
left join fees.dues_status ds on ds.student_id = s.id
group by s.id, c.name, c.sort;

-- ───────────────────────── RLS ─────────────────────────
alter table fees.settings            enable row level security;
alter table fees.staff               enable row level security;
alter table fees.classes             enable row level security;
alter table fees.fee_heads           enable row level security;
alter table fees.class_fees          enable row level security;
alter table fees.students            enable row level security;
alter table fees.dues                enable row level security;
alter table fees.payments            enable row level security;
alter table fees.payment_allocations enable row level security;
alter table fees.receipt_counters    enable row level security;
alter table fees.wa_messages         enable row level security;

-- staff can read everything
create policy staff_read on fees.settings            for select to authenticated using (fees.is_staff());
create policy staff_read on fees.staff               for select to authenticated using (fees.is_staff());
create policy staff_read on fees.classes             for select to authenticated using (fees.is_staff());
create policy staff_read on fees.fee_heads           for select to authenticated using (fees.is_staff());
create policy staff_read on fees.class_fees          for select to authenticated using (fees.is_staff());
create policy staff_read on fees.students            for select to authenticated using (fees.is_staff());
create policy staff_read on fees.dues                for select to authenticated using (fees.is_staff());
create policy staff_read on fees.payments            for select to authenticated using (fees.is_staff());
create policy staff_read on fees.payment_allocations for select to authenticated using (fees.is_staff());
create policy staff_read on fees.wa_messages         for select to authenticated using (fees.is_staff());

-- front desk can add / edit students and adjust dues (waive, discount)
create policy staff_insert on fees.students for insert to authenticated with check (fees.is_staff());
create policy staff_update on fees.students for update to authenticated using (fees.is_staff());
create policy staff_update on fees.dues     for update to authenticated using (fees.is_staff());

-- only admins change fee structure, settings, staff, or delete dues
create policy admin_all on fees.settings   for update to authenticated using (fees.is_admin());
create policy admin_all on fees.classes    for all    to authenticated using (fees.is_admin()) with check (fees.is_admin());
create policy admin_all on fees.fee_heads  for all    to authenticated using (fees.is_admin()) with check (fees.is_admin());
create policy admin_all on fees.class_fees for all    to authenticated using (fees.is_admin()) with check (fees.is_admin());
create policy admin_all on fees.staff      for all    to authenticated using (fees.is_admin()) with check (fees.is_admin());
create policy admin_del on fees.dues       for delete to authenticated using (fees.is_admin());
-- payments are only written through record_payment() / cancel_payment()

-- ───────────────────────── storage bucket for receipt PDFs ─────────────────────────
insert into storage.buckets (id, name, public) values ('fee-receipts', 'fee-receipts', false)
on conflict (id) do nothing;

create policy fees_receipts_staff_read on storage.objects for select to authenticated
  using (bucket_id = 'fee-receipts' and fees.is_staff());

-- ───────────────────────── API grants (RLS still decides what each user sees) ─────────────────────────
grant select, insert, update, delete on all tables in schema fees to authenticated;
grant all on all tables in schema fees to service_role;
grant usage, select on all sequences in schema fees to authenticated, service_role;
alter default privileges in schema fees grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema fees grant all on tables to service_role;
