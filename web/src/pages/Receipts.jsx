import { useState } from "react";
import { supabase, q, callFn, openReceipt } from "../lib/supabase.js";
import { inr, fmtDate, METHODS, monthStart, today, downloadCSV } from "../lib/util.js";
import { Spinner, Badge, Empty, Stat, useLoad, useApp, navigate } from "../components/ui.jsx";
import { Search } from "lucide-react";

export default function Receipts() {
  const { toast, isAdmin } = useApp();
  const [from, setFrom] = useState(monthStart(0));
  const [to, setTo] = useState(today());
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(null);
  const [rows, loading, error, reload] = useLoad(() =>
    q(supabase.from("payments").select("*, students(name, parent_name, class_id, classes(name))")
      .gte("paid_on", from).lte("paid_on", to).order("created_at", { ascending: false }).limit(1000)), [from, to]);

  if (loading && !rows) return <Spinner />;
  if (error) return <div className="alert red">{error}</div>;

  const s = search.trim().toLowerCase();
  const list = rows.filter((p) => !s || p.receipt_no.toLowerCase().includes(s) || (p.students?.name || "").toLowerCase().includes(s) || (p.reference || "").toLowerCase().includes(s));
  const live = list.filter((p) => !p.cancelled);
  const byMethod = (m) => live.filter((p) => p.method === m).reduce((t, p) => t + Number(p.amount), 0);

  async function resend(p) {
    setBusy(p.id);
    try {
      const r = await callFn("fees-send-receipt", { payment_id: p.id, whatsapp: true });
      r.whatsapp === "sent" ? toast("Receipt sent on WhatsApp") : toast(r.whatsapp_error || "Not sent", "err");
      reload();
    } catch (e) { toast(e.message, "err"); }
    setBusy(null);
  }
  async function cancel(p) {
    const reason = prompt(`Cancel receipt ${p.receipt_no} for ${inr(p.amount)}?\nThe amount will be removed from the student's ledger.\n\nReason:`);
    if (!reason) return;
    try { await q(supabase.rpc("cancel_payment", { p_payment: p.id, p_reason: reason })); toast("Receipt cancelled"); reload(); }
    catch (e) { toast(e.message, "err"); }
  }

  return (
    <>
      <header className="page-head">
        <div><h1>Receipts</h1><p className="muted">{live.length} receipts in this period</p></div>
        <button className="btn" onClick={() => downloadCSV(`receipts-${from}-to-${to}.csv`, list.map((p) => ({
          "Receipt No": p.receipt_no, Date: p.paid_on, Student: p.students?.name, Class: p.students?.classes?.name,
          Amount: p.amount, Mode: METHODS[p.method], Reference: p.reference, Status: p.cancelled ? "Cancelled" : "OK", Note: p.note,
        })))}>Export</button>
      </header>

      <div className="filters">
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="muted">to</span>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <div className="search-wrap"><Search size={17} /><input placeholder="Receipt no., student or UPI reference" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      </div>

      <section className="stats">
        <Stat label="Total collected" value={inr(byMethod("cash") + byMethod("upi") + byMethod("bank") + byMethod("cheque"))} tone="green" />
        <Stat label="Cash" value={inr(byMethod("cash"))} hint="Should match the cash box" />
        <Stat label="UPI" value={inr(byMethod("upi"))} />
        <Stat label="Bank / cheque" value={inr(byMethod("bank") + byMethod("cheque"))} />
      </section>

      <section className="card flush">
        {list.length === 0 ? <Empty>No receipts in this period.</Empty> : (
          <ul className="list">
            {list.map((p) => (
              <li key={p.id} className={p.cancelled ? "dim" : ""}>
                <div className="grow click" onClick={() => navigate("/student/" + p.student_id)}>
                  <b>{p.students?.name}</b> {p.cancelled && <Badge tone="red">Cancelled</Badge>}
                  {!p.cancelled && p.whatsapp_status === "failed" && <Badge tone="red">WhatsApp failed</Badge>}
                  <small>{p.receipt_no}, {fmtDate(p.paid_on)}, {METHODS[p.method]}{p.reference ? ", " + p.reference : ""}</small>
                </div>
                <div className="amt green">{inr(p.amount)}</div>
                <div className="row">
                  <button className="btn sm" onClick={() => openReceipt(p)}>PDF</button>
                  {!p.cancelled && <button className="btn sm" disabled={busy === p.id} onClick={() => resend(p)}>{busy === p.id ? "…" : "Resend"}</button>}
                  {isAdmin && !p.cancelled && <button className="btn sm danger-ghost" onClick={() => cancel(p)}>Cancel</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
