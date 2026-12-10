// Bundled for dashboard deploy — source: supabase/functions/fees-send-receipt
import { createClient } from "npm:@supabase/supabase-js@2";
import { PDFDocument, StandardFonts, rgb, degrees } from "npm:pdf-lib@1.17.1";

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

// ── from _shared/receipt-pdf.ts ──

const BLUE = rgb(0.09, 0.27, 0.6);
const YELLOW = rgb(1, 0.8, 0.1);
const INK = rgb(0.12, 0.12, 0.14);
const MUTED = rgb(0.42, 0.44, 0.48);
const LINE = rgb(0.85, 0.87, 0.9);

// Standard PDF fonts only know Latin-1 characters
const safe = (s: unknown) =>
  String(s ?? "").replace(/₹/g, "Rs.").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "");

const money = (n: number) =>
  Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
  "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function twoDigits(n: number) { return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : ""); }
function threeDigits(n: number) {
  const h = Math.floor(n / 100), r = n % 100;
  return [h ? ONES[h] + " Hundred" : "", r ? twoDigits(r) : ""].filter(Boolean).join(" ");
}
/** Indian numbering: 125000 -> "One Lakh Twenty Five Thousand" */
export function inWords(amount: number): string {
  let n = Math.floor(amount);
  const paise = Math.round((amount - n) * 100);
  if (n === 0 && !paise) return "Rupees Zero Only";
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(threeDigits(crore) + " Crore");
  if (lakh) parts.push(twoDigits(lakh) + " Lakh");
  if (thousand) parts.push(twoDigits(thousand) + " Thousand");
  if (n) parts.push(threeDigits(n));
  return "Rupees " + parts.join(" ") + (paise ? " and " + twoDigits(paise) + " Paise" : "") + " Only";
}

// deno-lint-ignore no-explicit-any
export async function buildReceiptPdf(r: any): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Fee Receipt ${r.payment.receipt_no}`);
  doc.setAuthor(r.school.school_name);
  const page = doc.addPage([420, 595]); // A5
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 420, M = 28;
  let y = 595;

  const text = (s: unknown, x: number, yy: number, size = 9, f = font, color = INK) =>
    page.drawText(safe(s), { x, y: yy, size, font: f, color });
  const right = (s: unknown, xr: number, yy: number, size = 9, f = font, color = INK) => {
    const t = safe(s);
    page.drawText(t, { x: xr - f.widthOfTextAtSize(t, size), y: yy, size, font: f, color });
  };
  const wrap = (s: string, maxW: number, size: number, f = font) => {
    const words = safe(s).split(" "); const lines: string[] = []; let cur = "";
    for (const w of words) {
      const t = cur ? cur + " " + w : w;
      if (f.widthOfTextAtSize(t, size) > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
    }
    if (cur) lines.push(cur);
    return lines;
  };

  // Header band
  page.drawRectangle({ x: 0, y: y - 86, width: W, height: 86, color: BLUE });
  page.drawRectangle({ x: 0, y: y - 90, width: W, height: 4, color: YELLOW });
  text(r.school.school_name, M, y - 36, 20, bold, rgb(1, 1, 1));
  text(r.school.address, M, y - 54, 9, font, rgb(0.88, 0.92, 1));
  text("Phone: " + r.school.phone, M, y - 68, 9, font, rgb(0.88, 0.92, 1));
  page.drawRectangle({ x: W - M - 92, y: y - 44, width: 92, height: 22, color: YELLOW });
  right("FEE RECEIPT", W - M - 10, y - 37, 10, bold, BLUE);
  y -= 118;

  // Receipt meta
  const p = r.payment, s = r.student;
  text("Receipt No.", M, y, 8, font, MUTED); text(p.receipt_no, M, y - 13, 11, bold);
  right("Date", W - M, y, 8, font, MUTED);
  right(new Date(p.paid_on + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
    W - M, y - 13, 11, bold);
  y -= 34;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: LINE });
  y -= 18;

  const field = (label: string, value: unknown, x: number, yy: number) => {
    text(label, x, yy, 8, font, MUTED); text(value || "-", x, yy - 12, 10, bold);
  };
  field("Student", s.name, M, y);
  field("Class", s.class, 240, y);
  y -= 32;
  field("Parent / Guardian", s.parent_name, M, y);
  field("Admission No.", s.admission_no, 240, y);
  y -= 36;

  // Particulars table
  page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 20, color: rgb(0.94, 0.96, 1) });
  text("PARTICULARS", M + 8, y, 8, bold, BLUE);
  right("AMOUNT (Rs.)", W - M - 8, y, 8, bold, BLUE);
  y -= 24;
  const lines = [...(r.lines ?? [])];
  if (Number(r.advance) > 0) lines.push({ description: "Advance (adjusted against coming months)", amount: r.advance });
  for (const l of lines) {
    text(l.description, M + 8, y, 9.5);
    right(money(l.amount), W - M - 8, y, 9.5);
    y -= 8;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: LINE });
    y -= 14;
  }
  y -= 4;
  page.drawRectangle({ x: M, y: y - 8, width: W - 2 * M, height: 24, color: BLUE });
  text("TOTAL RECEIVED", M + 8, y, 10, bold, rgb(1, 1, 1));
  right("Rs. " + money(p.amount), W - M - 8, y, 11, bold, rgb(1, 1, 1));
  y -= 30;

  for (const ln of wrap(inWords(Number(p.amount)), W - 2 * M - 16, 9, bold)) { text(ln, M + 8, y, 9, bold); y -= 13; }
  y -= 6;
  const mode = { cash: "Cash", upi: "UPI", bank: "Bank transfer", cheque: "Cheque" }[p.method as string] ?? p.method;
  text("Payment mode: " + mode + (p.reference ? "   Ref: " + p.reference : ""), M + 8, y, 9, font, MUTED);
  y -= 14;
  if (p.note) { text("Note: " + p.note, M + 8, y, 9, font, MUTED); y -= 14; }

  // Balance box
  y -= 8;
  const bal = Number(r.balance_after ?? 0);
  page.drawRectangle({
    x: M, y: y - 10, width: W - 2 * M, height: 26,
    color: bal > 0 ? rgb(1, 0.96, 0.9) : rgb(0.91, 0.98, 0.93),
    borderColor: bal > 0 ? rgb(0.95, 0.7, 0.3) : rgb(0.4, 0.75, 0.5), borderWidth: 0.8,
  });
  text(bal > 0 ? "Balance pending after this payment" : "All dues cleared till date - thank you!", M + 10, y, 9.5, bold);
  if (bal > 0) right("Rs. " + money(bal), W - M - 10, y, 10, bold);

  // Footer
  text("Received by: " + (r.received_by ?? "Office"), M, 70, 9, font, MUTED);
  right("Authorised signatory", W - M, 70, 9, font, MUTED);
  page.drawLine({ start: { x: W - M - 110, y: 84 }, end: { x: W - M, y: 84 }, thickness: 0.6, color: MUTED });
  page.drawLine({ start: { x: M, y: 50 }, end: { x: W - M, y: 50 }, thickness: 0.5, color: LINE });
  text("This is a computer-generated receipt. Please keep it for your records.", M, 36, 7.5, font, MUTED);

  if (p.cancelled) {
    page.drawText("CANCELLED", { x: 90, y: 220, size: 64, font: bold, color: rgb(0.85, 0.1, 0.1), opacity: 0.25, rotate: degrees(35) });
  }
  return await doc.save();
}

// ── from _shared/whatsapp.ts ──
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

// ── function ──
// POST { payment_id, whatsapp?: boolean }
// Builds the PDF receipt, stores it, and sends it to the parent on WhatsApp.

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const db = admin();
  const staff = await staffFromRequest(req, db);
  if (!staff) return json({ error: "Not signed in as staff" }, 401);

  const { payment_id, whatsapp = true } = await req.json().catch(() => ({}));
  if (!payment_id) return json({ error: "payment_id required" }, 400);

  const { data: r, error } = await db.rpc("receipt_details", { p_payment: payment_id });
  if (error || !r) return json({ error: error?.message ?? "Receipt not found" }, 404);

  // 1. PDF → storage
  const pdf = await buildReceiptPdf(r);
  const fileName = `Receipt-${r.payment.receipt_no.replaceAll("/", "-")}.pdf`;
  const path = `${r.payment.receipt_no.split("/")[1]}/${fileName}`;
  const up = await db.storage.from("fee-receipts").upload(path, pdf, { contentType: "application/pdf", upsert: true });
  if (up.error) return json({ error: "Upload failed: " + up.error.message }, 500);
  await db.from("payments").update({ receipt_path: path }).eq("id", payment_id);

  const { data: signed } = await db.storage.from("fee-receipts").createSignedUrl(path, 60 * 60 * 24);
  let waStatus = "skipped";
  let waError: string | undefined;

  // 2. WhatsApp
  if (whatsapp && !r.payment.cancelled && r.student.whatsapp) {
    const params = [
      r.student.parent_name,
      inr(r.payment.amount),
      r.student.name,
      r.payment.receipt_no,
      fmtDate(r.payment.paid_on),
      inr(r.balance_after ?? 0),
    ];
    const res = await sendTemplate(r.student.whatsapp, TEMPLATES.receipt, params, { url: signed!.signedUrl, filename: fileName });
    waStatus = res.ok ? "sent" : "failed";
    waError = res.ok ? undefined : res.error;
    await db.from("wa_messages").insert({
      student_id: r.student.id, payment_id, kind: "receipt", to_number: r.student.whatsapp,
      template: TEMPLATES.receipt, params, status: res.ok ? "sent" : "failed",
      wa_message_id: res.ok ? res.id : null, error: waError,
    });
    await db.from("payments").update({ whatsapp_status: waStatus }).eq("id", payment_id);
  }

  return json({ receipt_path: path, url: signed?.signedUrl, whatsapp: waStatus, whatsapp_error: waError });
});
