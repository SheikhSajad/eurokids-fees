import { createClient } from "npm:@supabase/supabase-js@2";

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
