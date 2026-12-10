// Bundled for dashboard deploy — source: supabase/functions/fees-whatsapp-webhook
import { createClient } from "npm:@supabase/supabase-js@2";

// ── from _shared/common.ts ──

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export type Db = ReturnType<typeof admin>;

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

/** Service-role client: bypasses RLS. Only used after the caller is verified. */
export function admin() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
    db: { schema: "fees" },
  });
}

/** Returns the staff row for the logged-in caller, or null. */
export async function staffFromRequest(req: Request, db: Db) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) return null;
  const { data } = await db.from("staff").select("user_id, name, role").eq("user_id", user.id).maybeSingle();
  return data;
}

/** The daily pg_cron job creates a one-time token in fees.cron_tokens; accept it once, within 10 minutes. */
export async function isCron(req: Request, db: Db) {
  const token = req.headers.get("x-cron-token");
  if (!token || !/^[0-9a-f-]{36}$/i.test(token)) return false;
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data } = await db.from("cron_tokens").delete().eq("token", token).gte("created_at", since).select("token");
  await db.from("cron_tokens").delete().lt("created_at", since); // tidy up stale ones
  return (data?.length ?? 0) > 0;
}

export const inr = (n: number | string) =>
  Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 });

export const fmtDate = (d: string) =>
  new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

// ── function ──
// Meta webhook: marks messages delivered / read / failed in the portal's message log.
// Deploy with --no-verify-jwt. Secrets: WA_VERIFY_TOKEN, WA_APP_SECRET (recommended).

const RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };

async function validSignature(raw: string, header: string | null) {
  const secret = Deno.env.get("WA_APP_SECRET");
  if (!secret) return true; // not configured — accept (set it in production)
  if (!header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex === header.slice(7);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" &&
      url.searchParams.get("hub.verify_token") === Deno.env.get("WA_VERIFY_TOKEN");
    return ok ? new Response(url.searchParams.get("hub.challenge")) : new Response("Forbidden", { status: 403 });
  }

  const raw = await req.text();
  if (!(await validSignature(raw, req.headers.get("x-hub-signature-256")))) {
    return new Response("Bad signature", { status: 401 });
  }

  const db = admin();
  const body = JSON.parse(raw || "{}");
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const st of change.value?.statuses ?? []) {
        const { data: msg } = await db.from("wa_messages").select("id, status").eq("wa_message_id", st.id).maybeSingle();
        if (!msg) continue;
        if (st.status !== "failed" && RANK[st.status] <= RANK[msg.status]) continue; // never go backwards
        await db.from("wa_messages").update({
          status: st.status in RANK ? st.status : msg.status,
          error: st.errors?.[0] ? `${st.errors[0].code}: ${st.errors[0].title}` : null,
          updated_at: new Date().toISOString(),
        }).eq("id", msg.id);
      }
    }
  }
  return new Response("ok");
});
