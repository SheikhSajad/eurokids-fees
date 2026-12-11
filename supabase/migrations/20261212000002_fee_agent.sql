-- =====================================================================
-- EuroKids Fee Agent — bms project, schema "fees". Safe to re-run.
-- The agent decides who to remind; the owner approves on WhatsApp;
-- sending reuses the existing edge function fees-send-reminders
-- (template fee_reminder) and is logged in fees.wa_messages as before.
-- =====================================================================

-- 1. Queue the agent writes to ---------------------------------------
create table if not exists fees.agent_reminder_queue (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  student_id   uuid not null references fees.students(id) on delete cascade,
  outstanding  numeric not null,
  note         text,
  status       text not null default 'pending'
               check (status in ('pending','sending','sent','failed','skipped')),
  approved_at  timestamptz,
  sent_at      timestamptz,
  error        text
);
create index if not exists agent_reminder_queue_status_idx on fees.agent_reminder_queue (status);
create index if not exists agent_reminder_queue_student_idx on fees.agent_reminder_queue (student_id, created_at desc);
alter table fees.agent_reminder_queue enable row level security;
-- Staff can see it in the portal later if you want; writes only via service_role.
drop policy if exists "staff read agent queue" on fees.agent_reminder_queue;
create policy "staff read agent queue" on fees.agent_reminder_queue for select to authenticated using (fees.is_staff());

-- 2. What the agent sees ----------------------------------------------
create or replace view fees.agent_input with (security_invoker = true) as
select
  sb.student_id, sb.name as child_name, sb.class_name, sb.parent_name,
  fees.normalise_phone(sb.whatsapp) as whatsapp,
  sb.outstanding, sb.overdue, sb.oldest_due,
  greatest(fees.today_ist() - sb.oldest_due, 0) as days_overdue,
  sb.months_pending, sb.last_paid_on,
  (select max(w.created_at) from fees.wa_messages w
    where w.student_id = sb.student_id and w.status <> 'failed'
      and w.kind in ('reminder','overdue','manual'))                       as last_reminded_at,
  (select count(*) from fees.wa_messages w
    where w.student_id = sb.student_id and w.status <> 'failed'
      and w.kind in ('reminder','overdue','manual')
      and w.created_at >= date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') as reminders_this_month
from fees.student_balances sb
where sb.status = 'active' and sb.outstanding > 0;

-- 3. Agent tool: queue one reminder (hard rules enforced here) ---------
create or replace function fees.agent_queue_reminder(p_student_id uuid, p_note text)
returns json language plpgsql security definer set search_path = fees as $$
declare r record; st fees.settings%rowtype; n int;
begin
  select * into st from fees.settings where id = 1;
  select * into r from fees.agent_input where student_id = p_student_id;
  if not found then return json_build_object('result','not_due'); end if;
  if coalesce(r.whatsapp,'') !~ '^\d{11,13}$' then return json_build_object('result','bad_or_missing_phone'); end if;
  if exists (select 1 from fees.agent_reminder_queue where student_id = p_student_id and status in ('pending','sending')) then
    return json_build_object('result','already_queued'); end if;
  if r.last_reminded_at > now() - make_interval(days => coalesce(st.reminder_every_days, 5)) then
    return json_build_object('result','reminded_recently'); end if;
  if r.reminders_this_month >= coalesce(st.max_reminders_month, 3) then
    return json_build_object('result','monthly_limit_reached'); end if;
  select count(*) into n from fees.agent_reminder_queue where status = 'pending';
  if n >= 40 then return json_build_object('result','daily_limit_reached'); end if;
  insert into fees.agent_reminder_queue (student_id, outstanding, note)
  values (p_student_id, r.outstanding, left(p_note, 300));
  return json_build_object('result','queued');
end $$;

-- 4. Helpers for the n8n workflows ------------------------------------
create or replace function fees.agent_queue_summary()
returns json language sql security definer set search_path = fees as $$
  select json_build_object('count', count(*), 'total', coalesce(sum(outstanding),0))
  from fees.agent_reminder_queue where status = 'pending';
$$;

create or replace function fees.agent_queue_list()
returns json language sql security definer set search_path = fees as $$
  select json_build_object('text', coalesce('Pending reminders:' || E'\n' ||
    string_agg(format('%s. %s (%s) – ₹%s%s', rn, s.name, coalesce(s.parent_name,'-'),
               q.outstanding, coalesce(' – ' || q.note, '')), E'\n' order by rn),
    'No pending reminders.'))
  from (select *, row_number() over (order by outstanding desc) rn
        from fees.agent_reminder_queue where status = 'pending') q
  join fees.students s on s.id = q.student_id;
$$;

-- Approve: marks the batch as sending and returns a one-time token that the
-- existing edge function accepts (same mechanism as the daily cron job).
create or replace function fees.agent_approve()
returns json language plpgsql security definer set search_path = fees as $$
declare ids uuid[]; tok uuid;
begin
  with u as (update fees.agent_reminder_queue set status = 'sending', approved_at = now()
             where status = 'pending' returning student_id)
  select array_agg(student_id) into ids from u;
  if ids is null then return json_build_object('count', 0); end if;
  insert into fees.cron_tokens default values returning token into tok;
  return json_build_object('count', array_length(ids,1), 'token', tok, 'student_ids', to_json(ids));
end $$;

-- Record what the edge function reported for each student.
create or replace function fees.agent_mark_results(p_results jsonb)
returns json language plpgsql security definer set search_path = fees as $$
declare sent int; failed int;
begin
  update fees.agent_reminder_queue q
     set status  = case when (r->>'ok')::boolean then 'sent' else 'failed' end,
         sent_at = case when (r->>'ok')::boolean then now() end,
         error   = r->>'error'
    from jsonb_array_elements(coalesce(p_results,'[]'::jsonb)) r
   where q.status = 'sending' and q.student_id = (r->>'student_id')::uuid;
  -- anything the function didn't report back
  update fees.agent_reminder_queue set status = 'failed', error = 'no result from send function'
   where status = 'sending' and approved_at < now() - interval '1 minute';
  select count(*) filter (where (r->>'ok')::boolean), count(*) filter (where not (r->>'ok')::boolean)
    into sent, failed from jsonb_array_elements(coalesce(p_results,'[]'::jsonb)) r;
  return json_build_object('sent', sent, 'failed', failed);
end $$;

create or replace function fees.agent_skip()
returns json language plpgsql security definer set search_path = fees as $$
declare n int;
begin
  update fees.agent_reminder_queue set status = 'skipped' where status = 'pending';
  get diagnostics n = row_count;
  return json_build_object('skipped', n);
end $$;

-- Only n8n (service_role) may call these.
do $$ declare f text; begin
  foreach f in array array[
    'fees.agent_queue_reminder(uuid,text)','fees.agent_queue_summary()','fees.agent_queue_list()',
    'fees.agent_approve()','fees.agent_mark_results(jsonb)','fees.agent_skip()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
grant usage on schema fees to service_role;
grant select on fees.agent_input to service_role;
grant all on fees.agent_reminder_queue to service_role;
revoke all on fees.agent_input from anon, authenticated;

-- 5. Hand follow-up reminders to the agent ----------------------------
-- The 1st-of-month due notice stays automatic. The due-day reminder and
-- overdue reminders no longer go out on their own: the agent queues them
-- and you approve. (To undo, restore the original CASE with 'reminder'
-- and 'overdue'.)
CREATE OR REPLACE FUNCTION fees.reminder_candidates(p_today date DEFAULT NULL::date)
 RETURNS TABLE(student_id uuid, kind text, whatsapp text, parent_name text, student_name text, class_name text, outstanding numeric, this_month numeric, months text, pay_by date)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'fees'
AS $function$
declare
  t date := coalesce(p_today, fees.today_ist());
  st fees.settings%rowtype;
  m date := date_trunc('month', t)::date;
  day int := extract(day from t)::int;
  k text;
begin
  select * into st from fees.settings where id = 1;
  if not st.reminders_enabled then return; end if;
  -- Fee Agent: only the monthly due notice is automatic now.
  k := case when day = 1 then 'due_notice' else null end;
  if k is null then return; end if;
  return query
  select sb.student_id, k, sb.whatsapp, sb.parent_name, sb.name, sb.class_name, sb.outstanding,
         coalesce((select sum(ds.balance) from fees.dues_status ds where ds.student_id = sb.student_id and ds.period = m), 0),
         (select string_agg(x.lbl, ', ' order by x.period) from (
            select distinct ds.period, to_char(ds.period, 'Mon YYYY') as lbl
            from fees.dues_status ds where ds.student_id = sb.student_id and ds.balance > 0 and ds.period <= m) x),
         (m + (st.due_day - 1))
  from fees.student_balances sb
  where sb.status = 'active' and sb.outstanding > 0 and sb.whatsapp is not null
    and (k <> 'overdue' or sb.overdue > 0)
    and not exists (select 1 from fees.wa_messages w where w.student_id = sb.student_id and w.kind = k
                    and (w.created_at at time zone 'Asia/Kolkata')::date = t and w.status <> 'failed')
    and (select count(*) from fees.wa_messages w where w.student_id = sb.student_id and w.kind = k
           and w.created_at >= (m::timestamp at time zone 'Asia/Kolkata') and w.status <> 'failed')
        < case when k = 'overdue' then st.max_reminders_month else 1 end;
end $function$;

notify pgrst, 'reload schema';
