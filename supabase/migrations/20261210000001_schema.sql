-- EuroKids Kreeri — Fee Management
-- 1. Schema, views, RLS

create extension if not exists pgcrypto;

-- ───────────────────────── settings (single row) ─────────────────────────
create table public.settings (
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
insert into public.settings (id) values (1);

-- ───────────────────────── staff ─────────────────────────
create table public.staff (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  name       text not null,
  role       text not null default 'staff' check (role in ('admin','staff')),
  created_at timestamptz not null default now()
);

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff where user_id = auth.uid());
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff where user_id = auth.uid() and role = 'admin');
$$;

-- ───────────────────────── classes & fee structure ─────────────────────────
create table public.classes (
  id     uuid primary key default gen_random_uuid(),
  name   text not null unique,
  sort   int  not null default 0,
  active boolean not null default true
);

create table public.fee_heads (
  id           uuid primary key default gen_random_uuid(),
  name         text not null unique,
  frequency    text not null check (frequency in ('monthly','one_time')),
  -- 'all' = every student, 'transport' = only students using the van
  applies_to   text not null default 'all' check (applies_to in ('all','transport')),
  discountable boolean not null default true,  -- student concession % applies
  sort         int not null default 0,
  active       boolean not null default true
);

create table public.class_fees (
  class_id    uuid not null references public.classes(id) on delete cascade,
  fee_head_id uuid not null references public.fee_heads(id) on delete cascade,
  amount      numeric(10,2) not null check (amount >= 0),
  primary key (class_id, fee_head_id)
);

-- ───────────────────────── students ─────────────────────────
create table public.students (
  id              uuid primary key default gen_random_uuid(),
  admission_no    text unique,
  name            text not null,
  class_id        uuid not null references public.classes(id),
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
create index on public.students (class_id);
create index on public.students (status);

-- Normalise WhatsApp numbers to 91XXXXXXXXXX
create or replace function public.normalise_phone(p text) returns text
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
create table public.dues (
  id          uuid primary key default gen_random_uuid(),
  student_id  uuid not null references public.students(id) on delete cascade,
  fee_head_id uuid not null references public.fee_heads(id),
  period      date not null,               -- first day of the month billed
  description text not null,
  amount      numeric(10,2) not null check (amount >= 0),
  discount    numeric(10,2) not null default 0 check (discount >= 0),
  due_date    date not null,
  waived      boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (student_id, fee_head_id, period)
);
create index on public.dues (student_id, due_date);

-- ───────────────────────── payments & allocations ─────────────────────────
create table public.payments (
  id              uuid primary key default gen_random_uuid(),
  receipt_no      text not null unique,
  student_id      uuid not null references public.students(id),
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
create index on public.payments (student_id);
create index on public.payments (paid_on);

create table public.payment_allocations (
  payment_id uuid not null references public.payments(id) on delete cascade,
  due_id     uuid not null references public.dues(id) on delete cascade,
  amount     numeric(10,2) not null check (amount > 0),
  primary key (payment_id, due_id)
);
create index on public.payment_allocations (due_id);

create table public.receipt_counters (
  academic_year text primary key,
  last_no       int not null default 0
);

-- ───────────────────────── WhatsApp message log ─────────────────────────
create table public.wa_messages (
  id            uuid primary key default gen_random_uuid(),
  student_id    uuid references public.students(id) on delete set null,
  payment_id    uuid references public.payments(id) on delete set null,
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
create index on public.wa_messages (student_id, created_at desc);

-- ───────────────────────── views ─────────────────────────
create or replace view public.dues_status with (security_invoker = true) as
select d.*,
       fh.name as fee_head,
       greatest(d.amount - d.discount, 0) as net,
       coalesce((select sum(a.amount) from public.payment_allocations a where a.due_id = d.id), 0) as paid,
       case when d.waived then 0
            else greatest(d.amount - d.discount, 0)
                 - coalesce((select sum(a.amount) from public.payment_allocations a where a.due_id = d.id), 0)
       end as balance
from public.dues d
join public.fee_heads fh on fh.id = d.fee_head_id;

create or replace view public.student_balances with (security_invoker = true) as
select s.id as student_id,
       s.name, s.admission_no, s.class_id, c.name as class_name, c.sort as class_sort,
       s.parent_name, s.whatsapp, s.transport, s.concession_pct, s.status,
       coalesce(sum(ds.balance) filter (where ds.period <= date_trunc('month', current_date)::date), 0) as outstanding,
       coalesce(sum(ds.balance) filter (where ds.due_date < current_date), 0)                         as overdue,
       min(ds.due_date) filter (where ds.balance > 0 and ds.period <= date_trunc('month', current_date)::date) as oldest_due,
       count(distinct ds.period) filter (where ds.balance > 0 and ds.period <= date_trunc('month', current_date)::date) as months_pending,
       coalesce((select sum(p.amount) from public.payments p where p.student_id = s.id and not p.cancelled), 0)
         - coalesce((select sum(a.amount) from public.payment_allocations a
                     join public.payments p on p.id = a.payment_id
                     where p.student_id = s.id and not p.cancelled), 0) as credit,
       (select max(p.paid_on) from public.payments p where p.student_id = s.id and not p.cancelled) as last_paid_on
from public.students s
join public.classes c on c.id = s.class_id
left join public.dues_status ds on ds.student_id = s.id
group by s.id, c.name, c.sort;

-- ───────────────────────── RLS ─────────────────────────
alter table public.settings            enable row level security;
alter table public.staff               enable row level security;
alter table public.classes             enable row level security;
alter table public.fee_heads           enable row level security;
alter table public.class_fees          enable row level security;
alter table public.students            enable row level security;
alter table public.dues                enable row level security;
alter table public.payments            enable row level security;
alter table public.payment_allocations enable row level security;
alter table public.receipt_counters    enable row level security;
alter table public.wa_messages         enable row level security;

-- staff can read everything
create policy staff_read on public.settings            for select to authenticated using (public.is_staff());
create policy staff_read on public.staff               for select to authenticated using (public.is_staff());
create policy staff_read on public.classes             for select to authenticated using (public.is_staff());
create policy staff_read on public.fee_heads           for select to authenticated using (public.is_staff());
create policy staff_read on public.class_fees          for select to authenticated using (public.is_staff());
create policy staff_read on public.students            for select to authenticated using (public.is_staff());
create policy staff_read on public.dues                for select to authenticated using (public.is_staff());
create policy staff_read on public.payments            for select to authenticated using (public.is_staff());
create policy staff_read on public.payment_allocations for select to authenticated using (public.is_staff());
create policy staff_read on public.wa_messages         for select to authenticated using (public.is_staff());

-- front desk can add / edit students and adjust dues (waive, discount)
create policy staff_insert on public.students for insert to authenticated with check (public.is_staff());
create policy staff_update on public.students for update to authenticated using (public.is_staff());
create policy staff_update on public.dues     for update to authenticated using (public.is_staff());

-- only admins change fee structure, settings, staff, or delete dues
create policy admin_all on public.settings   for update to authenticated using (public.is_admin());
create policy admin_all on public.classes    for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.fee_heads  for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.class_fees for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.staff      for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_del on public.dues       for delete to authenticated using (public.is_admin());
-- payments are only written through record_payment() / cancel_payment()

-- ───────────────────────── storage bucket for receipt PDFs ─────────────────────────
insert into storage.buckets (id, name, public) values ('receipts', 'receipts', false)
on conflict (id) do nothing;

create policy receipts_staff_read on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and public.is_staff());
