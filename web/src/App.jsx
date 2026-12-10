import { useEffect, useState, useCallback } from "react";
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
  { path: "/", label: "Home", icon: "▦" },
  { path: "/collect", label: "Collect", icon: "₹" },
  { path: "/students", label: "Students", icon: "☺" },
  { path: "/dues", label: "Pending", icon: "!" },
  { path: "/receipts", label: "Receipts", icon: "▤" },
  { path: "/messages", label: "WhatsApp", icon: "✉" },
  { path: "/settings", label: "Settings", icon: "⚙" },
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
    <div className="login-wrap"><div className="login-card">
      <div className="logo big">EK</div>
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
    </div></div>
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
            {NAV.map((n) => (
              <a key={n.path} href={"#" + n.path} className={active(n.path) ? "on" : ""}>
                <span className="ni">{n.icon}</span>{n.label}
              </a>
            ))}
          </nav>
          <div className="me">
            <div><b>{staff.name}</b><small>{isAdmin ? "Admin" : "Front desk"}</small></div>
            <button className="link" onClick={() => supabase.auth.signOut()}>Sign out</button>
          </div>
        </aside>
        <main className="main">{page}</main>
        <nav className="bottom">
          {NAV.filter((n) => ["/", "/collect", "/students", "/dues", "/receipts"].includes(n.path)).map((n) => (
            <a key={n.path} href={"#" + n.path} className={active(n.path) ? "on" : ""}>
              <span className="ni">{n.icon}</span><small>{n.label}</small>
            </a>
          ))}
          <a href="#/settings" className={active("/settings") || active("/messages") ? "on" : ""}>
            <span className="ni">⋯</span><small>More</small>
          </a>
        </nav>
      </div>
      <Toasts items={toasts} />
    </AppCtx.Provider>
  );
}
