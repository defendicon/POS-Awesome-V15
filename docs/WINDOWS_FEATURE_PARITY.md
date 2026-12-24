# Windows and web POS parity audit • 0.34.0

**Release decision — isolated test site only.** This is a source and fixture audit. Financial parity requires comparing posted documents and ledger entries on the target ERPNext release. A Windows screen or local preview alone cannot establish that.

## What happens to an open till

| Event | Expected outcome |
|---|---|
| Web closes its own opening | The Windows register keeps its own opening, pending journal and cashier counts. Compare opening IDs even when user and profile match. |
| Someone submits a normal closing or cancels an active device opening | Frappe guards in hooks.py and terminal_cutover.require_web_opening reject the operation. A legacy exclusive till must also be released first. |
| An offline device creates a new opening | ERPNext receives the queued opening first, then sales, cashier reports and device close. The server cannot close a record it has not received yet. |
| An administrator bypasses the guard or an opening is cancelled externally | The disconnected device may continue to record sales. On the next successful register check, an explicit Closed response matching the saved scope, user, profile, opening and register marks the current independent register read-only in SQLite. Keep receipts and pending records for reconciliation. |
| ERPNext is unreachable, the user changes, or an old queued opening is rejected | No automatic transfer. A network error alone does not mark the active shift closed. An older queued closing can hold up that device's queue. Investigate the earliest pending entry. |
| A sale raced the close or its acknowledgement was lost | Check the original client request ID on ERPNext before any corrective posting. The server rechecks the writer under the opening lock. The queue cannot automatically adjudicate a forced closure. |

## Coverage by workflow

Web reference components live in frontend/src/posapp/components/pos. Windows uses frontend/src/platform and portable code in frontend/src/offline/terminal. “Partial” means that only the stated cases are covered. Web-only functions should be used from a separately authorized web opening.

| Web reference | Native path and supported behavior | Gap or control |
|---|---|---|
| OpeningDialog, ClosingDialog, EmployeeSwitchDialog | deviceShifts, offlineShifts, shifts, handover, RegisterClosing. Independent openings, PIN grants, counts and queued closes | Initial enrollment and grant renewal require ERPNext. No automatic reassignment of forced closures. |
| ItemsSelector, ItemsTable, CameraScanner, Variants | PosCatalog, catalogIndex, changes. Item text, code, keyboard barcode, groups, stock and price previews | Partial. Camera, variant selection, pharmacy layouts, quick edits and new items need web verification or web entry. |
| Customer, UpdateCustomer, NewAddress, PostingDateRow | CustomerSearch and checkout. Search prepared customers, choose date and resolve list in scope | CustomerDesk supports immediate paid billing for queued customers, online creation, credit summary and up to ten open invoices. Editing, addresses and full ledger inquiry remain web workflows. |
| CartItemRow, SavedCartRecovery, ParkedOrdersList | CashSale, checkout. Compact newest-first cart, quantity, UOM, percentage or per-unit discount, drafts and stock reservations | Discount limits, cost controls and non-discountable items still apply. No unrestricted price override. Review repricing after changing customer or UOM. |
| BatchSerialSelectionDialog, PackedItemsDialog | tracking and checkout validate selected serials, batch and available stock | Batch-specific pricing and unsupported packs need web. Two disconnected tills can consume the same last unit. |
| PosOffers, PosCoupons, BelowCostOverrideDialog | promotions, grant and checkout. Mixed stock-quantity tiers by item, brand or group, gifts, scoped offers, coupon checks, authorized supervisor reasons | One supported offer per sale. Cross-device usage races, unsupported combinations and second-person approvals need online review. |
| InvoiceTotals, MultiCurrencyRow, DeliveryCharges | totals, checkout. Profile currency, dated exchange rates when multi-currency is enabled, inclusive or exclusive On Net Total taxes | Mixed tender currencies, compound or item-specific taxes, delivery charges and unsupported templates require web. Compare rounding at actual ERP precision. |
| Payments, PaymentMethods, PaymentSummary | settlement and CashSale. Mapped cash and bank/general methods, split, remaining amount, cash change, eligible partial and credit sales | Web and native checkout share exclusive reservations per card or loyalty account. Native ownership ends on online finish. Web loyalty needs an online reservation for one offline invoice. Web gift cards remain online only. External gateway confirmation and advance allocation remain web workflows. A recorded payment is no proof of gateway settlement. |
| SalesOrders, InvoiceManagement, Drafts | sources, checkout and replay. Eligible source orders, local drafts, invoice history, receipt copies and manual retry | Full server draft management, cancellation and posted-document edits require web permissions. |
| Returns, ExchangeStatusPanel | sources and offline_sync/invoices. Eligible original Sales Invoices, partial quantities, credit or refund, linked exchange requests | Check original customer, currency, serials and remaining quantities. POS Invoice returns, unsupported orders, freebies and changed source lines require review. |
| InvoiceMiniReceipt, WhatsAppReceipt, BarcodePrinting | CashSale, system print, QZ Tray copies and offline receipt references | Verify physical paper, duplicate copies and printer failure. WhatsApp delivery, label designer and template library remain web workflows. |
| CashMovementView, PaymentReconciliation, ShiftOverview | RegisterDashboard shows local submitted and pending amounts, drafts and tender summaries. ERPNext builds official closing | Prepared dedicated registers support cash expense and deposit offline, with withdrawals included in device counts and replayed before closing. Other non-sale payment entries, cancellations and authoritative reports require ERPNext. |
| PurchaseManagementDialog, SupplierDialog, GiftCardsView | CashSale and cashMovement support supervisor cash issuance and top-ups offline on prepared dedicated registers | Use web for purchases and supplier management. Other registers require sync to see funding. |
| Offline cache and sync | Web IndexedDB and Windows encrypted SQLite use distinct hosts. Controller, checkout, replay, status and change processing are portable | Tray and startup are Windows-specific. Test physical mobile storage, lifecycle and printer adapters separately. |

## Accounting controls and evidence

- Native invoice recovery requires the original opening. A conflicting opening on either exchange leg stops replay before a claim. Ordinary web recovery retains its existing policy.
- Duplicate references are rejected in cashier reports and closing rows. The server scopes submitted parents by company, currency, opening, profile and cashier, checks register attribution, then compares each declared expected amount to opening float plus signed payment rows. Negative refunds reduce the total. Credit without a tender contributes zero. Cash handed back is excluded from the applied amount.
- New cashier report retries bind the declaration to a sorted document fingerprint. Earlier report digests remain readable. A cashier declaration checks listed documents only. It cannot prove that the device submitted every receipt or establish actual counted cash.
- Compare one web and one native example on different disposable openings for each enabled payment and tax combination. Match item quantities, stock UOM, price list rate, discounts, net, tax, grand total, rounding, paid, change and outstanding. Trace debit and credit by account, stock ledger quantity and value, return references, exchange settlement and closing differences. For POS Invoice mode include consolidation. Record exact differences and block rollout on unexplained variances.
- Repeat after a dropped acknowledgement, concurrent last-unit sale, competing coupon redemption, shift close during reconnect, offline restart, lock and upgrade. Confirm one posted document per request and no silent changes to pending stock or tender amounts. Test real ERPNext v15 and v16, actual printer and scanner, backup recovery, signing and supervised pilot per [release gates](WINDOWS_OFFLINE_RUNBOOK.md#release-gates).

## Reproduce the targeted checks

Use the repository root in PowerShell. Each scenario uses a disposable fixture database. Run each environment override in a fresh shell.

```powershell
python -m unittest posawesome.posawesome.api.test_terminal_cutover posawesome.posawesome.api.test_offline_sync_invoices posawesome.posawesome.api.test_device_shifts
npm --prefix frontend run test:unit -- desktopReplay terminalFeatures mobileHostContract
npm run build:pilot
npm run windows:verify
npm run test:sqlite-packaged
```

| Environment for node scripts/test-installed-pos.mjs reconnect | Additional checks |
|---|---|
| POS_FORCED_CLOSE=1 | Confirmed closed register, zero invoice posts, pending work retained and blocked after PIN unlock |
| POS_CART_ORDER=1 | Change discount modes, apply amount and clear it, verify newest item, row density and narrow screen |
| POS_BACKGROUND=tray and POS_OFFLINE_SHIFTS=1 | Background replay and ordered device shift lifecycle |
| POS_LEGACY_SHIFT=1 | Legacy exclusive opening and release |

## Posted Sales Invoice comparison

On an isolated test site use two fresh, matched, submitted Sales Invoices with distinct openings. Use the web invoice first. Both should have the same posting date, customer, profile, currency, price list and stock settings. Run as a System Manager from the bench directory, replacing the example site and invoice names.

```sh
bench --site test.local execute posawesome.posawesome.api.register_parity.check --kwargs '{"web_invoice":"WEB-TEST-1","native_invoice":"NATIVE-TEST-1"}'
```

The check reads saved invoice children, active GL and stock ledger rows. It returns section names requiring review. Exact decimal differences, missing stock when update stock is enabled, missing GL or unbalanced postings require investigation. Verify service-only invoices and valuation changes manually. A match covers only the compared fields and pair. Check POS Invoice consolidation, payment ledger, receipts, exchange adjustments and closing separately. This command never creates or changes financial records.
