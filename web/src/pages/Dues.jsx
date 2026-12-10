import { useMemo, useState } from "react";
import { supabase, q, callFn } from "../lib/supabase.js";
import { inr, fmtDate, statusOf, downloadCSV, today } from "../lib/util.js";
import { Spinner, Badge, Empty, useLoad, useApp, navigate } from "../components/ui.jsx";

export default function Dues() {
  const { toast } = useApp();
  const [cls, setCls] = useState("");
  const [only, setOnly] = useState("all");
  const [sel, setSel] = useState(new Set());
  const [sending, setSending] = useState(false);
  const [data, loading, error, reload] = useLoad(async () => {
    const [rows, classes] = await Promise.all([
      q(supabase.from("student_balances").select("*").eq("status", "active").gt("outstanding", 0)
        .order("overdue", { ascending: false }).order("outstanding", { ascending: false })),
      q(supabase.from("classes").select("*").order("sort")),
    ]);
    return { rows, classes };
  });

  const rows = useMemo(() => (data?.rows ?? []).filter((r) =>
    (!cls || r.class_id === cls) && (only === "all" || Number(r.overdue) > 0)), [data, cls, only]);
  const total = rows.reduce((t, r) => t + Number(r.outstanding), 0);

  if (loading && !data) return <Spinner />;
  if (error) return <div className="alert red">{error}</div>;

  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = rows.length > 0 && rows.every((r) => sel.has(r.student_id));

  async function sendSelected() {
    if (!confirm(`Send a WhatsApp fee reminder to ${sel.size} parent(s)?`)) return;
    setSending(true);
    try {
      const r = await callFn("fees-send-reminders", { student_ids: [...sel] });
      toast(`Sent ${r.sent}${r.failed ? `, ${r.failed} failed` : ""}`, r.failed ? "err" : "ok");
      setSel(new Set()); reload();
    } catch (e) { toast(e.message, "err"); }
    setSending(false);
  }

  return (
    <>
      <header className="page-head">
        <div><h1>Pending fees</h1><p className="muted">{rows.length} students, {inr(total)} pending till today</p></div>
        <div className="row">
          <button className="btn" onClick={() => downloadCSV(`pending-fees-${today()}.csv`, rows.map((r) => ({
            Student: r.name, "Adm No": r.admission_no, Class: r.class_name, Parent: r.parent_name, WhatsApp: r.whatsapp,
            Pending: r.outstanding, Overdue: r.overdue, "Months pending": r.months_pending, "Oldest due": r.oldest_due, "Last paid": r.last_paid_on,
          })))}>Export</button>
          <button className="btn primary" disabled={!sel.size || sending} onClick={sendSelected}>
            {sending ? "Sending…" : `Remind ${sel.size || ""} on WhatsApp`}
          </button>
        </div>
      </header>

      <div className="filters">
        <select value={cls} onChange={(e) => setCls(e.target.value)}>
          <option value="">All classes</option>
          {data.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <div className="chips">
          <button className={`chip ${only === "all" ? "on" : ""}`} onClick={() => setOnly("all")}>All pending</button>
          <button className={`chip ${only === "overdue" ? "on" : ""}`} onClick={() => setOnly("overdue")}>Overdue only</button>
        </div>
      </div>

      <section className="card flush">
        {rows.length === 0 ? <Empty>Nobody has pending fees.</Empty> : (
          <table className="table">
            <thead><tr>
              <th style={{ width: 36 }}><input type="checkbox" checked={allOn} onChange={() => setSel(allOn ? new Set() : new Set(rows.map((r) => r.student_id)))} /></th>
              <th>Student</th><th className="hide-sm">Months</th><th className="hide-sm">Oldest due</th><th className="r">Pending</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => {
                const t = statusOf(r);
                return (
                  <tr key={r.student_id} className="click" onClick={() => navigate("/student/" + r.student_id)}>
                    <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(r.student_id)} onChange={() => toggle(r.student_id)} /></td>
                    <td><b>{r.name}</b><small className="block muted">{r.class_name}, {r.parent_name}</small></td>
                    <td className="hide-sm">{r.months_pending}</td>
                    <td className="hide-sm">{fmtDate(r.oldest_due)}</td>
                    <td className="r"><b>{inr(r.outstanding)}</b><div><Badge tone={t.tone}>{t.label}</Badge></div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
