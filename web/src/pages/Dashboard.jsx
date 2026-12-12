import { supabase, q, callFn } from "../lib/supabase.js";
import { inr, fmtDate, METHODS, statusOf, today, monthStart, monthLabel } from "../lib/util.js";
import { Spinner, Stat, Badge, Empty, useLoad, useApp, navigate } from "../components/ui.jsx";
import { useState, useMemo } from "react";
import { Plus, BellRing, AlertTriangle, Users } from "lucide-react";

// Period options for the collection panel. Dates are inclusive, local (IST).
function lastDay(monthStr) {
  const [y, m] = monthStr.split("-").map(Number);
  const d = new Date(y, m, 0);
  return `${y}-${String(m).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function sessionStart() {
  const d = new Date();
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-04-01`;
}
function periodRange(key) {
  if (key === "this") return { from: monthStart(0), to: today(), title: `Collected in ${monthLabel(monthStart(0)).split(" ")[0]}`, billedLabel: "billed this month" };
  if (key === "last") return { from: monthStart(-1), to: lastDay(monthStart(-1)), title: `Collected in ${monthLabel(monthStart(-1))}`, billedLabel: "billed that month" };
  if (key === "session") {
    const f = sessionStart(); const y = Number(f.slice(0, 4));
    return { from: f, to: today(), title: `Collected this session, ${y}-${String((y + 1) % 100).padStart(2, "0")}`, billedLabel: "billed so far this session" };
  }
  if (key === "all") return { from: null, to: today(), title: "Collected since the portal started", billedLabel: "billed in total" };
  // a specific month "YYYY-MM-01"
  return { from: key, to: lastDay(key) < today() ? lastDay(key) : today(), title: `Collected in ${monthLabel(key)}`, billedLabel: "billed that month" };
}

function CollectionPanel({ s }) {
  const [period, setPeriod] = useState("this");
  const range = useMemo(() => periodRange(period), [period]);
  const [sum, loading] = useLoad(() => q(supabase.rpc("collection_summary", { p_from: range.from, p_to: range.to })), [range.from, range.to]);
  const pickMonths = useMemo(() => Array.from({ length: 12 }, (_, i) => monthStart(-i - 2)), []);

  const m = sum?.by_method || {};
  const coll = Number(sum?.collected) || 0;
  const billed = Number(sum?.billed) || 0;
  const pct = billed > 0 ? Math.min(100, Math.round((coll / billed) * 100)) : 0;
  const base = Math.max(billed, coll, 1);
  const seg = (v) => (Number(v || 0) / base) * 100 + "%";
  const other = Number(m.bank || 0) + Number(m.cheque || 0);
  const months = sum?.months ?? [];
  const maxMonth = Math.max(1, ...months.map((x) => Math.max(Number(x.billed), Number(x.collected))));
  const preset = ["this", "last", "session", "all"].includes(period);

  return (
    <>
      <div className="period-bar" role="group" aria-label="Collection period">
        <div className="chips">
          {[["this", "This month"], ["last", "Last month"], ["session", "This session"], ["all", "All time"]].map(([k, l]) => (
            <button key={k} className={`chip ${period === k ? "on" : ""}`} aria-pressed={period === k} onClick={() => setPeriod(k)}>{l}</button>
          ))}
        </div>
        <select className={`month-pick ${!preset ? "on" : ""}`} value={preset ? "" : period} onChange={(e) => e.target.value && setPeriod(e.target.value)} aria-label="Pick a month">
          <option value="">Pick a month</option>
          {pickMonths.map((mm) => <option key={mm} value={mm}>{monthLabel(mm)}</option>)}
        </select>
      </div>

      <section className="hero" aria-label={range.title} aria-busy={loading}>
        <div className={`hero-main ${loading ? "is-loading" : ""}`}>
          <h2>{range.title}</h2>
          <div className="hero-figure">
            <strong>{inr(coll)}</strong>
            <span>of {inr(billed)} {range.billedLabel}{pct ? `, ${pct}%` : ""}</span>
          </div>
          <div className="collect-bar" role="img" aria-label={`${pct}% of fees billed in this period collected`}>
            <i className="cash" style={{ width: seg(m.cash) }} />
            <i className="upi" style={{ width: seg(m.upi) }} />
            <i className="other" style={{ width: seg(other) }} />
          </div>
          <div className="legend">
            <span><i className="cash" />Cash <b>{inr(m.cash)}</b></span>
            <span><i className="upi" />UPI <b>{inr(m.upi)}</b></span>
            {other > 0 && <span><i className="other" />Bank and cheque <b>{inr(other)}</b></span>}
            <span>{sum?.receipts ?? 0} receipts</span>
            {period === "this" && <span>Today <b>{inr(s.collected_today)}</b></span>}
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

      {months.length > 1 && (
        <section className="card month-card">
          <div className="card-head">
            <h2>Month by month</h2>
            <div className="legend" style={{ margin: 0 }}><span><i className="billed-key" />Billed</span><span><i className="cash" />Collected</span></div>
          </div>
          <div className="month-rows">
            {[...months].reverse().map((x) => (
              <div className="month-row" key={x.month}>
                <span className="ml">{monthLabel(x.month)}</span>
                <div className="mbars">
                  <div className="mb billed" style={{ width: (Number(x.billed) / maxMonth) * 100 + "%" }} />
                  <div className="mb got" style={{ width: (Number(x.collected) / maxMonth) * 100 + "%" }} />
                </div>
                <span className="amt">{inr(x.collected)}<small className="muted"> of {inr(x.billed)}</small></span>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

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
        <button className="btn primary" onClick={() => navigate("/collect")}><Plus size={17} strokeWidth={2.4} />Collect fee</button>
      </header>

      <CollectionPanel s={s} />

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
