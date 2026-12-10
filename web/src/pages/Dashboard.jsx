import { supabase, q, callFn } from "../lib/supabase.js";
import { inr, fmtDate, METHODS, statusOf } from "../lib/util.js";
import { Spinner, Stat, Badge, Empty, useLoad, useApp, navigate } from "../components/ui.jsx";
import { useState } from "react";
import { Plus, BellRing, AlertTriangle, Users } from "lucide-react";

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
  const monthName = new Date().toLocaleDateString("en-IN", { month: "long" });
  const m = s.by_method_month || {};
  const coll = Number(s.collected_month) || 0;
  const base = Math.max(Number(s.billed_month) || 0, coll, 1);
  const seg = (v) => (Number(v || 0) / base) * 100 + "%";
  const other = Number(m.bank || 0) + Number(m.cheque || 0);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"}, {staff.name.split(" ")[0]}</h1>
          <p className="muted">{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}</p>
        </div>
        <button className="btn primary" onClick={() => navigate("/collect")}><Plus size={17} strokeWidth={2.4} />Collect fee</button>
      </header>

      <section className="hero" aria-label={`${monthName} collection`}>
        <div className="hero-main">
          <h2>Collected in {monthName}</h2>
          <div className="hero-figure">
            <strong>{inr(coll)}</strong>
            <span>of {inr(s.billed_month)} billed this month{collectedPct ? `, ${collectedPct}%` : ""}</span>
          </div>
          <div className="collect-bar" role="img" aria-label={`${collectedPct}% of this month's fees collected`}>
            <i className="cash" style={{ width: seg(m.cash) }} />
            <i className="upi" style={{ width: seg(m.upi) }} />
            <i className="other" style={{ width: seg(other) }} />
          </div>
          <div className="legend">
            <span><i className="cash" />Cash <b>{inr(m.cash)}</b></span>
            <span><i className="upi" />UPI <b>{inr(m.upi)}</b></span>
            {other > 0 && <span><i className="other" />Bank and cheque <b>{inr(other)}</b></span>}
            <span>Today <b>{inr(s.collected_today)}</b></span>
          </div>
        </div>
        <div className="hero-side">
          <div>
            <span className="k"><Users size={15} />Pending till today</span>
            <span className="v">{inr(s.outstanding)}</span>
            <span className="h">{s.students - s.fully_paid} of {s.students} students</span>
          </div>
          <div>
            <span className="k"><AlertTriangle size={15} />Past the due date</span>
            <span className={`v ${Number(s.overdue) > 0 ? "red" : ""}`}>{inr(s.overdue)}</span>
            <span className="h">{s.defaulters} students, {s.messages_month} WhatsApp messages sent this month</span>
          </div>
        </div>
      </section>

      <div className="grid2">
        <section className="card">
          <div className="card-head"><h2>Needs follow-up</h2><a href="#/dues">See all</a></div>
          {overdue.length === 0 ? <Empty>Nobody owes anything right now.</Empty> : (
            <ul className="list">
              {overdue.map((st) => {
                const t = statusOf(st);
                return (
                  <li key={st.student_id}>
                    <div className="grow" onClick={() => navigate("/student/" + st.student_id)}>
                      <b>{st.name}</b> <Badge tone={t.tone}>{t.label}</Badge>
                      <small>{st.class_name}, {st.parent_name}, {st.months_pending} month{st.months_pending == 1 ? "" : "s"}</small>
                    </div>
                    <div className="amt">{inr(st.outstanding)}</div>
                    <button className="btn sm" disabled={busy === st.student_id} onClick={() => remind(st)}>
                      <BellRing size={14} />{busy === st.student_id ? "Sending" : "Remind"}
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
          <div className="card-head" style={{ marginTop: 22 }}><h2>Latest receipts</h2><a href="#/receipts">All receipts</a></div>
          {recent.length === 0 ? <Empty>No payments yet.</Empty> : (
            <ul className="list compact">
              {recent.map((p) => (
                <li key={p.id}>
                  <div className="grow"><b>{p.students?.name}</b><small>{p.receipt_no}, {fmtDate(p.paid_on)}, {METHODS[p.method]}</small></div>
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
