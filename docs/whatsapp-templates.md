# WhatsApp message templates

Create these three in **Meta Business Manager → WhatsApp Manager → Message templates**.
Category: **Utility** · Language: **English (en)**. Names must match exactly (or set the
`WA_TEMPLATE_*` secrets to your own names). Approval usually takes minutes to a few hours.

---

## 1. `fee_receipt` — sent automatically after every payment

**Header:** Document (sample: upload any PDF)

**Body:**
```
Dear {{1}}, we have received ₹{{2}} towards the school fee of {{3}}. Receipt No. {{4}} dated {{5}}. Balance pending: ₹{{6}}. Your receipt is attached. Thank you, EuroKids Kreeri.
```
**Footer (optional):** `EuroKids Kreeri · 8899008808`

| Var | Meaning | Sample |
|---|---|---|
| {{1}} | Parent name | Bilal Mir |
| {{2}} | Amount paid | 3,500 |
| {{3}} | Student name | Ayaan Mir |
| {{4}} | Receipt number | EKK/2026-27/0012 |
| {{5}} | Date | 10 Dec 2026 |
| {{6}} | Balance after payment | 0 |

---

## 2. `fee_due_notice` — sent on the 1st of every month

**Body:**
```
Dear {{1}}, the school fee of {{2}} for {{3}} is now due. Amount payable: ₹{{4}}. Kindly pay by {{5}} at the school office (cash or UPI). Thank you, EuroKids Kreeri.
```

| Var | Meaning | Sample |
|---|---|---|
| {{1}} | Parent name | Bilal Mir |
| {{2}} | Student name | Ayaan Mir |
| {{3}} | Month(s) pending | Nov 2026, Dec 2026 |
| {{4}} | Total payable | 4,400 |
| {{5}} | Pay-by date | 10 Dec 2026 |

---

## 3. `fee_reminder` — on the due date, then every few days while overdue, and the "Remind" button

**Body:**
```
Dear {{1}}, this is a gentle reminder that ₹{{2}} is pending towards the school fee of {{3}} ({{4}}). Kindly clear it at the school office at the earliest. Please ignore if already paid. EuroKids Kreeri, 8899008808.
```

| Var | Meaning | Sample |
|---|---|---|
| {{1}} | Parent name | Bilal Mir |
| {{2}} | Amount pending | 4,400 |
| {{3}} | Student name | Ayaan Mir |
| {{4}} | Month(s) pending | Nov 2026, Dec 2026 |

---

### Schedule (change in Settings)
| When | Message |
|---|---|
| 1st of month, 10:30 AM | `fee_due_notice` to every parent with dues |
| Due day (default 10th) | `fee_reminder` to everyone still pending |
| Every 5 days after due day | `fee_reminder`, max 3 per month |
| Every payment | `fee_receipt` with the PDF attached |

Nobody gets the same kind of message twice on one day, and parents who have paid get nothing.
