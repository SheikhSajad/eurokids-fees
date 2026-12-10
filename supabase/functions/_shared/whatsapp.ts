// WhatsApp Cloud API (Meta) — template messages only, so they work outside the 24-hour window.
// Secrets: WA_TOKEN (permanent system-user token), WA_PHONE_NUMBER_ID
// Optional: WA_LANG (default "en"), WA_TEMPLATE_RECEIPT / WA_TEMPLATE_NOTICE / WA_TEMPLATE_REMINDER

const GRAPH = "https://graph.facebook.com/v21.0";

export const TEMPLATES = {
  receipt: Deno.env.get("WA_TEMPLATE_RECEIPT") ?? "fee_receipt",
  notice: Deno.env.get("WA_TEMPLATE_NOTICE") ?? "fee_due_notice",
  reminder: Deno.env.get("WA_TEMPLATE_REMINDER") ?? "fee_reminder",
};

export type SendResult = { ok: true; id: string } | { ok: false; error: string };

export async function sendTemplate(
  to: string,
  template: string,
  bodyParams: string[],
  document?: { url: string; filename: string },
): Promise<SendResult> {
  const token = Deno.env.get("WA_TOKEN");
  const phoneId = Deno.env.get("WA_PHONE_NUMBER_ID");
  if (!token || !phoneId) return { ok: false, error: "WhatsApp is not configured (WA_TOKEN / WA_PHONE_NUMBER_ID)" };

  const components: unknown[] = [];
  if (document) {
    components.push({
      type: "header",
      parameters: [{ type: "document", document: { link: document.url, filename: document.filename } }],
    });
  }
  components.push({
    type: "body",
    // WhatsApp rejects empty params and newlines/tabs inside params
    parameters: bodyParams.map((t) => ({ type: "text", text: String(t || "-").replace(/[\n\t]+/g, " ").slice(0, 1000) })),
  });

  try {
    const res = await fetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: { name: template, language: { code: Deno.env.get("WA_LANG") ?? "en" }, components },
      }),
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data?.error?.error_data?.details ?? data?.error?.message ?? `HTTP ${res.status}` };
    return { ok: true, id: data.messages?.[0]?.id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
