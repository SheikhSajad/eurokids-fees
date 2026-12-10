import { useState } from "react";
import { supabase } from "../lib/supabase.js";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [mode, setMode] = useState("signin"); // signin | signup
  const [info, setInfo] = useState("");

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setErr(""); setInfo("");
    if (mode === "signup") {
      if (password.length < 8) { setErr("Use at least 8 characters for the password."); setBusy(false); return; }
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(), password, options: { emailRedirectTo: window.location.origin },
      });
      if (error) setErr(error.message);
      else if (!data.session) setInfo("Account created. It needs to be confirmed before you can sign in — ask the admin (or check your email), then sign in here.");
      setBusy(false);
      return;
    }
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) setErr(error.message === "Invalid login credentials" ? "Wrong email or password."
      : /confirm/i.test(error.message) ? "This account isn't confirmed yet. Ask the admin to confirm it." : error.message);
    setBusy(false);
  }

  return (
    <div className="login-wrap">
      <aside className="login-art">
        <div className="brand"><div className="logo">EK</div><div><b>EuroKids Kreeri</b><small>Fee portal</small></div></div>
        <div>
          <div className="stripe" />
          <h2 style={{ marginTop: 22 }}>Every fee, every family, in one place.</h2>
          <p>Bills go out on the 1st, receipts reach parents on WhatsApp the moment you collect, and reminders follow up on their own.</p>
        </div>
        <small>Kreeri, Baramulla</small>
      </aside>
      <div className="login-pane">
      <form className="login-card" onSubmit={submit}>
        <div className="logo big">EK</div>
        <h1>{mode === "signup" ? "Create your account" : "Sign in"}</h1>
        <p className="muted">{mode === "signup" ? "Staff accounts get access once the admin adds them." : "Use the email and password for your staff account."}</p>
        <label className="field"><span>Email</span>
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field"><span>Password</span>
          <input type="password" autoComplete={mode === "signup" ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {err && <div className="alert red">{err}</div>}
        {info && <div className="alert green">{info}</div>}
        <button className="btn primary block" disabled={busy}>
          {busy ? "Please wait…" : mode === "signup" ? "Create account" : "Sign in"}
        </button>
        <button type="button" className="link" style={{ marginTop: 14 }}
          onClick={() => { setMode(mode === "signup" ? "signin" : "signup"); setErr(""); setInfo(""); }}>
          {mode === "signup" ? "Already have an account? Sign in" : "New staff? Create an account"}
        </button>
      </form>
      </div>
    </div>
  );
}
