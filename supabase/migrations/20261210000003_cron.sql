-- EuroKids Kreeri — Fee Management
-- 3. Automatic jobs (pg_cron + pg_net)
--
-- BEFORE running this file, store two secrets in Vault (SQL editor):
--   select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
--   select vault.create_secret('<a long random string>',           'cron_secret');
-- and set the same CRON_SECRET for the edge functions:
--   supabase secrets set CRON_SECRET=<same long random string>

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 1st of every month, 06:00 IST (00:30 UTC): bill all active students for the new month
select cron.schedule(
  'ekk-generate-monthly-dues',
  '30 0 1 * *',
  $$ select public.generate_monthly_dues(); $$
);

-- Every day, 10:30 IST (05:00 UTC): send due notices / reminders / overdue messages on WhatsApp
select cron.schedule(
  'ekk-whatsapp-reminders',
  '0 5 * * *',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/send-reminders',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body    := '{"mode":"auto"}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
