// POST { payment_id, whatsapp?: boolean }
// Builds the PDF receipt, stores it, and sends it to the parent on WhatsApp.
import { admin, cors, fmtDate, inr, json, staffFromRequest } from "../_shared/common.ts";
import { buildReceiptPdf } from "../_shared/receipt-pdf.ts";
import { sendTemplate, TEMPLATES } from "../_shared/whatsapp.ts";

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
