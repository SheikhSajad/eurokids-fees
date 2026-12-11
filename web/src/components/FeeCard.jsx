import { inr, fmtDate, today } from "../lib/util.js";
import { Badge } from "./ui.jsx";

/* Fee card: the whole academic year (April–March) at a glance, plus one-time fees
   (Admission, Annual, Kit, extra charges), with what is paid and what is left.
   If `preview` (₹ in hand) is given, it shows what that money will clear — in the same
   order record_payment() uses: oldest month first, then due date, then fee head order. */

const MONTHS = ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"];

/** April of the academic year that contains `d` (YYYY-MM-DD) */
export function yearStart(d = today()) {
  const [y, m] = d.split("-").map(Number);
  return `${m >= 4 ? y : y - 1}-04-01`;
}
const addMonths = (ym, n) => {
  const [y, m] = ym.split("-").map(Number);
  const t = new Date(y, m - 1 + n, 1);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-01`;
};

/** Split `amount` over pending dues, oldest first. Returns { byDue: {id: ₹}, leftover } */
export function allocate(dues, heads, amount) {
  const sortOf = (d) => heads[d.fee_head_id]?.sort ?? 999;
  const pending = dues
    .filter((d) => !d.waived && Number(d.balance) > 0)
    .sort((a, b) => a.period.localeCompare(b.period) || String(a.due_date).localeCompare(String(b.due_date))
      || sortOf(a) - sortOf(b) || String(a.fee_head).localeCompare(String(b.fee_head)));
  let left = Math.max(0, Number(amount) || 0);
  const byDue = {};
  for (const d of pending) {
    if (left <= 0) break;
    const take = Math.min(left, Number(d.balance));
    byDue[d.id] = take;
    left -= take;
  }
  return { byDue, leftover: left };
}

function statusOf(items, now, alloc) {
  const live = items.filter((d) => !d.waived);
  if (items.length && !live.length) return { key: "waived", label: "Waived" };
  const net = live.reduce((t, d) => t + Number(d.net), 0);
  const paid = live.reduce((t, d) => t + Number(d.paid), 0);
  const bal = live.reduce((t, d) => t + Number(d.balance), 0);
  const incoming = live.reduce((t, d) => t + (alloc?.[d.id] || 0), 0);
  if (bal <= 0) return { key: "paid", label: "Paid", net, paid, bal };
  if (incoming >= bal) return { key: "clears", label: "Clears now", net, paid, bal, incoming };
  if (incoming > 0) return { key: "part-now", label: "Part now", net, paid, bal, incoming };
  if (paid > 0) return { key: "part", label: "Part paid", net, paid, bal };
  const overdue = live.some((d) => Number(d.balance) > 0 && d.due_date < now);
  return overdue ? { key: "overdue", label: "Overdue", net, paid, bal } : { key: "due", label: "Due", net, paid, bal };
}

const TONE = { paid: "green", clears: "blue", "part-now": "blue", part: "amber", overdue: "red", due: "amber", waived: "grey" };

export default function FeeCard({ dues, heads, student, credit = 0, preview, year, onOpenPast }) {
  const now = today();
  const ys = year || yearStart(now);
  const startMonth = (student.fee_start_month || student.admission_date || ys).slice(0, 7) + "-01";
  const alloc = preview ? allocate(dues, heads, preview) : null;

  const isMonthly = (d) => heads[d.fee_head_id]?.frequency === "monthly";
  const monthly = dues.filter(isMonthly);
  const oneTime = dues.filter((d) => !isMonthly(d)).sort((a, b) => a.period.localeCompare(b.period) || String(a.due_date).localeCompare(String(b.due_date)));

  const months = MONTHS.map((label, i) => {
    const m = addMonths(ys, i);
    const items = monthly.filter((d) => d.period === m);
    let st;
    if (items.length) st = statusOf(items, now, alloc?.byDue);
    else if (m < startMonth) st = { key: "before", label: "Before portal" };
    else if (m > now.slice(0, 7) + "-01") st = { key: "future", label: "Not billed yet" };
    else st = { key: "none", label: "No fee" };
    return { m, label, year: m.slice(2, 4), items, st };
  });

  const live = dues.filter((d) => !d.waived);
  const billed = live.reduce((t, d) => t + Number(d.net), 0);
  const paid = live.reduce((t, d) => t + Number(d.paid), 0);
  const balance = live.reduce((t, d) => t + Number(d.balance), 0);
  const afterBalance = alloc ? Math.max(0, balance - (Number(preview) - alloc.leftover)) : null;
  const monthsPaid = months.filter((x) => x.st.key === "paid").length;

  return (
    <div className="feecard">
      <div className="feecard-head">
        <b>Fee card {ys.slice(0, 4)}–{String(Number(ys.slice(0, 4)) + 1).slice(2)}</b>
        <span className="muted small">{monthsPaid} month{monthsPaid === 1 ? "" : "s"} fully paid</span>
      </div>

      <div className="fc-months">
        {months.map((x) => (
          <div key={x.m} className={`fc-month ${x.st.key}`} title={x.items.map((d) => `${d.fee_head}: ${inr(d.net)}, paid ${inr(d.paid)}`).join("\n") || x.st.label}>
            <div className="fc-m">{x.label} <span>'{x.year}</span></div>
            {x.items.length ? (
              <>
                <div className="fc-amt">{inr(x.st.net)}</div>
                <div className="fc-sub">
                  {x.st.key === "paid" ? "Paid" :
                    x.st.key === "clears" ? "Clears now" :
                    x.st.incoming ? `+${inr(x.st.incoming)} now` :
                    x.st.paid ? `${inr(x.st.paid)} paid` : x.st.label}
                </div>
              </>
            ) : <div className="fc-sub dim">{x.st.label}</div>}
          </div>
        ))}
      </div>

      {onOpenPast && months.some((x) => x.st.key === "before") && (
        <div className="fc-openpast">
          <span>{months.filter((x) => x.st.key === "before").length} earlier month(s) are not in the portal yet.</span>
          <button type="button" className="link" onClick={onOpenPast}>Open earlier months</button>
          <small className="muted block">Bills them at today's fee structure, so paid months can be recorded against them.</small>
        </div>
      )}

      <div className="fc-once">
        <div className="fc-once-head">One-time fees & charges</div>
        {oneTime.length === 0 ? <p className="muted small" style={{ margin: "4px 0 0" }}>None billed (kit fee, admission, annual, extra charges show here).</p> : (
          oneTime.map((d) => {
            const st = statusOf([d], now, alloc?.byDue);
            return (
              <div key={d.id} className="fc-row">
                <div className="grow"><b className={d.waived ? "strike" : ""}>{d.fee_head || d.description}</b>
                  <small className="block muted">{d.description !== d.fee_head ? d.description + ", " : ""}due {fmtDate(d.due_date)}
                    {Number(d.paid) > 0 && Number(d.balance) > 0 ? `, ${inr(d.paid)} paid` : ""}</small></div>
                <div className="r"><b>{inr(d.net)}</b><div><Badge tone={TONE[st.key]}>{st.incoming && st.key !== "clears" ? `+${inr(st.incoming)} now` : st.label}</Badge></div></div>
              </div>
            );
          })
        )}
      </div>

      <div className="fc-totals">
        <div><span>Billed</span><b>{inr(billed)}</b></div>
        <div><span>Paid</span><b className="green">{inr(paid)}</b></div>
        <div><span>Balance</span><b className={balance > 0 ? "red-t" : "green"}>{inr(balance)}</b></div>
        {Number(credit) > 0 && <div><span>Advance with school</span><b>{inr(credit)}</b></div>}
      </div>

      {alloc && Number(preview) > 0 && (
        <div className="fc-preview">
          <div><span>Collecting now</span><b>{inr(preview)}</b></div>
          <div><span>Balance after this</span><b className={afterBalance > 0 ? "red-t" : "green"}>{inr(afterBalance)}</b></div>
          {alloc.leftover > 0 && <div><span>Kept as advance</span><b>{inr(alloc.leftover)}</b></div>}
        </div>
      )}
    </div>
  );
}
