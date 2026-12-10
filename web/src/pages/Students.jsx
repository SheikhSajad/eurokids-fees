import { useMemo, useState } from "react";
import { supabase, q } from "../lib/supabase.js";
import { inr, statusOf, parseCSV, monthStart, today } from "../lib/util.js";
import { Spinner, Badge, Empty, Modal, Field, useLoad, useApp, navigate } from "../components/ui.jsx";
import { Search, Upload, UserPlus, Bus } from "lucide-react";

export function StudentForm({ student, classes, onClose, onSaved }) {
  const { toast } = useApp();
  const isNew = !student;
  const [f, setF] = useState(() => student ?? {
    name: "", admission_no: "", class_id: classes[0]?.id ?? "", parent_name: "", whatsapp: "", alt_phone: "",
    address: "", admission_date: today(), transport: false, concession_pct: 0, notes: "", status: "active",
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  async function save(e) {
    e.preventDefault();
    const digits = String(f.whatsapp).replace(/\D/g, "");
    if (digits.length < 10) return toast("Enter a valid 10-digit WhatsApp number", "err");
    setBusy(true);
    const row = {
      name: f.name.trim(), admission_no: f.admission_no?.trim() || null, class_id: f.class_id,
      parent_name: f.parent_name.trim(), whatsapp: f.whatsapp, alt_phone: f.alt_phone || null,
      address: f.address || null, admission_date: f.admission_date, transport: !!f.transport,
      concession_pct: Number(f.concession_pct) || 0, notes: f.notes || null, status: f.status,
    };
    try {
      if (isNew) {
        const s = await q(supabase.from("students").insert(row).select().single());
        toast(`${s.name} added — fees billed from ${new Date(s.fee_start_month).toLocaleDateString("en-IN", { month: "long" })}`);
        onSaved?.(s);
      } else {
        await q(supabase.from("students").update(row).eq("id", student.id));
        toast("Saved"); onSaved?.();
      }
      onClose();
    } catch (err) {
      toast(err.message.includes("duplicate") ? "That admission number is already used" : err.message, "err");
    }
    setBusy(false);
  }

  return (
    <Modal title={isNew ? "New admission" : "Edit student"} onClose={onClose}>
      <form onSubmit={save} className="form-grid">
        <Field label="Student name"><input value={f.name} onChange={set("name")} required autoFocus /></Field>
        <Field label="Admission no."><input value={f.admission_no ?? ""} onChange={set("admission_no")} placeholder="optional" /></Field>
        <Field label="Class">
          <select value={f.class_id} onChange={set("class_id")} required>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Admission date"><input type="date" value={f.admission_date} onChange={set("admission_date")} required /></Field>
        <Field label="Parent / guardian"><input value={f.parent_name} onChange={set("parent_name")} required /></Field>
        <Field label="WhatsApp number" hint="Receipts and reminders go here">
          <input inputMode="tel" value={f.whatsapp} onChange={set("whatsapp")} placeholder="99060 12345" required />
        </Field>
        <Field label="Other phone"><input inputMode="tel" value={f.alt_phone ?? ""} onChange={set("alt_phone")} /></Field>
        <Field label="Concession %" hint="Applies to tuition only">
          <input type="number" min="0" max="100" step="1" value={f.concession_pct} onChange={set("concession_pct")} />
        </Field>
        <Field label="Address"><input value={f.address ?? ""} onChange={set("address")} /></Field>
        {!isNew && (
          <Field label="Status">
            <select value={f.status} onChange={set("status")}>
              <option value="active">Active</option><option value="left">Left school</option>
            </select>
          </Field>
        )}
        <label className="check span2"><input type="checkbox" checked={!!f.transport} onChange={set("transport")} /> Uses school transport</label>
        <Field label="Notes"><input value={f.notes ?? ""} onChange={set("notes")} /></Field>
        <div className="span2 actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? "Saving…" : isNew ? "Add student" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

function ImportModal({ classes, onClose, onDone }) {
  const { toast } = useApp();
  const [rows, setRows] = useState(null);
  const [startMonth, setStartMonth] = useState(monthStart(0).slice(0, 7));
  const [busy, setBusy] = useState(false);
  const byName = Object.fromEntries(classes.map((c) => [c.name.toLowerCase(), c.id]));

  async function read(e) {
    const file = e.target.files[0]; if (!file) return;
    const parsed = parseCSV(await file.text());
    setRows(parsed.map((r) => ({ ...r, _class: byName[(r.class || "").toLowerCase()] })));
  }
  const bad = rows?.filter((r) => !r._class || !r.name || !r.parent_name || !r.whatsapp) ?? [];

  async function go() {
    setBusy(true);
    const good = rows.filter((r) => !bad.includes(r)).map((r) => ({
      name: r.name, admission_no: r.admission_no || null, class_id: r._class, parent_name: r.parent_name,
      whatsapp: r.whatsapp, alt_phone: r.alt_phone || null, address: r.address || null,
      transport: /^(y|yes|true|1)$/i.test(r.transport || ""), concession_pct: Number(r.concession_pct) || 0,
      admission_date: r.admission_date || today(),
      fee_start_month: (r.fee_start_month || startMonth) + (String(r.fee_start_month || startMonth).length === 7 ? "-01" : ""),
    }));
    const opening = rows.filter((r) => !bad.includes(r)).map((r) => Number(r.opening_balance) || 0);
    try {
      let n = 0;
      for (let i = 0; i < good.length; i += 100) {
        const ins = await q(supabase.from("students").insert(good.slice(i, i + 100)).select("id"));
        for (let j = 0; j < ins.length; j++) {
          const amt = opening[i + j];
          if (amt > 0) { await q(supabase.rpc("add_charge", { p_student: ins[j].id, p_description: "Previous balance", p_amount: amt, p_opening: true })); n++; }
        }
      }
      toast(`Imported ${good.length} students${n ? `, ${n} with old balance` : ""}`); onDone(); onClose();
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  }

  return (
    <Modal title="Import students from Excel / CSV" onClose={onClose}>
      <p className="muted">Save your Excel sheet as CSV with these columns (first row = headings):</p>
      <code className="codeblock">name, admission_no, class, parent_name, whatsapp, transport, concession_pct, admission_date, opening_balance</code>
      <p className="muted small">Class must match: {classes.map((c) => c.name).join(", ")}. Transport: yes/no. Dates: YYYY-MM-DD. opening_balance = old dues still owed (optional).</p>
      <Field label="Start billing these students from" hint="Earlier months are treated as already settled. One-time fees (admission) are not charged to imported students.">
        <input type="month" value={startMonth} onChange={(e) => setStartMonth(e.target.value)} />
      </Field>
      <input type="file" accept=".csv,text/csv" onChange={read} />
      {rows && (
        <div className="alert" style={{ marginTop: 12 }}>
          {rows.length - bad.length} ready to import.
          {bad.length > 0 && <> {bad.length} skipped (missing name, parent, WhatsApp or unknown class): {bad.slice(0, 5).map((r) => r.name || "?").join(", ")}{bad.length > 5 ? "…" : ""}</>}
        </div>
      )}
      <div className="actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!rows || busy || rows.length === bad.length} onClick={go}>
          {busy ? "Importing…" : "Import"}
        </button>
      </div>
    </Modal>
  );
}

export default function Students() {
  const { isAdmin } = useApp();
  const [search, setSearch] = useState("");
  const [cls, setCls] = useState("");
  const [filter, setFilter] = useState("active");
  const [modal, setModal] = useState(null);
  const [data, loading, error, reload] = useLoad(async () => {
    const [students, classes] = await Promise.all([
      q(supabase.from("student_balances").select("*").order("class_sort").order("name")),
      q(supabase.from("classes").select("*").eq("active", true).order("sort")),
    ]);
    return { students, classes };
  });

  const list = useMemo(() => {
    if (!data) return [];
    const s = search.trim().toLowerCase();
    return data.students.filter((st) =>
      (!cls || st.class_id === cls) &&
      (filter === "all" || (filter === "left" ? st.status === "left" : st.status === "active")) &&
      (filter !== "pending" || Number(st.outstanding) > 0) &&
      (filter !== "overdue" || Number(st.overdue) > 0) &&
      (!s || [st.name, st.parent_name, st.admission_no, st.whatsapp].some((v) => (v || "").toLowerCase().includes(s))),
    );
  }, [data, search, cls, filter]);

  if (loading && !data) return <Spinner />;
  if (error) return <div className="alert red">{error}</div>;

  return (
    <>
      <header className="page-head">
        <div><h1>Students</h1><p className="muted">{data.students.filter((s) => s.status === "active").length} active</p></div>
        <div className="row">
          {isAdmin && <button className="btn" onClick={() => setModal("import")}><Upload size={16} />Import CSV</button>}
          <button className="btn primary" onClick={() => setModal("new")}><UserPlus size={16} />New admission</button>
        </div>
      </header>

      <div className="filters">
        <div className="search-wrap"><Search size={17} /><input placeholder="Search by name, parent, phone or admission no." value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <select value={cls} onChange={(e) => setCls(e.target.value)}>
          <option value="">All classes</option>
          {data.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <div className="chips">
          {[["active", "Active"], ["pending", "Pending"], ["overdue", "Overdue"], ["left", "Left"], ["all", "All"]].map(([k, l]) => (
            <button key={k} className={`chip ${filter === k ? "on" : ""}`} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      </div>

      <section className="card flush">
        {list.length === 0 ? <Empty>No students match.</Empty> : (
          <table className="table">
            <thead><tr><th>Student</th><th className="hide-sm">Class</th><th className="hide-sm">Parent</th><th className="r">Pending</th><th className="hide-sm" /></tr></thead>
            <tbody>
              {list.map((st) => {
                const t = st.status === "left" ? { label: "Left", tone: "grey" } : statusOf(st);
                return (
                  <tr key={st.student_id} onClick={() => navigate("/student/" + st.student_id)} className="click">
                    <td><b>{st.name}</b> {st.transport && <Bus size={14} className="muted" aria-label="Uses school transport" style={{ verticalAlign: "-2px" }} />}
                      <small className="block muted">{st.admission_no ? st.admission_no + ", " : ""}<span className="show-sm">{st.class_name}, </span>{st.parent_name}</small></td>
                    <td className="hide-sm">{st.class_name}</td>
                    <td className="hide-sm">{st.parent_name}<small className="block muted">{st.whatsapp}</small></td>
                    <td className="r"><b>{inr(st.outstanding)}</b><div><Badge tone={t.tone}>{t.label}</Badge></div></td>
                    <td className="hide-sm r">
                      <button className="btn sm" onClick={(e) => { e.stopPropagation(); navigate("/collect?student=" + st.student_id); }}>Collect</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {modal === "new" && <StudentForm classes={data.classes} onClose={() => setModal(null)} onSaved={(s) => { reload(); s && navigate("/student/" + s.id); }} />}
      {modal === "import" && <ImportModal classes={data.classes} onClose={() => setModal(null)} onDone={reload} />}
    </>
  );
}
