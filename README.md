# EuroKids Kreeri — Fee Management Portal

A web portal for the front desk and admin: every student's dues are billed automatically each month,
payments (cash / UPI at the desk) produce a numbered PDF receipt that goes to the parent on WhatsApp,
and reminders go out by themselves until the fee is cleared.

```
Parent pays at desk ──► Front desk: Collect fee ──► record_payment()  ──► oldest dues cleared first
                                                  └► send-receipt fn  ──► PDF → Storage → WhatsApp to parent
1st of month, 6 AM   ──► pg_cron ──► generate_monthly_dues() ──► advance money applied automatically
Daily, 10:30 AM      ──► pg_cron ──► send-reminders fn ──► due notice (1st) · reminder (due day) · overdue (every 5 days)
```

## What's inside

| Path | What it is |
|---|---|
| `supabase/migrations/…_schema.sql` | Tables, views, row-level security, `receipts` storage bucket |
| `supabase/migrations/…_fee_logic.sql` | Billing, FIFO allocation, receipt numbers, reminders, dashboard |
| `supabase/migrations/…_cron.sql` | The two automatic jobs (monthly billing, daily WhatsApp) |
| `supabase/seed.sql` | Classes (Playgroup → Euro Senior) and **sample** fee amounts |
| `supabase/functions/send-receipt` | Builds the PDF receipt and sends it on WhatsApp |
| `supabase/functions/send-reminders` | Daily reminders + the portal's "Remind" buttons |
| `supabase/functions/whatsapp-webhook` | Updates sent → delivered → read in the WhatsApp log |
| `web/` | The portal (React + Vite), works on phone and desktop |
| `docs/whatsapp-templates.md` | The 3 message templates to submit to Meta |
| `docs/students-import-sample.csv` | Import format for your existing students |
| `tests/` | 24 scenario tests for the fee logic (`sudo tests/run.sh` with local Postgres) |

## How fees work

- **Fee structure** (Settings): one amount per class per fee head. Monthly heads (Tuition, Transport) are
  billed on the 1st; one-time heads (Admission, Annual) once, in the admission month. Transport is billed
  only to van users. Concession % applies to heads marked "concession applies".
- **New admission**: billed from the admission month, including one-time fees.
- **Imported students**: billed from the month you choose; no admission fee.
- **Payments** clear the oldest pending fee first. Extra money is kept as **advance** and used
  automatically when the next month is billed. "Paying in advance?" bills future months immediately.
- **Receipts**: `EKK/2026-27/0001`, numbered per academic year (April–March), never reused.
  Admins can cancel a wrong receipt; its money is taken back off the ledger.
- **Waive / discount** a single fee by tapping it in the student's ledger.
- Changing a student's class, transport or concession affects **future** bills only.

## Setup (about 45 minutes, most of it waiting for Meta template approval)

### 1. Supabase project
```bash
npm i -g supabase
supabase login
supabase init                       # inside this folder, keep the existing supabase/ dir
supabase link --project-ref <project-ref>
supabase db push                    # runs the migrations in supabase/migrations
psql "<connection string>" -f supabase/seed.sql   # or paste seed.sql in the SQL editor
```
> Before `db push`, run the two `vault.create_secret(...)` lines from the top of `…_cron.sql` in the SQL editor
> (project URL + a long random `cron_secret`), otherwise the daily WhatsApp job can't call the function.

Then fix the sample fee amounts in the portal under **Settings → Fee structure**.

### 2. First admin login
Supabase → Authentication → **Add user** (email + password). Then in the SQL editor:
```sql
insert into public.staff (user_id, name, role)
select id, 'Sheikh Sajad', 'admin' from auth.users where email = 'you@example.com';
```
Front-desk staff: create their login the same way, then add them in **Settings → Staff**.

### 3. WhatsApp Cloud API
1. Meta Business → WhatsApp → add the school number, note the **Phone number ID**.
2. Create a **System user** with a permanent token (`whatsapp_business_messaging` permission).
3. Submit the three templates in `docs/whatsapp-templates.md` (Utility category).
4. Set the secrets and deploy:
```bash
supabase secrets set \
  WA_TOKEN=<permanent token> \
  WA_PHONE_NUMBER_ID=<phone number id> \
  WA_VERIFY_TOKEN=<any random string> \
  WA_APP_SECRET=<Meta app secret> \
  CRON_SECRET=<same value as the vault cron_secret>

supabase functions deploy send-receipt
supabase functions deploy send-reminders
supabase functions deploy whatsapp-webhook --no-verify-jwt
```
5. Meta app → WhatsApp → Configuration → Webhook:
   URL `https://<project-ref>.supabase.co/functions/v1/whatsapp-webhook`, verify token = `WA_VERIFY_TOKEN`,
   subscribe to **messages**.

### 4. Portal
```bash
cd web
cp .env.example .env        # fill in the project URL + anon key
npm install
npm run dev                 # http://localhost:5173
npm run build               # static files in web/dist
```
Host `web/dist` anywhere static — e.g. GitHub Pages at `fees.sbnapps.com`, like the winter-school form,
or Netlify / Vercel / Cloudflare Pages. Add that URL in Supabase → Authentication → URL configuration.

### 5. Bring in existing students
Fill `docs/students-import-sample.csv` from your current register (Excel → Save as CSV), then
**Students → Import CSV** and choose the month to start billing from (usually this month).
Put any old dues a child still owes in the `opening_balance` column — it shows as "Previous balance"
and is cleared first when they pay. Later you can add old balances or one-off charges (books, uniform,
exam fee) from the student's page with **+ Charge**.

## Daily use (front desk)
1. **Collect** → type the child's or parent's name → amount is pre-filled with what's pending.
2. Pick Cash / UPI (enter the UTR for UPI) → **Save & generate receipt**. Parent gets the PDF on WhatsApp.
3. **Receipts** shows cash vs UPI for the day — match it against the cash box.
4. **Pending** lists everyone who owes; tick names → **Remind on WhatsApp** for an extra nudge.

## Testing the WhatsApp jobs by hand
```bash
# pretend today is the 15th and run the reminder job once
curl -X POST https://<project-ref>.supabase.co/functions/v1/send-reminders \
  -H "x-cron-secret: <CRON_SECRET>" -H "Content-Type: application/json" \
  -d '{"mode":"auto","today":"2026-12-15"}'
```
