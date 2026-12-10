import { useEffect, useState, useCallback } from "react";
import { LayoutDashboard, IndianRupee, Users, AlarmClock, ReceiptText, MessageCircle, Settings as SettingsIcon, LogOut, MoreHorizontal } from "lucide-react";
import { supabase } from "./lib/supabase.js";
import { AppCtx, Spinner, Toasts, navigate } from "./components/ui.jsx";
import Login from "./pages/Login.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Students from "./pages/Students.jsx";
import Student from "./pages/Student.jsx";
import Collect from "./pages/Collect.jsx";
import Dues from "./pages/Dues.jsx";
import Receipts from "./pages/Receipts.jsx";
import Messages from "./pages/Messages.jsx";
import Settings from "./pages/Settings.jsx";

const NAV = [
  { path: "/", label: "Overview", Icon: LayoutDashboard },
  { path: "/collect", label: "Collect fee", Icon: IndianRupee },
  { path: "/students", label: "Students", Icon: Users },
  { path: "/dues", label: "Pending fees", Icon: AlarmClock },
  { path: "/receipts", label: "Receipts", Icon: ReceiptText },
  { gap: true },
  { path: "/messages", label: "WhatsApp log", Icon: MessageCircle },
  { path: "/settings", label: "Settings", Icon: SettingsIcon },
];

function useRoute() {
  const read = () => {
    const h = window.location.hash.slice(1) || "/";
    const [path, qs] = h.split("?");
    return { path, params: Object.fromEntries(new URLSearchParams(qs || "")) };
  };
  const [r, set] = useState(read);
  useEffect(() => {
    const f = () => { set(read()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  return r;
}

function NoAccess({ email, onClaimed }) {
  const [first, setFirst] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { supabase.rpc("needs_first_admin").then(({ data }) => setFirst(!!data)); }, []);
  async function claim() {
    setBusy(true);
    const { data, error } = await supabase.rpc("claim_first_admin", { p_name: name });
    setBusy(false);
    if (error || !data) return alert(error?.message || "An admin already exists. Ask them to add you.");
    onClaimed();
  }
  return (
    <div className="login-wrap" style={{ gridTemplateColumns: "1fr" }}><div className="login-pane"><div className="login-card" style={{ textAlign: "center" }}>
      <div className="logo big" style={{ display: "grid", margin: "0 auto 18px" }}>EK</div>
      {first ? (
        <>
          <h2>Set up the portal</h2>
          <p className="muted">You're the first to sign in ({email}). Make yourself the admin to get started.</p>
          <label className="field"><span>Your name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Sheikh Sajad" /></label>
          <button className="btn primary block" disabled={busy} onClick={claim}>{busy ? "Setting up…" : "Make me admin"}</button>
        </>
      ) : (
        <>
          <h2>No access yet</h2>
          <p className="muted">You're signed in as <b>{email}</b>, but this account isn't added as school staff.
            Ask the admin to add you under Settings → Staff.</p>
        </>
      )}
      <button className="btn block" style={{ marginTop: 10 }} onClick={() => supabase.auth.signOut()}>Sign out</button>
    </div></div></div>
  );
}

export default function App() {
  const [session, setSession] = useState(undefined);
  const [staff, setStaff] = useState(undefined);
  const [toasts, setToasts] = useState([]);
  const route = useRoute();

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) { setStaff(session === null ? null : undefined); return; }
    supabase.from("staff").select("*").eq("user_id", session.user.id).maybeSingle()
      .then(({ data }) => setStaff(data ?? null));
  }, [session]);

  const toast = useCallback((text, tone = "ok") => {
    const id = Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);

  if (session === undefined || (session && staff === undefined)) return <Spinner label="Loading…" />;
  if (!session) return <Login />;
  if (!staff) {
    return <NoAccess email={session.user.email} onClaimed={() => setSession({ ...session })} />;
  }
  const isAdmin = staff.role === "admin";
  const p = route.path;
  let page;
  if (p === "/") page = <Dashboard />;
  else if (p === "/students") page = <Students />;
  else if (p.startsWith("/student/")) page = <Student id={p.split("/")[2]} />;
  else if (p === "/collect") page = <Collect studentId={route.params.student} />;
  else if (p === "/dues") page = <Dues />;
  else if (p === "/receipts") page = <Receipts />;
  else if (p === "/messages") page = <Messages />;
  else if (p === "/settings") page = <Settings />;
  else page = <Dashboard />;

  const active = (path) => (path === "/" ? p === "/" : p.startsWith(path) || (path === "/students" && p.startsWith("/student/")));

  return (
    <AppCtx.Provider value={{ staff, isAdmin, toast, session }}>
      <div className="shell">
        <aside className="side">
          <div className="brand" onClick={() => navigate("/")}>
            <div className="logo">EK</div>
            <div><b>EuroKids Kreeri</b><small>Fee portal</small></div>
          </div>
          <nav>
            {NAV.map((n, i) => n.gap ? <div key={i} className="nav-gap" /> : (
              <a key={n.path} href={"#" + n.path} className={active(n.path) ? "on" : ""} aria-current={active(n.path) ? "page" : undefined}>
                <n.Icon size={18} strokeWidth={1.9} />{n.label}
              </a>
            ))}
          </nav>
          <div className="me">
            <div className="avatar">{staff.name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</div>
            <div><b>{staff.name}</b><small>{isAdmin ? "Admin" : "Front desk"}</small></div>
            <button className="icon-btn" title="Sign out" aria-label="Sign out" onClick={() => supabase.auth.signOut()}><LogOut size={17} /></button>
          </div>
        </aside>
        <main className="main">{page}</main>
        <nav className="bottom">
          {[["/", "Home", LayoutDashboard], ["/students", "Students", Users]].map(([path, label, Icon]) => (
            <a key={path} href={"#" + path} className={active(path) ? "on" : ""}><Icon size={21} strokeWidth={1.9} /><small>{label}</small></a>
          ))}
          <a href="#/collect" className="collect-tab"><span className="pill"><IndianRupee size={21} strokeWidth={2.2} /></span><small>Collect</small></a>
          {[["/dues", "Pending", AlarmClock]].map(([path, label, Icon]) => (
            <a key={path} href={"#" + path} className={active(path) ? "on" : ""}><Icon size={21} strokeWidth={1.9} /><small>{label}</small></a>
          ))}
          <a href="#/settings" className={active("/settings") || active("/messages") || active("/receipts") ? "on" : ""}>
            <MoreHorizontal size={21} strokeWidth={1.9} /><small>More</small>
          </a>
        </nav>
      </div>
      <Toasts items={toasts} />
    </AppCtx.Provider>
  );
}
