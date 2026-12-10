import { createContext, useContext, useEffect, useState, useCallback } from "react";
import { X } from "lucide-react";

export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

export function navigate(path) { window.location.hash = path; }

export function Spinner({ label }) {
  return <div className="spin-wrap"><div className="spinner" />{label && <span>{label}</span>}</div>;
}

export function Badge({ tone = "grey", children }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function Stat({ label, value, hint, tone }) {
  return (
    <div className={`stat ${tone || ""}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const k = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""}`}>
        <div className="modal-head"><h3>{title}</h3><button className="icon-btn" aria-label="Close" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, children, hint }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

/** Load data with loading/error state. Returns [data, loading, error, reload]. */
export function useLoad(fn, deps = []) {
  const [state, set] = useState({ data: null, loading: true, error: null });
  const load = useCallback(async () => {
    set((s) => ({ ...s, loading: true, error: null }));
    try { set({ data: await fn(), loading: false, error: null }); }
    catch (e) { set({ data: null, loading: false, error: e.message }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load(); }, [load]);
  return [state.data, state.loading, state.error, load];
}

export function Toasts({ items }) {
  return <div className="toasts">{items.map((t) => <div key={t.id} className={`toast ${t.tone}`}>{t.text}</div>)}</div>;
}
