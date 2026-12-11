-- Fee Agent: owner's WhatsApp number + daily 11:00 IST run
alter table fees.settings add column if not exists owner_whatsapp text;

select cron.unschedule('fees-agent-daily') where exists (select 1 from cron.job where jobname = 'fees-agent-daily');
select cron.schedule('fees-agent-daily', '30 5 * * *', $job$
with t as (insert into fees.cron_tokens default values returning token)
select net.http_post(
  url := 'https://jedsfmvforjnlytvgtcu.supabase.co/functions/v1/fees-agent',
  headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', (select token::text from t)),
  body := '{}'::jsonb,
  timeout_milliseconds := 300000)
$job$);
