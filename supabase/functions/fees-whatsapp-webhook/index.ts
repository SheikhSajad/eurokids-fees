// Meta webhook: marks messages delivered / read / failed in the portal's message log.
// Deploy with --no-verify-jwt. Secrets: WA_VERIFY_TOKEN, WA_APP_SECRET (recommended).
import { admin } from "../_shared/common.ts";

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
