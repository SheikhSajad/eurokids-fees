\pset footer off
set search_path = fees, public;
create or replace function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin if not ok then raise exception 'FAIL: %', label; else raise notice 'PASS: %', label; end if; end $$;

-- A: new admission this month, Playgroup, uses van
insert into students (admission_no, name, class_id, parent_name, whatsapp, transport, admission_date)
select 'EK-101', 'Ayaan Mir', id, 'Bilal Mir', '99060 12345', true, date_trunc('month', today_ist())::date + 2 from classes where name='Playgroup';
-- B: existing student imported, billing from last month, 50% concession
insert into students (admission_no, name, class_id, parent_name, whatsapp, concession_pct, admission_date, fee_start_month)
select 'EK-055', 'Zoya Bhat', id, 'Irshad Bhat', '+91 70060-55555', 50, '2025-05-01', (date_trunc('month', today_ist()) - interval '1 month')::date from classes where name='Nursery';

select pg_temp.check((select whatsapp from students where admission_no='EK-101') = '919906012345', 'phone normalised');
select pg_temp.check((select outstanding from student_balances where admission_no='EK-101') = 7700, 'A billed tuition+van+admission+annual = 7700');
select pg_temp.check((select outstanding from student_balances where admission_no='EK-055') = 1600, 'B billed 2 months at 50% = 1600, no one-time fees');

-- B pays 1000 cash
select pg_temp.check((record_payment((select id from students where admission_no='EK-055'), 1000, 'cash')).receipt_no
                     = 'EKK/' || academic_year(today_ist()) || '/0001', 'receipt number format');
select pg_temp.check((select outstanding from student_balances where admission_no='EK-055') = 600, 'B outstanding 600 after paying 1000');
select pg_temp.check((select balance from dues_status d join students s on s.id=d.student_id
                      where s.admission_no='EK-055' and d.period < date_trunc('month', today_ist())) = 0, 'oldest month cleared first (FIFO)');

-- A pays 10000 in advance up to 2 months ahead
select record_payment((select id from students where admission_no='EK-101'), 10000, 'upi', 'UPI-REF-9', null, null,
                      (date_trunc('month', today_ist()) + interval '2 month')::date);
select pg_temp.check((select outstanding from student_balances where admission_no='EK-101') = 0, 'A current dues cleared');
select pg_temp.check((select sum(balance) from dues_status d join students s on s.id=d.student_id where s.admission_no='EK-101') = 2100,
                     'A advance: next month paid, month after has 2100 left (12100-10000)');

-- cancel B's receipt
select cancel_payment((select id from payments where receipt_no like '%/0001'), 'wrong student');
select pg_temp.check((select outstanding from student_balances where admission_no='EK-055') = 1600, 'cancel restores dues');

-- B overpays 2000 -> 400 credit, applied automatically when next month is billed
select record_payment((select id from students where admission_no='EK-055'), 2000, 'cash');
select pg_temp.check((select credit from student_balances where admission_no='EK-055') = 400, 'B credit 400');
select generate_monthly_dues((date_trunc('month', today_ist()) + interval '1 month')::date);
select pg_temp.check((select credit from student_balances where admission_no='EK-055') = 0, 'credit consumed by next month bill');
select pg_temp.check((select sum(balance) from dues_status d join students s on s.id=d.student_id where s.admission_no='EK-055') = 400,
                     'B next month: 800 - 400 credit = 400 left');
select pg_temp.check((select count(*) from dues d join students s on s.id=d.student_id where s.admission_no='EK-101') = 8,
                     'regenerating an advance-billed month adds no duplicates');

-- waive A's annual charges -> money moves to the next unpaid due
update dues set waived = true where description = 'Annual Charges' and student_id = (select id from students where admission_no='EK-101');
select pg_temp.check((select sum(balance) from dues_status d join students s on s.id=d.student_id where s.admission_no='EK-101') = 0,
                     'waiver frees 2500 which clears the remaining 2100');
select pg_temp.check((select credit from student_balances where admission_no='EK-101') = 400, 'leftover 400 kept as credit');

-- reminders
update payments set cancelled = true where student_id = (select id from students where admission_no='EK-101');
delete from payment_allocations where payment_id in (select id from payments where cancelled);
select pg_temp.check((select count(*) from reminder_candidates(date_trunc('month', today_ist())::date)) = 1, 'day 1: due notice to A only (B is paid up)');
-- due-day and overdue reminders are queued by the fee agent for approval, not sent automatically
select pg_temp.check((select count(*) from reminder_candidates(date_trunc('month', today_ist())::date + 9)) = 0, 'due day: no automatic reminder (fee agent handles it)');
select pg_temp.check((select count(*) from reminder_candidates(date_trunc('month', today_ist())::date + 11)) = 0, 'no message on off days');
select pg_temp.check((select count(*) from reminder_candidates(date_trunc('month', today_ist())::date + 14)) = 0, 'overdue: no automatic reminder (fee agent handles it)');
insert into wa_messages (student_id, kind, to_number, status, created_at)
select id, 'overdue', whatsapp, 'sent', now() from students where admission_no='EK-101';
select pg_temp.check((select count(*) from reminder_candidates(today_ist())) = 0 or extract(day from today_ist()) not in (15,20,25), 'no duplicate same day');

select 'candidates on 15th' as t, * from reminder_candidates(date_trunc('month', today_ist())::date + 14);
select jsonb_pretty(receipt_details((select id from payments where not cancelled limit 1)));
select jsonb_pretty(dashboard_stats());
select name, class_name, outstanding, overdue, months_pending, credit from student_balances;

-- opening balance + extra charges
select add_charge((select id from students where admission_no='EK-055'), 'Old dues from register', 1200, null, true);
select pg_temp.check((select outstanding from student_balances where admission_no='EK-055') = 1200, 'opening balance shows as pending');
select pg_temp.check((select period from dues d join fee_heads f on f.id=d.fee_head_id join students s on s.id=d.student_id
                      where f.name='Previous Balance' and s.admission_no='EK-055') < (select fee_start_month from students where admission_no='EK-055'),
                     'opening balance sits before first billed month (cleared first)');
select add_charge((select id from students where admission_no='EK-055'), 'Books', 450);
select add_charge((select id from students where admission_no='EK-055'), 'Uniform', 900);
select pg_temp.check((select amount from dues where description = 'Books, Uniform') = 1350, 'same-month extra charges merge');

-- RLS: a logged-in non-staff user sees nothing; staff sees students
insert into auth.users values ('00000000-0000-0000-0000-000000000001','desk@ekk'), ('00000000-0000-0000-0000-000000000002','random@x');
insert into staff values ('00000000-0000-0000-0000-000000000001','Front Desk','staff');
grant select, insert, update on all tables in schema fees to authenticated;
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from students) = 0, 'RLS hides data from non-staff');
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from student_balances) = 2, 'staff sees students');
select pg_temp.check((record_payment((select id from students where admission_no='EK-101'), 500, 'cash')).received_by is not null, 'staff can record payment');
do $$ begin perform cancel_payment((select id from payments order by created_at desc limit 1), 'x');
  raise exception 'FAIL: staff cancelled'; exception when others then
  if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: staff cannot cancel receipts (%)', sqlerrm; end $$;
reset role;

-- period summary
select pg_temp.check((collection_summary(date_trunc('month', today_ist())::date, today_ist())->>'collected')::numeric
                     = (select coalesce(sum(amount),0) from payments where not cancelled and paid_on >= date_trunc('month', today_ist())), 'month summary matches payments');
select pg_temp.check(jsonb_array_length(collection_summary(null, null)->'months') >= 1, 'all-time summary has month rows');
select jsonb_pretty(collection_summary(null, null));
