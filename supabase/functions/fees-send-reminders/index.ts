// Called two ways:
//  • daily by pg_cron with a one-time x-cron-token header, body { mode: "auto" }  → due notices / reminders / overdue
//  • from the portal by staff, body { student_ids: [...] }              → "Send reminder now"
import { admin, cors, fmtDate, inr, isCron, json, staffFromRequest } from "../_shared/common.ts";
import { sendTemplate, TEMPLATES } from "../_shared/whatsapp.ts";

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
