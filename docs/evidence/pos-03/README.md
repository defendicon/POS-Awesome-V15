# POS-03 receipt verification

Status is **In progress** in [draft PR #3168](https://github.com/defendicon/POS-Awesome-V15/pull/3168).

## Browser receipt and reprint

On the disposable Frappe 16.65.0 and ERPNext 16.63.0 Bench at POS Awesome revision `e6b04caf`, headless Chromium 145 used the synthetic 1,000-item catalog and the limited-search Counter Grid profile. The profile allowed Print Last Invoice and opened the receipt in a new tab. Browser preview was selected in the profile.

1. Add the stocked USD 10 item from Counter Grid, open Pay, select Cash, and submit.
2. Find the submitted Sales Invoice by the original client request ID. Confirm its total and submitted status.
3. Use **Menu → Print Last Invoice** twice, closing the preview between attempts. Both previews opened the same Sales Invoice through ERPNext printview and showed the item code and USD 10 amount.
4. Count submitted Sales Invoices for the original request ID. Exactly one remained after both previews. Cancel the fixture invoice and any warm-up invoices. The fixture company had zero submitted Sales Invoices remaining.

## QZ timeout regression

The focused test in `frontend/tests/useLastInvoicePrinting.spec.ts` simulates an ambiguous QZ timeout and declines browser fallback. It verifies that the submitted invoice stays selected, the failed attempt does not automatically use browser print, and an explicit reprint targets the same invoice. The focused print and payment suite passed 44 checks.

Live QZ Tray and printer delivery, split-tender receipt allocations, and tax and discount receipt totals are pending.
