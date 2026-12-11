import { useEffect, useState } from "react";
import { supabase, q, callFn, openReceipt } from "../lib/supabase.js";
import { inr, fmtDate, today, monthStart, monthLabel, METHODS } from "../lib/util.js";
import { Spinner, Badge, Field, useApp, navigate } from "../components/ui.jsx";
import { Check, Search } from "lucide-react";
import FeeCard from "../components/FeeCard.jsx";

function StudentPicker({ onPick }) {
  const [term, setTerm] = useState("");
  const [res, setRes] = useState([]);
  useEffect(() => {
    const t = setTimeout(async () => {
      let qy = supabase.from("student_balances").select("*").eq("status", "active").order("name").limit(12);
      const s = term.trim().replace(/[%,()]/g, "");
      if (s) qy = qy.or(`name.ilike.%${s}%,parent_name.ilike.%${s}%,admission_no.ilike.%${s}%,whatsapp.ilike.%${s}%`);
      else qy = qy.gt("outstanding", 0).order("overdue", { ascending: false });
      const { data } = await qy;
      setRes(data ?? []);
    }, 200);
    return () => clearTimeout(t);
  }, [term]);

  return (
    <section className="card">
      <h2>Who is paying?</h2>
      <div className="search-wrap"><Search size={19} /><input className="search big" autoFocus placeholder="Student or parent name, phone number" value={term} onChange={(e) => setTerm(e.target.value)} /></div>
      {!term && <p className="muted small" style={{ margin: "10px 2px" }}>Students with pending fees:</p>}
      <ul className="list">
        {res.map((s) => (
          <li key={s.student_id} className="click" onClick={() => onPick(s.student_id)}>
            <div className="grow"><b>{s.name}</b><small>{s.class_name}, {s.parent_name}</small></div>
            <div className="amt">{inr(s.outstanding)}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Done({ result, onAgain }) {
  const { payment, wa } = result;
  return (
    <section className="card done">
      <div className="tick"><Check size={32} strokeWidth={2.6} /></div>
      <h2>{inr(payment.amount)} received</h2>
      <p className="muted">Receipt <b>{payment.receipt_no}</b> for {result.studentName}</p>
      {wa === "sent" && <div className="alert green">Receipt PDF sent to parent on WhatsApp.</div>}
      {wa === "failed" && <div className="alert red">WhatsApp failed: {result.waError}. You can resend it from Receipts.</div>}
      {wa === "skipped" && <div className="alert">Receipt saved (WhatsApp not sent).</div>}
      {wa === "error" && <div className="alert red">Payment saved, but the receipt PDF could not be generated: {result.waError}</div>}
      <div className="actions center">
        <button className="btn" onClick={() => openReceipt({ ...payment, receipt_path: result.path })}>Open / print receipt</button>
        <button className="btn" onClick={() => navigate("/student/" + payment.student_id)}>View ledger</button>
        <button className="btn primary" onClick={onAgain}>Collect another</button>
      </div>
    </section>
  );
}

export default function Collect({ studentId }) {
  const { toast, isAdmin } = useApp();
  const [rev, setRev] = useState(0);
  const [sid, setSid] = useState(studentId || null);
  const [info, setInfo] = useState(null);
  const [amount, setAmount] = useState("");
  const [advance, setAdvance] = useState(0);
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(today());
  const [note, setNote] = useState("");
  const [sendWa, setSendWa] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => { setSid(studentId || null); setResult(null); }, [studentId]);

  useEffect(() => {
    if (!sid) { setInfo(null); return; }
    (async () => {
      const [bal, allDues, student, headRows] = await Promise.all([
        q(supabase.from("student_balances").select("*").eq("student_id", sid).single()),
        q(supabase.from("dues_status").select("*").eq("student_id", sid).order("period").order("due_date")),
        q(supabase.from("students").select("class_id, transport, concession_pct, fee_start_month, admission_date").eq("id", sid).single()),
        q(supabase.from("fee_heads").select("id, frequency, sort")),
      ]);
      const dues = allDues.filter((d) => Number(d.balance) > 0);
      const heads = Object.fromEntries(headRows.map((h) => [h.id, h]));
      const fees = await q(supabase.from("class_fees").select("amount, fee_heads(frequency, applies_to, discountable, active)").eq("class_id", student.class_id));
      const monthly = fees.filter((f) => f.fee_heads.active && f.fee_heads.frequency === "monthly" && (f.fee_heads.applies_to === "all" || student.transport))
        .reduce((t, f) => t + Number(f.amount) - (f.fee_heads.discountable ? Math.round(Number(f.amount) * Number(student.concession_pct) / 100) : 0), 0);
      setInfo({ bal, dues, allDues, heads, student, monthly });
      setAmount(String(Math.max(0, Number(bal.outstanding) - Number(bal.credit)) || ""));
      setAdvance(0);
    })().catch((e) => toast(e.message, "err"));
  }, [sid, toast, rev]);

  const curMonth = monthStart(0);

  async function openPast() {
    if (!confirm(`Bill ${info.bal.name} from the admission month at today's fee structure, so old payments can be recorded? Safe to repeat.`)) return;
    try {
      const n = await q(supabase.rpc("open_past_months", { p_student: sid }));
      toast(n ? `${n} earlier fee entries added` : "Nothing new to add"); setRev((r) => r + 1);
    } catch (e) { toast(e.message, "err"); }
  }

  function pickAdvance(n) {
    setAdvance(n);
    let total = Math.max(0, Number(info.bal.outstanding) - Number(info.bal.credit));
    for (let i = 1; i <= n; i++) {
      const m = monthStart(i);
      const billed = info.dues.filter((d) => d.period === m);
      // months already billed ahead: use what's left on them; otherwise the normal monthly fee
      total += billed.length ? billed.reduce((t, d) => t + Number(d.balance), 0) : info.monthly;
    }
    setAmount(String(total));
  }

  async function submit(e) {
    e.preventDefault();
    const amt = Number(amount);
    if (!(amt > 0)) return toast("Enter the amount received", "err");
    if (method !== "cash" && !reference.trim() && !confirm("No UPI / transaction reference entered. Continue?")) return;
    setBusy(true);
    try {
      const upto = advance > 0 ? monthStart(advance) : null;
      const payment = await q(supabase.rpc("record_payment", {
        p_student: sid, p_amount: amt, p_method: method, p_reference: reference, p_paid_on: paidOn, p_note: note, p_upto_month: upto,
      }));
      let wa = "skipped", waError, path;
      try {
        const r = await callFn("fees-send-receipt", { payment_id: payment.id, whatsapp: sendWa });
        wa = r.whatsapp; waError = r.whatsapp_error; path = r.receipt_path;
      } catch (err) { wa = "error"; waError = err.message; }
      setResult({ payment, wa, waError, path, studentName: info.bal.name });
      setReference(""); setNote("");
    } catch (err) { toast(err.message, "err"); }
    setBusy(false);
  }

  if (result) return <Done result={result} onAgain={() => { setResult(null); setSid(null); navigate("/collect"); }} />;

  return (
    <>
      <header className="page-head"><div><h1>Collect fee</h1><p className="muted">Cash or UPI received at the desk</p></div></header>
      {!sid ? <StudentPicker onPick={setSid} /> : !info ? <Spinner /> : (
        <div className="grid2 collect">
          <section className="card">
            <div className="card-head">
              <div><h2>{info.bal.name}</h2><p className="muted small">{info.bal.class_name}, {info.bal.parent_name}, {info.bal.whatsapp}</p></div>
              <button className="link" onClick={() => { setSid(null); navigate("/collect"); }}>Change</button>
            </div>
            <FeeCard dues={info.allDues} heads={info.heads} student={info.student} credit={info.bal.credit} preview={Number(amount) || 0} onOpenPast={isAdmin ? openPast : undefined} />
            <h3 className="sub-h">Pending fees</h3>
            {info.dues.length === 0 ? <div className="alert green">No pending fees. Any amount collected now is kept as advance.</div> : (
              <ul className="list compact">
                {info.dues.map((d) => (
                  <li key={d.id}>
                    <div className="grow"><b>{d.description}</b><small>Due {fmtDate(d.due_date)}{Number(d.paid) ? `, ${inr(d.paid)} paid` : ""}</small></div>
                    <div className="amt">{inr(d.balance)}</div>
                    {d.period > curMonth ? <Badge tone="blue">Advance</Badge> : d.due_date < today() ? <Badge tone="red">Late</Badge> : null}
                  </li>
                ))}
              </ul>
            )}
            <div className="sum-row"><span>Pending till today</span><b>{inr(info.bal.outstanding)}</b></div>
            {Number(info.bal.credit) > 0 && <div className="sum-row"><span>Advance already with school</span><b className="green">− {inr(info.bal.credit)}</b></div>}
            <p className="muted small">Money is applied to the oldest pending fee first.</p>
          </section>

          <form className="card" onSubmit={submit}>
            <Field label="Amount received (₹)">
              <input className="amount-input" type="number" inputMode="decimal" min="1" step="1" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            </Field>
            {info.monthly > 0 && (
              <div className="field"><span>Paying in advance?</span>
                <div className="chips">
                  {[0, 1, 2, 3, 6].map((n) => (
                    <button type="button" key={n} className={`chip ${advance === n ? "on" : ""}`} onClick={() => pickAdvance(n)}>
                      {n === 0 ? "No" : `+${n} mo (till ${monthLabel(monthStart(n))})`}
                    </button>
                  ))}
                </div>
                <small>Monthly fee for this student: {inr(info.monthly)}</small>
              </div>
            )}
            <div className="field"><span>Paid by</span>
              <div className="chips">
                {Object.entries(METHODS).map(([k, l]) => (
                  <button type="button" key={k} className={`chip ${method === k ? "on" : ""}`} onClick={() => setMethod(k)}>{l}</button>
                ))}
              </div>
            </div>
            {method !== "cash" && (
              <Field label={method === "upi" ? "UPI transaction ID (UTR)" : method === "cheque" ? "Cheque no." : "Bank reference"}>
                <input value={reference} onChange={(e) => setReference(e.target.value)} />
              </Field>
            )}
            <div className="form-grid">
              <Field label="Date"><input type="date" value={paidOn} max={today()} onChange={(e) => setPaidOn(e.target.value)} /></Field>
              <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            </div>
            <label className="check"><input type="checkbox" checked={sendWa} onChange={(e) => setSendWa(e.target.checked)} /> Send receipt to parent on WhatsApp</label>
            <button className="btn primary block big" disabled={busy}>{busy ? "Saving…" : `Save receipt for ${inr(amount)}`}</button>
          </form>
        </div>
      )}
    </>
  );
}
