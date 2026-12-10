import { PDFDocument, StandardFonts, rgb, degrees } from "npm:pdf-lib@1.17.1";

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
