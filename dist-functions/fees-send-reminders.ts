// Bundled for dashboard deploy — source: supabase/functions/fees-send-reminders
import { createClient } from "npm:@supabase/supabase-js@2";

// ── from _shared/common.ts ──

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export type Db = ReturnType<typeof admin>;

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

/** Service-role client: bypasses RLS. Only used after the caller is verified. */
export function admin() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
    db: { schema: "fees" },
  });
}

/** Returns the staff row for the logged-in caller, or null. */
export async function staffFromRequest(req: Request, db: Db) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) return null;
  const { data } = await db.from("staff").select("user_id, name, role").eq("user_id", user.id).maybeSingle();
  return data;
}

/** The daily pg_cron job creates a one-time token in fees.cron_tokens; accept it once, within 10 minutes. */
export async function isCron(req: Request, db: Db) {
  const token = req.headers.get("x-cron-token");
  if (!token || !/^[0-9a-f-]{36}$/i.test(token)) return false;
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data } = await db.from("cron_tokens").delete().eq("token", token).gte("created_at", since).select("token");
  await db.from("cron_tokens").delete().lt("created_at", since); // tidy up stale ones
  return (data?.length ?? 0) > 0;
}

export const inr = (n: number | string) =>
  Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 });

export const fmtDate = (d: string) =>
  new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

// ── from _shared/whatsapp.ts ──
// WhatsApp Cloud API (Meta) — template messages only, so they work outside the 24-hour window.
// Secrets: WA_TOKEN (permanent system-user token), WA_PHONE_NUMBER_ID
// Optional: WA_LANG (default "en"), WA_TEMPLATE_RECEIPT / WA_TEMPLATE_NOTICE / WA_TEMPLATE_REMINDER

const GRAPH = "https://graph.facebook.com/v21.0";

export const TEMPLATES = {
  receipt: Deno.env.get("WA_TEMPLATE_RECEIPT") ?? "fee_receipt",
  notice: Deno.env.get("WA_TEMPLATE_NOTICE") ?? "fee_due_notice",
  reminder: Deno.env.get("WA_TEMPLATE_REMINDER") ?? "fee_reminder",
};

export type SendResult = { ok: true; id: string } | { ok: false; error: string };

export async function sendTemplate(
  to: string,
  template: string,
  bodyParams: string[],
  document?: { url: string; filename: string },
): Promise<SendResult> {
  const token = Deno.env.get("WA_TOKEN");
  const phoneId = Deno.env.get("WA_PHONE_NUMBER_ID");
  if (!token || !phoneId) return { ok: false, error: "WhatsApp is not configured (WA_TOKEN / WA_PHONE_NUMBER_ID)" };

  const components: unknown[] = [];
  if (document) {
    components.push({
      type: "header",
      parameters: [{ type: "document", document: { link: document.url, filename: document.filename } }],
    });
  }
  components.push({
    type: "body",
    // WhatsApp rejects empty params and newlines/tabs inside params
    parameters: bodyParams.map((t) => ({ type: "text", text: String(t || "-").replace(/[\n\t]+/g, " ").slice(0, 1000) })),
  });

  try {
    const res = await fetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: { name: template, language: { code: Deno.env.get("WA_LANG") ?? "en" }, components },
      }),
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data?.error?.error_data?.details ?? data?.error?.message ?? `HTTP ${res.status}` };
    return { ok: true, id: data.messages?.[0]?.id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// ── function ──
// Called two ways:
//  • daily by pg_cron with a one-time x-cron-token header, body { mode: "auto" }  → due notices / reminders / overdue
//  • from the portal by staff, body { student_ids: [...] }              → "Send reminder now"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const db = admin();
  const cron = await isCron(req, db);
  const staff = cron ? null : await staffFromRequest(req, db);
  if (!cron && !staff) return json({ error: "Unauthorised" }, 401);

  const body = await req.json().catch(() => ({}));
  const results: { student_id: string; kind: string; ok: boolean; error?: string }[] = [];

  type Job = { student_id: string; kind: string; to: string; template: string; params: string[] };
  const jobs: Job[] = [];

  if (Array.isArray(body.student_ids) && body.student_ids.length) {
    // Manual reminder from the portal
    for (const id of body.student_ids.slice(0, 300)) {
      const { data } = await db.rpc("student_due_summary", { p_student: id });
      const s = data?.[0];
      if (!s || !s.whatsapp || Number(s.outstanding) <= 0) {
        results.push({ student_id: id, kind: "manual", ok: false, error: "Nothing pending or no WhatsApp number" });
        continue;
      }
      jobs.push({
        student_id: id, kind: "manual", to: s.whatsapp, template: TEMPLATES.reminder,
        params: [s.parent_name, inr(s.outstanding), s.student_name, s.months ?? "school fee"],
      });
    }
  } else if (cron) {
    // Automatic daily run
    const { data, error } = await db.rpc("reminder_candidates", { p_today: body.today ?? null });
    if (error) return json({ error: error.message }, 500);
    for (const c of data ?? []) {
      if (c.kind === "due_notice") {
        jobs.push({
          student_id: c.student_id, kind: c.kind, to: c.whatsapp, template: TEMPLATES.notice,
          params: [c.parent_name, c.student_name, c.months, inr(c.outstanding), fmtDate(c.pay_by)],
        });
      } else {
        jobs.push({
          student_id: c.student_id, kind: c.kind, to: c.whatsapp, template: TEMPLATES.reminder,
          params: [c.parent_name, inr(c.outstanding), c.student_name, c.months],
        });
      }
    }
  } else {
    return json({ error: "student_ids required" }, 400);
  }

  for (const j of jobs) {
    const res = await sendTemplate(j.to, j.template, j.params);
    await db.from("wa_messages").insert({
      student_id: j.student_id, kind: j.kind, to_number: j.to, template: j.template, params: j.params,
      status: res.ok ? "sent" : "failed", wa_message_id: res.ok ? res.id : null, error: res.ok ? null : res.error,
    });
    results.push({ student_id: j.student_id, kind: j.kind, ok: res.ok, error: res.ok ? undefined : res.error });
    await sleep(120); // stay well under Cloud API rate limits
  }

  return json({
    sent: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  });
});
