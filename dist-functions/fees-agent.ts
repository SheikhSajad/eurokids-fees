// Bundled for dashboard deploy — source: supabase/functions/fees-agent



// ── function ──
// Bundled for dashboard deploy — fees-agent
// EuroKids Fee Agent: Claude decides who should get a fee reminder today and
// queues them in fees.agent_reminder_queue. Nothing is sent to parents here —
// the owner approves on WhatsApp (handled in fees-whatsapp-webhook).
// Called daily by pg_cron with a one-time x-cron-token, or by portal staff.
// Deploy with JWT verification OFF. Secrets: ANTHROPIC_API_KEY (+ existing WA_TOKEN, WA_PHONE_NUMBER_ID).
// Optional: AGENT_MODEL (default claude-sonnet-5-5), WA_TEMPLATE_AGENT_SUMMARY (default fee_agent_summary).
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function admin() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
    db: { schema: "fees" },
  });
}
type Db = ReturnType<typeof admin>;

async function isCron(req: Request, db: Db) {
  const token = req.headers.get("x-cron-token");
  if (!token || !/^[0-9a-f-]{36}$/i.test(token)) return false;
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data } = await db.from("cron_tokens").delete().eq("token", token).gte("created_at", since).select("token");
  await db.from("cron_tokens").delete().lt("created_at", since);
  return (data?.length ?? 0) > 0;
}

async function isStaff(req: Request, db: Db) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) return false;
  const { data } = await db.from("staff").select("user_id").eq("user_id", user.id).maybeSingle();
  return !!data;
}

const inr = (n: number | string) => Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 });

async function sendTemplate(to: string, template: string, params: string[]) {
  const token = Deno.env.get("WA_TOKEN"), phoneId = Deno.env.get("WA_PHONE_NUMBER_ID");
  if (!token || !phoneId) return { ok: false, error: "WhatsApp not configured" };
  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp", to, type: "template",
      template: {
        name: template, language: { code: Deno.env.get("WA_LANG") ?? "en" },
        components: [{ type: "body", parameters: params.map((t) => ({ type: "text", text: String(t || "-") })) }],
      },
    }),
  });
  const data = await res.json().catch(() => ({}));
  return res.ok ? { ok: true, id: data.messages?.[0]?.id } : { ok: false, error: data?.error?.message ?? `HTTP ${res.status}` };
}

// ── The agent ────────────────────────────────────────────────────────────
const SYSTEM = `You are the fee assistant for EuroKids Kreeri, a preschool in Kreeri, Kashmir. Each morning you decide which parents should get a fee reminder today and put them in the reminder queue. You NEVER send messages yourself — the owner approves every batch on WhatsApp, and the school's own system sends the approved reminders.

How to work:
1. Call get_pending_fees once. It returns every active student who owes money: outstanding, overdue (amount past its due date), oldest_due, days_overdue, months_pending, last_paid_on, last_reminded_at, reminders_this_month.
2. Decide for each student:
   - SKIP if overdue is 0 (nothing is past its due date yet).
   - SKIP if last_paid_on is within the last 3 days (they are paying; give them time).
   - SKIP if whatsapp is missing; list these in your final answer so the office can add the number.
   - Otherwise remind them.
3. Call queue_reminder for each student you chose, most overdue first. You may call it for several students in one turn. The tool enforces the school's limits (gap between reminders, monthly cap, 40 per day) and may answer reminded_recently, monthly_limit_reached, already_queued, bad_or_missing_phone or not_due — that is fine, just move on. If it answers daily_limit_reached, stop.
4. The note is one short line for the owner explaining your choice, e.g. "3 months pending, 45 days overdue, 2nd reminder this month". Start the note with "CHECK:" if something looks unusual: outstanding above 20000, more than 4 months pending, or already 2+ reminders this month with no payment.

Rules: use only the data the tools return — never invent students, amounts or numbers. If get_pending_fees fails, stop and say so.

Final answer (3-5 short lines, plain text): how many queued, how many skipped and why, and anything the owner should check.`;

const TOOLS = [
  {
    name: "get_pending_fees",
    description: "Returns all active EuroKids students who owe fees. Takes no input.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "queue_reminder",
    description: "Queues ONE fee reminder for owner approval. Returns {result}: queued, already_queued, reminded_recently, monthly_limit_reached, not_due, bad_or_missing_phone or daily_limit_reached.",
    input_schema: {
      type: "object",
      properties: {
        student_id: { type: "string", description: "The student_id exactly as returned by get_pending_fees" },
        note: { type: "string", description: "One short line for the owner explaining why" },
      },
      required: ["student_id", "note"],
    },
  },
];

async function runTool(db: Db, name: string, input: Record<string, string>) {
  if (name === "get_pending_fees") {
    const { data, error } = await db.from("agent_input").select("*").order("days_overdue", { ascending: false });
    return error ? { error: error.message } : { students: data, today: new Date().toISOString().slice(0, 10) };
  }
  if (name === "queue_reminder") {
    const { data, error } = await db.rpc("agent_queue_reminder", { p_student_id: input.student_id, p_note: input.note ?? "" });
    return error ? { error: error.message } : data;
  }
  return { error: `unknown tool ${name}` };
}

async function runAgent(db: Db) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("ANTHROPIC_API_KEY secret is not set");
  const today = new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const messages: unknown[] = [{ role: "user", content: `Today is ${today}. Review the pending EuroKids fees and queue today's reminders.` }];

  for (let turn = 0; turn < 25; turn++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: Deno.env.get("AGENT_MODEL") ?? "claude-sonnet-5-5",
        max_tokens: 4096, system: SYSTEM, tools: TOOLS, messages,
      }),
    });
    const msg = await res.json();
    if (!res.ok) throw new Error(`Claude API: ${msg?.error?.message ?? res.status}`);
    messages.push({ role: "assistant", content: msg.content });

    if (msg.stop_reason !== "tool_use") {
      return (msg.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("\n").trim();
    }
    const results = [];
    for (const block of msg.content) {
      if (block.type !== "tool_use") continue;
      const out = await runTool(db, block.name, block.input ?? {});
      results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out) });
    }
    messages.push({ role: "user", content: results });
  }
  return "Stopped after too many steps.";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const db = admin();
  if (!(await isCron(req, db)) && !(await isStaff(req, db))) return json({ error: "Unauthorised" }, 401);

  try {
    const report = await runAgent(db);
    const { data: summary } = await db.rpc("agent_queue_summary");
    const { data: st } = await db.from("settings").select("owner_whatsapp").eq("id", 1).maybeSingle();

    let notified: unknown = "nothing queued";
    if (summary?.count > 0 && st?.owner_whatsapp) {
      notified = await sendTemplate(st.owner_whatsapp,
        Deno.env.get("WA_TEMPLATE_AGENT_SUMMARY") ?? "fee_agent_summary",
        [String(summary.count), inr(summary.total)]);
    } else if (summary?.count > 0) {
      notified = "owner_whatsapp is not set in fees.settings";
    }
    return json({ report, summary, notified });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
