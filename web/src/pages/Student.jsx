import { useState } from "react";
import { supabase, q, callFn, openReceipt } from "../lib/supabase.js";
import { inr, fmtDate, fmtDateTime, METHODS, KINDS, statusOf, waLink, monthStart } from "../lib/util.js";
import { Spinner, Badge, Empty, Modal, Field, Stat, useLoad, useApp, navigate } from "../components/ui.jsx";
import { StudentForm } from "./Students.jsx";
import { ChevronLeft } from "lucide-react";
import FeeCard from "../components/FeeCard.jsx";

function DueEdit({ due, onClose, onSaved }) {
  const { toast } = useApp();
  const [discount, setDiscount] = useState(due.discount);
  const [amount, setAmount] = useState(due.amount);
  const [busy, setBusy] = useState(false);
  async function save(patch) {
    setBusy(true);
    try { await q(supabase.from("dues").update(patch).eq("id", due.id)); toast("Updated"); onSaved(); onClose(); }
    catch (e) { toast(e.message, "err"); }
    setBusy(false);
  }
  return (
    <Modal title={due.description} onClose={onClose}>
      <div className="form-grid">
        <Field label="Fee amount"><input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Discount"><input type="number" min="0" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
      </div>
      <p className="muted small">Any extra money already paid against this fee moves automatically to the next pending month.</p>
      <div className="actions">
        <button className="btn danger-ghost" disabled={busy} onClick={() => save({ waived: !due.waived })}>
          {due.waived ? "Un-waive" : "Waive this fee"}
        </button>
        <button className="btn primary" disabled={busy} onClick={() => save({ amount: Number(amount), discount: Number(discount) })}>Save</button>
      </div>
    </Modal>
  );
}

function AddCharge({ studentId, onClose, onSaved }) {
  const { toast } = useApp();
  const [f, setF] = useState({ description: "", amount: "", due: new Date().toISOString().slice(0, 10), opening: false });
  const [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault(); setBusy(true);
    try {
      await q(supabase.rpc("add_charge", { p_student: studentId, p_description: f.description, p_amount: Number(f.amount), p_due_date: f.due, p_opening: f.opening }));
      toast("Charge added"); onSaved(); onClose();
    } catch (err) { toast(err.message, "err"); }
    setBusy(false);
  }
  return (
    <Modal title="Add a charge" onClose={onClose}>
      <form onSubmit={save}>
        <div className="chips" style={{ marginBottom: 12 }}>
          <button type="button" className={`chip ${!f.opening ? "on" : ""}`} onClick={() => setF({ ...f, opening: false })}>Extra charge</button>
          <button type="button" className={`chip ${f.opening ? "on" : ""}`} onClick={() => setF({ ...f, opening: true })}>Old balance (before portal)</button>
        </div>
        <div className="form-grid">
          <Field label="Description"><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })}
            placeholder={f.opening ? "Old dues from register" : "Books / Uniform / Exam fee"} required /></Field>
          <Field label="Amount (₹)"><input type="number" min="1" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
          {!f.opening && <Field label="Due date"><input type="date" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} /></Field>}
        </div>
        <div className="actions"><button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Add"}</button></div>
      </form>
    </Modal>
  );
}

export default function Student({ id }) {
  const { toast, isAdmin } = useApp();
  const [tab, setTab] = useState("dues");
  const [modal, setModal] = useState(null);
  const [sending, setSending] = useState(false);
  const [data, loading, error, reload] = useLoad(async () => {
    const [student, bal, dues, payments, msgs, classes, headRows] = await Promise.all([
      q(supabase.from("students").select("*").eq("id", id).single()),
      q(supabase.from("student_balances").select("*").eq("student_id", id).single()),
      q(supabase.from("dues_status").select("*").eq("student_id", id).order("period", { ascending: false }).order("due_date")),
      q(supabase.from("payments").select("*").eq("student_id", id).order("created_at", { ascending: false })),
      q(supabase.from("wa_messages").select("*").eq("student_id", id).order("created_at", { ascending: false }).limit(50)),
      q(supabase.from("classes").select("*").eq("active", true).order("sort")),
      q(supabase.from("fee_heads").select("id, frequency, sort")),
    ]);
    const heads = Object.fromEntries(headRows.map((h) => [h.id, h]));
    return { student, bal, dues, payments, msgs, classes, heads };
  }, [id]);

  if (loading && !data) return <Spinner />;
  if (error) return <div className="alert red">{error}</div>;
  const { student: s, bal, dues, payments, msgs, classes, heads } = data;
  const t = s.status === "left" ? { label: "Left school", tone: "grey" } : statusOf(bal);
  const thisMonth = monthStart(0);

  async function remind() {
    setSending(true);
    try {
      const r = await callFn("fees-send-reminders", { student_ids: [id] });
      r.sent ? toast("Reminder sent on WhatsApp") : toast(r.results?.[0]?.error || "Not sent", "err");
      reload();
    } catch (e) { toast(e.message, "err"); }
    setSending(false);
  }

  async function openPast() {
    if (!confirm(`Bill ${s.name} from the admission month (${fmtDate(s.admission_date)}) at today's fee structure?\n\nThose months will show as pending until you record what was paid. Safe to repeat.`)) return;
    try {
      const n = await q(supabase.rpc("open_past_months", { p_student: id }));
      toast(n ? `${n} earlier fee entries added` : "Nothing new to add"); reload();
    } catch (e) { toast(e.message, "err"); }
  }

  // group dues by month
  const groups = [];
  for (const d of dues) {
    const key = d.period;
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push((g = { key, items: [] }));
    g.items.push(d);
  }

  return (
    <>
      <button className="back" onClick={() => history.back()}><ChevronLeft size={17} />Back</button>
      <header className="page-head">
        <div>
          <h1>{s.name} <Badge tone={t.tone}>{t.label}</Badge></h1>
          <p className="muted">{bal.class_name}{s.admission_no ? ", " + s.admission_no : ""}, {s.parent_name}, {s.whatsapp}
            {s.transport ? ", uses school transport" : ""}{Number(s.concession_pct) ? `, ${s.concession_pct}% concession` : ""}</p>
        </div>
        <div className="row wrap">
          <a className="btn" href={waLink(s.whatsapp)} target="_blank" rel="noreferrer">Chat</a>
          <button className="btn" onClick={() => setModal("edit")}>Edit</button>
          <button className="btn" onClick={() => setModal("charge")}>+ Charge</button>
          {Number(bal.outstanding) > 0 && <button className="btn" disabled={sending} onClick={remind}>{sending ? "Sending…" : "Send reminder"}</button>}
          <button className="btn primary" onClick={() => navigate("/collect?student=" + id)}>Collect fee</button>
        </div>
      </header>

      <section className="stats three">
        <Stat label="Pending till today" value={inr(bal.outstanding)} tone={Number(bal.outstanding) > 0 ? "amber" : "green"}
          hint={bal.oldest_due ? `Oldest due ${fmtDate(bal.oldest_due)}` : "Nothing pending"} />
        <Stat label="Advance / credit" value={inr(bal.credit)} hint="Adjusted against next bills automatically" />
        <Stat label="Last payment" value={bal.last_paid_on ? fmtDate(bal.last_paid_on) : "—"} hint={`${payments.filter((p) => !p.cancelled).length} receipts`} />
      </section>

      <section className="card"><FeeCard dues={dues} heads={heads} student={s} credit={bal.credit} onOpenPast={isAdmin ? openPast : undefined} /></section>

      <div className="tabs">
        {[["dues", "Fee ledger"], ["payments", "Receipts"], ["msgs", "WhatsApp"]].map(([k, l]) => (
          <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === "dues" && (
        <section className="card flush">
          {groups.length === 0 ? <Empty>No fees billed yet.</Empty> : groups.map((g) => (
            <div key={g.key} className="month-group">
              <div className="month-head">{new Date(g.key + "T00:00:00").toLocaleDateString("en-IN", { month: "long", year: "numeric" })}
                {g.key > thisMonth && <Badge tone="blue">Advance</Badge>}</div>
              {g.items.map((d) => {
                const st = d.waived ? ["Waived", "grey"] : Number(d.balance) <= 0 ? ["Paid", "green"]
                  : Number(d.paid) > 0 ? ["Part paid", "amber"] : d.due_date < new Date().toISOString().slice(0, 10) ? ["Overdue", "red"] : ["Due", "amber"];
                return (
                  <div key={d.id} className="ledger-row click" onClick={() => setModal(d)}>
                    <div className="grow">
                      <b className={d.waived ? "strike" : ""}>{d.fee_head}</b>
                      <small className="block muted">Due {fmtDate(d.due_date)}{Number(d.discount) ? `, discount ${inr(d.discount)}` : ""}{Number(d.paid) ? `, paid ${inr(d.paid)}` : ""}</small>
                    </div>
                    <div className="r"><b>{inr(d.net)}</b><div><Badge tone={st[1]}>{st[0]}</Badge></div></div>
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      )}

      {tab === "payments" && (
        <section className="card flush">
          {payments.length === 0 ? <Empty>No payments yet.</Empty> : (
            <ul className="list">
              {payments.map((p) => (
                <li key={p.id} className={p.cancelled ? "dim" : ""}>
                  <div className="grow">
                    <b>{p.receipt_no}</b> {p.cancelled && <Badge tone="red">Cancelled</Badge>}
                    <small>{fmtDate(p.paid_on)}, {METHODS[p.method]}{p.reference ? ", " + p.reference : ""}
                      {p.whatsapp_status ? `, WhatsApp ${p.whatsapp_status}` : ""}</small>
                  </div>
                  <div className="amt green">{inr(p.amount)}</div>
                  <button className="btn sm" onClick={() => openReceipt(p)}>PDF</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === "msgs" && (
        <section className="card flush">
          {msgs.length === 0 ? <Empty>No WhatsApp messages yet.</Empty> : (
            <ul className="list">
              {msgs.map((m) => (
                <li key={m.id}>
                  <div className="grow"><b>{KINDS[m.kind]}</b><small>{fmtDateTime(m.created_at)}{m.error ? ", " + m.error : ""}</small></div>
                  <Badge tone={m.status === "failed" ? "red" : m.status === "read" ? "green" : "blue"}>{m.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {modal === "edit" && <StudentForm student={s} classes={classes} onClose={() => setModal(null)} onSaved={reload} />}
      {modal === "charge" && <AddCharge studentId={id} onClose={() => setModal(null)} onSaved={reload} />}
      {modal && modal.id && <DueEdit due={modal} onClose={() => setModal(null)} onSaved={reload} />}
    </>
  );
}
