import { useState } from "react";
import { supabase, q } from "../lib/supabase.js";
import { fmtDateTime, KINDS } from "../lib/util.js";
import { Spinner, Badge, Empty, useLoad, navigate } from "../components/ui.jsx";

export default function Messages() {
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [rows, loading, error] = useLoad(() => {
    let qy = supabase.from("wa_messages").select("*, students(name, parent_name)").order("created_at", { ascending: false }).limit(300);
    if (kind) qy = qy.eq("kind", kind);
    if (status) qy = qy.eq("status", status);
    return q(qy);
  }, [kind, status]);

  if (loading && !rows) return <Spinner />;
  if (error) return <div className="alert red">{error}</div>;

  return (
    <>
      <header className="page-head"><div><h1>WhatsApp log</h1><p className="muted">Every receipt and reminder sent to parents</p></div></header>
      <div className="filters">
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All types</option>
          {Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option>
          {["sent", "delivered", "read", "failed"].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <section className="card flush">
        {rows.length === 0 ? <Empty>No messages yet.</Empty> : (
          <ul className="list">
            {rows.map((m) => (
              <li key={m.id} className="click" onClick={() => m.student_id && navigate("/student/" + m.student_id)}>
                <div className="grow">
                  <b>{m.students?.parent_name ?? m.to_number}</b> <small className="inline muted">({m.students?.name})</small>
                  <small>{KINDS[m.kind]} · {fmtDateTime(m.created_at)} · +{m.to_number}{m.error ? " · " + m.error : ""}</small>
                </div>
                <Badge tone={m.status === "failed" ? "red" : m.status === "read" ? "green" : m.status === "delivered" ? "blue" : "grey"}>{m.status}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
