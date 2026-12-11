import { useEffect, useState } from "react";
import { supabase, q } from "../lib/supabase.js";
import { monthStart, monthLabel } from "../lib/util.js";
import { Spinner, Field, Badge, useLoad, useApp, navigate } from "../components/ui.jsx";

function SchoolSettings({ settings, onSaved, readOnly }) {
  const { toast } = useApp();
  const [f, setF] = useState(settings);
  useEffect(() => setF(settings), [settings]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  async function save(e) {
    e.preventDefault();
    try {
      await q(supabase.from("settings").update({
        school_name: f.school_name, address: f.address, phone: f.phone, receipt_prefix: f.receipt_prefix,
        due_day: Number(f.due_day), reminders_enabled: f.reminders_enabled, reminder_every_days: Number(f.reminder_every_days),
        max_reminders_month: Number(f.max_reminders_month), upi_id: f.upi_id || null, updated_at: new Date().toISOString(),
      }).eq("id", 1));
      toast("Settings saved"); onSaved();
    } catch (err) { toast(err.message, "err"); }
  }
  return (
    <form className="card" onSubmit={save}>
      <h2>School & reminders</h2>
      <fieldset disabled={readOnly} className="form-grid">
        <Field label="School name (on receipts)"><input value={f.school_name} onChange={set("school_name")} /></Field>
        <Field label="Phone"><input value={f.phone} onChange={set("phone")} /></Field>
        <Field label="Address"><input value={f.address} onChange={set("address")} /></Field>
        <Field label="Receipt prefix" hint="EKK  EKK/2026-27/0001"><input value={f.receipt_prefix} onChange={set("receipt_prefix")} /></Field>
        <Field label="Fee due by (day of month)"><input type="number" min="1" max="28" value={f.due_day} onChange={set("due_day")} /></Field>
        <Field label="School UPI ID (optional)"><input value={f.upi_id ?? ""} onChange={set("upi_id")} placeholder="eurokids@upi" /></Field>
        <label className="check span2"><input type="checkbox" checked={f.reminders_enabled} onChange={set("reminders_enabled")} /> Send automatic WhatsApp reminders</label>
        <Field label="After due date, remind every (days)"><input type="number" min="1" max="30" value={f.reminder_every_days} onChange={set("reminder_every_days")} /></Field>
        <Field label="Max overdue reminders per month"><input type="number" min="0" max="10" value={f.max_reminders_month} onChange={set("max_reminders_month")} /></Field>
      </fieldset>
      <p className="muted small">Schedule: due notice on the 1st, reminder on day {f.due_day}, then every {f.reminder_every_days} days (max {f.max_reminders_month}) until paid. All at 10:30 AM.</p>
      {!readOnly && <div className="actions"><button className="btn primary">Save</button></div>}
    </form>
  );
}

function FeeStructure({ classes, heads, fees, onSaved, readOnly }) {
  const { toast } = useApp();
  const key = (c, h) => c + ":" + h;
  const [grid, setGrid] = useState({});
  const [newClass, setNewClass] = useState("");
  const [nh, setNh] = useState({ name: "", frequency: "monthly", applies_to: "all", discountable: true });
  useEffect(() => setGrid(Object.fromEntries(fees.map((f) => [key(f.class_id, f.fee_head_id), String(f.amount)]))), [fees]);

  async function saveGrid() {
    const rows = [];
    for (const c of classes) for (const h of heads) {
      const v = grid[key(c.id, h.id)];
      if (v !== undefined && v !== "") rows.push({ class_id: c.id, fee_head_id: h.id, amount: Number(v) });
    }
    try { await q(supabase.from("class_fees").upsert(rows)); toast("Fee structure saved — applied to every month of this academic year"); onSaved(); }
    catch (e) { toast(e.message, "err"); }
  }
  async function addClass() {
    if (!newClass.trim()) return;
    try { await q(supabase.from("classes").insert({ name: newClass.trim(), sort: classes.length + 1 })); setNewClass(""); onSaved(); }
    catch (e) { toast(e.message, "err"); }
  }
  async function addHead() {
    if (!nh.name.trim()) return;
    try { await q(supabase.from("fee_heads").insert({ ...nh, name: nh.name.trim(), sort: heads.length + 1 })); setNh({ ...nh, name: "" }); onSaved(); }
    catch (e) { toast(e.message, "err"); }
  }
  async function toggleHead(h) {
    try { await q(supabase.from("fee_heads").update({ active: !h.active }).eq("id", h.id)); onSaved(); }
    catch (e) { toast(e.message, "err"); }
  }

  return (
    <section className="card">
      <h2>Fee structure (₹)</h2>
      <p className="muted small">Monthly heads are billed automatically on the 1st. One-time heads are billed once, at admission. <b>Changing an amount applies it to every month of this academic year, past months included</b> (fees you edited by hand or waived are left as they are).</p>
      <div className="scroll-x">
        <table className="table grid">
          <thead><tr><th>Fee head</th>{classes.map((c) => <th key={c.id} className="r">{c.name}</th>)}</tr></thead>
          <tbody>
            {heads.map((h) => (
              <tr key={h.id} className={h.active ? "" : "dim"}>
                <td>
                  <b>{h.name}</b>
                  <small className="block muted">
                    {h.frequency === "monthly" ? "Monthly" : "One-time"}{h.applies_to === "transport" ? ", van users only" : ""}{h.discountable ? ", concession applies" : ""}
                    {!readOnly && <>, <button className="link" onClick={() => toggleHead(h)}>{h.active ? "turn off" : "turn on"}</button></>}
                  </small>
                </td>
                {classes.map((c) => (
                  <td key={c.id} className="r">
                    <input className="cell" type="number" min="0" disabled={readOnly} value={grid[key(c.id, h.id)] ?? ""}
                      onChange={(e) => setGrid({ ...grid, [key(c.id, h.id)]: e.target.value })} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!readOnly && (
        <>
          <div className="actions"><button className="btn primary" onClick={saveGrid}>Save fee amounts</button></div>
          <div className="add-row">
            <input placeholder="New class name" value={newClass} onChange={(e) => setNewClass(e.target.value)} />
            <button className="btn" onClick={addClass}>Add class</button>
          </div>
          <div className="add-row">
            <input placeholder="New fee head (e.g. Exam Fee)" value={nh.name} onChange={(e) => setNh({ ...nh, name: e.target.value })} />
            <select value={nh.frequency} onChange={(e) => setNh({ ...nh, frequency: e.target.value })}>
              <option value="monthly">Monthly</option><option value="one_time">One-time</option>
            </select>
            <select value={nh.applies_to} onChange={(e) => setNh({ ...nh, applies_to: e.target.value })}>
              <option value="all">All students</option><option value="transport">Van users only</option>
            </select>
            <label className="check"><input type="checkbox" checked={nh.discountable} onChange={(e) => setNh({ ...nh, discountable: e.target.checked })} /> Concession applies</label>
            <button className="btn" onClick={addHead}>Add fee head</button>
          </div>
        </>
      )}
    </section>
  );
}

function Staff({ staff, onSaved }) {
  const { toast } = useApp();
  const [f, setF] = useState({ email: "", name: "", role: "staff" });
  async function add(e) {
    e.preventDefault();
    try { await q(supabase.rpc("add_staff_by_email", { p_email: f.email, p_name: f.name, p_role: f.role })); toast("Staff added"); setF({ email: "", name: "", role: "staff" }); onSaved(); }
    catch (err) { toast(err.message, "err"); }
  }
  async function remove(s) {
    if (!confirm(`Remove ${s.name}'s access?`)) return;
    try { await q(supabase.from("staff").delete().eq("user_id", s.user_id)); onSaved(); } catch (err) { toast(err.message, "err"); }
  }
  return (
    <section className="card">
      <h2>Staff</h2>
      <ul className="list compact">
        {staff.map((s) => (
          <li key={s.user_id}><div className="grow"><b>{s.name}</b></div><Badge tone={s.role === "admin" ? "blue" : "grey"}>{s.role}</Badge>
            <button className="btn sm danger-ghost" onClick={() => remove(s)}>Remove</button></li>
        ))}
      </ul>
      <form className="add-row" onSubmit={add}>
        <input type="email" placeholder="Login email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required />
        <input placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="staff">Front desk</option><option value="admin">Admin</option></select>
        <button className="btn">Add</button>
      </form>
      <p className="muted small">Create the login first in Supabase  Authentication  Add user, then add the email here. Front desk can add students and collect fees; only admins can cancel receipts or change fees.</p>
    </section>
  );
}

function Billing({ onDone }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  async function run() {
    if (!confirm(`Bill all active students for ${monthLabel(monthStart(0))} now? (Safe to repeat — nobody is billed twice.)`)) return;
    setBusy(true);
    try { const n = await q(supabase.rpc("generate_monthly_dues", { p_month: monthStart(0) })); toast(`${n} new fee entries created`); onDone(); }
    catch (e) { toast(e.message, "err"); }
    setBusy(false);
  }
  async function openAll() {
    if (!confirm("Bill ALL active students from their admission month at today's fee structure?\n\nEvery student will show those months as pending until you record what was paid. Do this only if you will enter the old payments.")) return;
    setBusy(true);
    try { const n = await q(supabase.rpc("open_past_months", {})); toast(`${n} earlier fee entries added`); onDone(); }
    catch (e) { toast(e.message, "err"); }
    setBusy(false);
  }
  return (
    <section className="card">
      <h2>Monthly billing</h2>
      <p className="muted small">Runs automatically at 6 AM on the 1st of every month. Use this only after changing the fee structure or if you set the portal up mid-month.</p>
      <button className="btn" disabled={busy} onClick={run}>{busy ? "Billing…" : `Bill ${monthLabel(monthStart(0))} now`}</button>
      <hr className="sep" />
      <h2>Earlier months</h2>
      <p className="muted small">Bill every active student from their admission month (from April at the earliest) at today's fee structure, so payments made before the portal can be recorded month by month. Those months show as pending until you record them — record old payments before reminders go out. Safe to repeat. One student at a time: open their page.</p>
      <button className="btn" disabled={busy} onClick={openAll}>{busy ? "Working…" : "Open earlier months for all students"}</button>
    </section>
  );
}

export default function Settings() {
  const { isAdmin } = useApp();
  const [data, loading, error, reload] = useLoad(async () => {
    const [settings, classes, heads, fees, staff] = await Promise.all([
      q(supabase.from("settings").select("*").eq("id", 1).single()),
      q(supabase.from("classes").select("*").order("sort")),
      q(supabase.from("fee_heads").select("*").order("sort")),
      q(supabase.from("class_fees").select("*")),
      q(supabase.from("staff").select("*").order("name")),
    ]);
    return { settings, classes, heads, fees, staff };
  });
  if (loading && !data) return <Spinner />;
  if (error) return <div className="alert red">{error}</div>;

  return (
    <>
      <header className="page-head"><div><h1>Settings</h1>{!isAdmin && <p className="muted">View only — ask an admin to change these.</p>}</div>
        <div className="row show-sm-inline"><button className="btn" onClick={() => navigate("/receipts")}>Receipts</button><button className="btn" onClick={() => navigate("/messages")}>WhatsApp log</button></div></header>
      <div className="stack">
        <FeeStructure classes={data.classes.filter((c) => c.active)} heads={data.heads} fees={data.fees} onSaved={reload} readOnly={!isAdmin} />
        <div className="grid2">
          <SchoolSettings settings={data.settings} onSaved={reload} readOnly={!isAdmin} />
          <div className="stack">
            {isAdmin && <Billing onDone={reload} />}
            {isAdmin && <Staff staff={data.staff} onSaved={reload} />}
          </div>
        </div>
      </div>
    </>
  );
}
