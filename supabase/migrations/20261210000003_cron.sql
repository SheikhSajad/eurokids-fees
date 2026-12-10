-- EuroKids Kreeri — Fee Management
-- 3. Automatic jobs (pg_cron + pg_net)
-- Replace <project-ref> below with your project ref before running.
-- No stored secret is needed: each run creates a one-time token that the edge function checks and deletes.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 1st of every month, 06:00 IST (00:30 UTC): bill all active students for the new month
select cron.schedule('fees-generate-monthly-dues', '30 0 1 * *', $$ select fees.generate_monthly_dues(); $$);

-- Every day, 10:30 IST (05:00 UTC): WhatsApp due notices / reminders / overdue messages
select cron.schedule('fees-whatsapp-reminders', '0 5 * * *', $$
  with t as (insert into fees.cron_tokens default values returning token)
  select net.http_post(
    url     := 'https://<project-ref>.supabase.co/functions/v1/fees-send-reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', (select token::text from t)),
    body    := '{"mode":"auto"}'::jsonb,
    timeout_milliseconds := 120000)
$$);
