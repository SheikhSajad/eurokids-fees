import { supabase, q, callFn } from "../lib/supabase.js";
import { inr, fmtDate, METHODS, statusOf } from "../lib/util.js";
import { Spinner, Stat, Badge, Empty, useLoad, useApp, navigate } from "../components/ui.jsx";
import { useState } from "react";

export default function Dashboard() {
  const { toast, staff } = useApp();
  const [busy, setBusy] = useState(null);
  const [data, loading, error] = useLoad(async () => {
    const [stats, overdue, recent] = await Promise.all([
      q(supabase.rpc("dashboard_stats")),
      q(supabase.from("student_balances").select("*").eq("status", "active").gt("outstanding", 0)
        .order("overdue", { ascending: false }).order("outstanding", { ascending: false }).limit(8)),
      q(supabase.from("payments").select("id, receipt_no, amount, method, paid_on, students(name)")
        .eq("cancelled", false).order("created_at", { ascending: false }).limit(6)),
    ]);
    return { stats, overdue, recent };
  });

  if (loading) return <Spinner />;
  if (error) return <div className="alert red">{error}</div>;
  const { stats: s, overdue, recent } = data;
  const maxClass = Math.max(1, ...s.by_class.map((c) => Number(c.outstanding)));
  const collectedPct = s.billed_month > 0 ? Math.min(100, Math.round((s.collected_month / s.billed_month) * 100)) : 0;

  async function remind(st) {
    setBusy(st.student_id);
    try {
      const r = await callFn("fees-send-reminders", { student_ids: [st.student_id] });
      r.sent ? toast(`Reminder sent to ${st.parent_name}`) : toast(r.results?.[0]?.error || "Not sent", "err");
    } catch (e) { toast(e.message, "err"); }
    setBusy(null);
  }

  const hour = new Date().getHours();
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"}, {staff.name.split(" ")[0]}</h1>
          <p className="muted">{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}</p>
        </div>
        <button className="btn primary" onClick={() => navigate("/collect")}>+ Collect fee</button>
      </header>

      <section className="stats">
        <Stat label="Pending till today" value={inr(s.outstanding)} hint={`${s.students - s.fully_paid} of ${s.students} students`} tone="amber" />
        <Stat label="Overdue" value={inr(s.overdue)} hint={`${s.defaulters} students past due date`} tone="red" />
        <Stat label="Collected this month" value={inr(s.collected_month)} hint={`${collectedPct}% of ${inr(s.billed_month)} billed`} tone="green" />
        <Stat label="Collected today" value={inr(s.collected_today)} hint={`${s.messages_month} WhatsApp messages this month`} />
      </section>

      <div className="progress"><div style={{ width: collectedPct + "%" }} /></div>

      <div className="grid2">
        <section className="card">
          <div className="card-head"><h2>Needs follow-up</h2><a href="#/dues">See all →</a></div>
          {overdue.length === 0 ? <Empty>Everyone is paid up. 🎉</Empty> : (
            <ul className="list">
              {overdue.map((st) => {
                const t = statusOf(st);
                return (
                  <li key={st.student_id}>
                    <div className="grow" onClick={() => navigate("/student/" + st.student_id)}>
                      <b>{st.name}</b> <Badge tone={t.tone}>{t.label}</Badge>
                      <small>{st.class_name} · {st.parent_name} · {st.months_pending} month{st.months_pending == 1 ? "" : "s"}</small>
                    </div>
                    <div className="amt">{inr(st.outstanding)}</div>
                    <button className="btn sm" disabled={busy === st.student_id} onClick={() => remind(st)}>
                      {busy === st.student_id ? "…" : "Remind"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="card">
          <div className="card-head"><h2>Pending by class</h2></div>
          {s.by_class.length === 0 ? <Empty>No students yet.</Empty> : s.by_class.map((c) => (
            <div className="bar-row" key={c.name}>
              <div className="bar-label"><b>{c.name}</b><small>{c.pending_students}/{c.students} pending</small></div>
              <div className="bar"><div style={{ width: (Number(c.outstanding) / maxClass) * 100 + "%" }} /></div>
              <div className="amt">{inr(c.outstanding)}</div>
            </div>
          ))}
          <div className="card-head" style={{ marginTop: 18 }}><h2>Latest receipts</h2><a href="#/receipts">All →</a></div>
          {recent.length === 0 ? <Empty>No payments yet.</Empty> : (
            <ul className="list compact">
              {recent.map((p) => (
                <li key={p.id}>
                  <div className="grow"><b>{p.students?.name}</b><small>{p.receipt_no} · {fmtDate(p.paid_on)} · {METHODS[p.method]}</small></div>
                  <div className="amt green">{inr(p.amount)}</div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
