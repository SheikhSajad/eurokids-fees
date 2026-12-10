import { createClient } from "@supabase/supabase-js";

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
  { db: { schema: "fees" } },   // fee portal lives in its own schema
);

/** Call an edge function and return its JSON (throws on error). */
export async function callFn(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error ?? msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return data;
}

/** Throw on Supabase query errors so callers can use try/catch. */
export async function q(promise) {
  const { data, error } = await promise;
  if (error) throw new Error(error.message);
  return data;
}

/** Open a receipt PDF — generates it first if it doesn't exist yet. */
export async function openReceipt(payment) {
  const win = window.open("", "_blank");
  try {
    let path = payment.receipt_path;
    if (!path) path = (await callFn("fees-send-receipt", { payment_id: payment.id, whatsapp: false })).receipt_path;
    const { data, error } = await supabase.storage.from("fee-receipts").createSignedUrl(path, 600);
    if (error) throw error;
    if (win) win.location = data.signedUrl; else window.location = data.signedUrl;
  } catch (e) {
    win?.close();
    alert("Could not open receipt: " + e.message);
  }
}
