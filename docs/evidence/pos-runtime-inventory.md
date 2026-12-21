# POS runtime inventory

Static baseline at `ceb1e615` for the three Task 1 git grep expressions. Line numbers refer to this revision. The first two searches exclude frontend/src/libs. Paths beginning with F/ are relative to frontend/src, P/ to posawesome/posawesome/api.

**Open gate.** Online network traces are absent. No disposable site or authenticated session was used. Capture boot, preparation, profile change, item and customer search, draft, payment, submission, reconciliation, print, reports and shift close on disposable v15 and v16 sites. Compare actual method, origin, response status and initiating flow against this list. Exclude credentials and personal data. Static matches alone cannot authorize a bridge or establish runtime parity.

## Ownership and boundaries

| Area | Browser path | Desktop check |
| --- | --- | --- |
| Startup | offline/db.ts constructs Dexie and persistence worker. posapp/workers/itemWorker.js opens the worker database. offline/cache.ts hydrates memory. | Select storage before imports. Watch for eager opens, global registration and worker URLs. |
| Catalog | offline/sync/resourceRunner.ts dispatches scoped resources. Adapters feed prices, rules, UOM, customer data, stock and payment currencies. | Retain profile, warehouse and company scope. Confirm server filters and stale data handling. |
| Sale | invoice_utils/document.ts builds from cart, price list, tax template and payment defaults. offline/invoices.ts and offline/stock.ts own pending sales and reservations. | Test atomic sale, reservation and recovery. posParity.spec.ts covers builder, time, stock quantity and receipt normalization only. Warehouse and group filtering, price resolution, stock mutation, template selection and hardware remain unverified by that fixture. |
| Replay | offline/writeQueue.ts, invoiceOutbox.ts and invoiceRecovery.ts manage attempts and reconciliation. | Preserve request IDs and reconcile unknown results before acknowledging. Test every mutation before cutover. |
| Output | offline_print_template.ts normalizes local receipts. QZ, browser printing and server print formats have distinct transports. | Verify actual output, original timestamps and amounts. Official reports and posted totals require server checks. |

## Runtime-selected calls

Method names below omit the posawesome.posawesome.api prefix. Generic wrappers in posapp/services/api.ts and callbacks in offline/sync/resourceRunner.ts pass method names supplied by callers.

- offline/cash_movements.ts prefers an explicit queued method, then cash_movement.service.create_cash_deposit or create_pos_expense according to movement type. Inspect legacy payloads before allowing replay.
- offline/invoiceOutbox.ts passes offline_sync.invoices.submit_invoice_outbox_entry to its transport.
- EmployeeSwitchDialog.vue switches between employees.save_cashier_pin and employees.verify_terminal_employee_pin.
- ImportSourceDialog.vue selects label_data_sources.get_sales_order_items, get_delivery_note_items or get_bom_items from the active tab.
- errorReporting.ts uses utilities.log_client_error through Frappe or the fetch fallback.

## Source matches

Each grep hit is indexed by line. This is lexical triage including comments, declarations and imports. R denotes apparent reads or references, M possible storage mutations, I initialization or global side effects, B browser or Desk integrations, S server or transport dependencies, U unresolved storage chains requiring inspection, Q queue mutations and request identity references. Categories may overlap across searches. Inspect multiline chains and aliases before deciding whether any operation is read-only.

| File | Classification and lines |
| --- | --- |
| `F/bootstrap/bootController.ts` | B 163, 165 <br> M 87, 95-96 <br> R 79 |
| `F/loader.ts` | B 16-17, 19, 22, 177, 252-253, 256, 339 <br> M 29, 289-292, 410 <br> R 325, 327, 332, 431 <br> S 89, 345-346, 353-354, 356, 399, 447 |
| `F/offline/bootstrapSnapshot.ts` | S 966 |
| `F/offline/cache.ts` | M 470, 552, 590, 643-644, 932, 939-941, 948, 955, 961, 1022, 1040, 1056, 1384, 1651, 1656, 1674, 1813 <br> R 13, 15, 17, 24-25, 31, 357, 465, 529, 549, 583, 725, 742, 791, 802, 825, 842, 927, 1009, 1381, 1397, 1429, 1629-1630, 1647, 1673, 1733, 1735, 1778-1779, 1802, 1812, 2253-2254, 2256-2258, 2262-2264, 2271-2272, 2274, 2276, 2283, 2303-2304 <br> U 348, 375, 377, 395, 424, 468-469, 550-551, 584-585, 726, 748, 792, 805, 861-862, 934-936, 950-952, 1277, 1383, 1803 |
| `F/offline/cash_movements.ts` | Q 6, 32 <br> S 90 |
| `F/offline/customers.ts` | M 305 <br> Q 10, 34 <br> R 171-172, 192-193 <br> S 94 <br> U 131, 175, 213 |
| `F/offline/db.ts` | I 51, 289, 296-306, 314, 898 <br> M 435, 715, 728, 736, 750, 755, 1047, 1272, 1371, 1381 <br> R 7-8, 18-19, 24, 26, 40, 50, 343, 430, 437, 492, 497, 503, 619, 622, 671, 745, 757, 765-766, 895, 1066-1067, 1097, 1104, 1271, 1331, 1348, 1368-1369, 1372, 1378-1379, 1436-1437, 1476-1477, 1489-1490, 1492, 1513, 1516, 1527-1528, 1542, 1555-1557, 1567, 1569, 1575-1576 <br> U 713, 726, 1074, 1350-1352, 1479, 1545-1547 |
| `F/offline/idempotency.ts` | Q 33-34, 36-37, 40, 50, 55 |
| `F/offline/index.ts` | R 9 |
| `F/offline/invoiceOutbox.ts` | M 117, 128, 188, 269, 355, 394, 437 <br> Q 97 <br> R 73, 76-77, 116, 127, 133, 135-136, 139, 164-165 <br> U 187, 268, 354, 392 |
| `F/offline/invoiceRecovery.ts` | M 121, 247 <br> Q 25 <br> S 222 <br> U 119-120, 244-245 |
| `F/offline/invoices.ts` | Q 16, 217, 224-225, 251, 288, 300, 331, 406, 424 <br> S 335, 401 |
| `F/offline/payments.ts` | Q 7, 44 <br> S 87 |
| `F/offline/repositories/CurrencyRateRepository.ts` | M 25, 40, 48 |
| `F/offline/repositories/ItemPriceRepository.ts` | M 48, 58, 66, 86 <br> U 44, 71 |
| `F/offline/repositories/PricingRuleRepository.ts` | M 14, 31 <br> U 62 |
| `F/offline/stock.ts` | S 17 |
| `F/offline/sync/syncState.ts` | M 47, 98 <br> R 27, 30 <br> U 88 |
| `F/offline/sync/types.ts` | R 84 |
| `F/offline/writeQueue.ts` | M 294, 356, 409, 440, 455, 497, 557, 654 <br> Q 195, 345, 395, 401, 688 <br> R 293, 301-302 <br> U 285-286, 355, 451, 496, 556, 652 |
| `F/offline_print_template.ts` | Q 234 <br> R 278 |
| `F/posapp/bus.ts` | R 18, 24 |
| `F/posapp/components/Navbar.vue` | M 1087 <br> R 301, 381, 383, 578, 580, 582-583, 587, 589, 636, 824-826, 832, 834, 1017-1018, 1079-1080, 1086 <br> S 655, 668, 770, 929 |
| `F/posapp/components/OfflineInvoices.vue` | R 333 |
| `F/posapp/components/navbar/AboutDialog.vue` | S 161 |
| `F/posapp/components/navbar/CacheUsageMeter.vue` | R 51, 54-55, 91-92, 106-107 |
| `F/posapp/components/navbar/NavbarAppBar.vue` | R 325-326, 329-330 |
| `F/posapp/components/navbar/NavbarCashierPinForm.vue` | S 235, 282 |
| `F/posapp/components/navbar/NavbarMenu.vue` | I 785, 816 <br> M 780 <br> R 405, 640-642, 644-645, 756, 759, 761-762, 784, 815 <br> S 805, 842 |
| `F/posapp/components/navbar/QzTrayDialog.vue` | R 301 <br> S 300 |
| `F/posapp/components/pos/Invoice.vue` | R 554, 927, 945 <br> S 926, 943, 1050, 1101 |
| `F/posapp/components/pos/Payments.vue` | B 1527, 1966 <br> R 434, 669, 1786, 1870, 2119 <br> S 1060, 1125, 1155, 1185, 1730, 1778, 1785, 1869 |
| `F/posapp/components/pos/cash/CashMovementForm.vue` | R 327 <br> S 326 |
| `F/posapp/components/pos/closing/PaymentReconciliation.vue` | R 26, 92 |
| `F/posapp/components/pos/customer/NewAddress.vue` | R 15, 25, 35 <br> S 98 |
| `F/posapp/components/pos/dialogs/customer/UpdateCustomer.vue` | B 520, 525, 530, 683, 694 <br> M 312 <br> R 31, 41, 51, 93, 112, 121, 137, 153, 166, 176, 311, 445-446, 737-738, 803-804 <br> S 456, 474, 491, 614, 669 |
| `F/posapp/components/pos/dialogs/purchase/SupplierDialog.vue` | B 111 <br> R 14, 22, 31, 38, 45, 52 <br> S 117 |
| `F/posapp/components/pos/employee/EmployeeSwitchDialog.vue` | R 368, 423 <br> S 523 |
| `F/posapp/components/pos/flows/InvoiceManagement.vue` | R 2747, 2943, 3331, 4058, 4114 <br> S 2531, 2746, 2796, 3004, 3233, 3271, 3330, 3733, 3847, 3905, 3951, 3964, 4113 |
| `F/posapp/components/pos/flows/Returns.vue` | R 47, 84, 95, 108, 119, 134, 148 <br> S 674, 732 |
| `F/posapp/components/pos/flows/SalesOrders.vue` | R 34 <br> S 252 |
| `F/posapp/components/pos/flows/WhatsAppReceipt.vue` | S 124, 161 |
| `F/posapp/components/pos/invoice/DeliveryCharges.vue` | R 78-79 |
| `F/posapp/components/pos/invoice/InvoiceCardLayout.vue` | M 231 <br> R 217 |
| `F/posapp/components/pos/invoice/InvoiceCustomerSection.vue` | R 16, 74 |
| `F/posapp/components/pos/invoice/InvoiceSummary.vue` | R 41, 66, 313, 342 |
| `F/posapp/components/pos/invoice/ItemSalesHistoryModal.vue` | R 839 <br> S 529, 584, 838 |
| `F/posapp/components/pos/invoice/ItemsTableExpandedRow.vue` | R 22, 35, 56, 86, 106, 129, 153, 168, 203, 216, 229, 244, 257, 268, 291, 313, 334, 347, 364 |
| `F/posapp/components/pos/invoice/MultiCurrencyRow.vue` | R 71-72 |
| `F/posapp/components/pos/invoice/PostingDateRow.vue` | S 219 |
| `F/posapp/components/pos/invoice/invoiceShortcuts.ts` | B 399 |
| `F/posapp/components/pos/invoice/invoiceWatchers.ts` | S 254 |
| `F/posapp/components/pos/invoice_utils/actions.ts` | R 170, 292 <br> S 173 |
| `F/posapp/components/pos/invoice_utils/customer.ts` | S 38 |
| `F/posapp/components/pos/invoice_utils/dialogs.ts` | S 415 |
| `F/posapp/components/pos/invoice_utils/document.ts` | Q 156 <br> R 42 |
| `F/posapp/components/pos/invoice_utils/item_updates.ts` | R 90 <br> S 93, 183, 357 |
| `F/posapp/components/pos/invoice_utils/loader.ts` | R 85, 92, 330 <br> S 110 |
| `F/posapp/components/pos/invoice_utils/pricing.ts` | S 754 |
| `F/posapp/components/pos/invoice_utils/server.ts` | B 79 <br> R 403 <br> S 180, 234, 402 |
| `F/posapp/components/pos/invoice_utils/stock.ts` | S 147 |
| `F/posapp/components/pos/invoice_utils/validation.ts` | R 60 <br> S 59 |
| `F/posapp/components/pos/items/CameraScanner.vue` | B 381-382, 396-397, 501, 503, 602-603, 632-633, 658-659 |
| `F/posapp/components/pos/items/ItemActionToolbar.vue` | R 10, 23, 73 |
| `F/posapp/components/pos/items/ItemHeader.vue` | R 26, 128 |
| `F/posapp/components/pos/items/ItemsSelector.vue` | R 499, 634, 870, 1994 |
| `F/posapp/components/pos/items/NewItemDialog.vue` | B 210, 228, 237 <br> R 18, 29, 41, 63, 75, 86 |
| `F/posapp/components/pos/items/Variants.vue` | S 314, 399, 411 |
| `F/posapp/components/pos/offers/PosCoupons.vue` | R 15 <br> S 149, 184 |
| `F/posapp/components/pos/offers/PosOffers.vue` | R 61 <br> S 142 |
| `F/posapp/components/pos/payments/InvoiceTotals.vue` | R 8, 21, 35, 65, 87, 102, 116, 130, 144, 172, 186 |
| `F/posapp/components/pos/payments/Mpesa-Payments.vue` | R 12, 21, 94 <br> S 150, 179 |
| `F/posapp/components/pos/payments/PaymentAdditionalInfo.vue` | R 26, 38, 95, 106, 161 |
| `F/posapp/components/pos/payments/PaymentCustomerCreditDetails.vue` | R 12, 25, 74 |
| `F/posapp/components/pos/payments/PaymentDialogs.vue` | R 24, 59, 111 |
| `F/posapp/components/pos/payments/PaymentMethods.vue` | R 15, 64, 78, 110, 200 |
| `F/posapp/components/pos/payments/PaymentOptions.vue` | R 10, 25, 35, 45, 55, 84, 99, 113, 118, 123, 125, 128-129, 133, 135, 140-141, 145, 243 |
| `F/posapp/components/pos/payments/PaymentPurchaseOrder.vue` | R 8, 29, 61 |
| `F/posapp/components/pos/payments/PaymentRedemption.vue` | R 10, 25, 47, 62, 132 |
| `F/posapp/components/pos/payments/PaymentSelectionFields.vue` | R 15, 36, 81 |
| `F/posapp/components/pos/payments/PaymentSummary.vue` | R 6, 13, 33, 67, 80, 85, 87, 90, 99, 116, 173, 194-196 |
| `F/posapp/components/pos/purchase/PurchaseDraftDialog.vue` | S 328, 345 |
| `F/posapp/components/pos/purchase/PurchaseHeader.vue` | R 11, 46, 67, 79 |
| `F/posapp/components/pos/purchase/PurchaseManagementDialog.vue` | S 504, 529, 597, 682 |
| `F/posapp/components/pos/purchase/PurchaseOrders.vue` | R 308, 326, 554 <br> S 289, 307, 325, 429, 539, 597 |
| `F/posapp/components/pos/purchase/PurchasePaymentDialog.vue` | R 19, 59, 114, 127 <br> S 454 |
| `F/posapp/components/pos/purchase/purchaseFormatting.js` | R 6 |
| `F/posapp/components/pos/shell/BarcodePrinting.vue` | B 1372 <br> S 1123, 1297 |
| `F/posapp/components/pos/shell/ImportSourceDialog.vue` | R 231 <br> S 147, 181 |
| `F/posapp/components/pos/shell/PayView.vue` | R 349-350, 422, 712, 977, 1050 <br> S 711, 838, 881, 901, 976, 1030, 1049 |
| `F/posapp/components/pos/shell/Pos.vue` | R 767 <br> S 999 |
| `F/posapp/components/pos/shell/TemplateLibrary.vue` | S 79, 98, 115 |
| `F/posapp/components/pos/shell/VerificationDialog.vue` | R 69, 173-174 <br> S 169, 203 |
| `F/posapp/components/pos/shift/OpeningDialog.vue` | B 298 <br> R 28, 43, 308 <br> S 242 |
| `F/posapp/components/pos/wallet/GiftCardsView.vue` | R 165 <br> S 226, 253, 286 |
| `F/posapp/components/pos_pay/PayTotalsSidebar.vue` | M 774, 1021, 1025 <br> R 776, 782, 837 |
| `F/posapp/components/ui/CustomizableButtonLayout.vue` | R 318 |
| `F/posapp/composables/core/useColumnOrder.ts` | M 51 <br> R 94 |
| `F/posapp/composables/core/useColumnWidths.ts` | M 59 <br> R 252 |
| `F/posapp/composables/core/useDatabaseStats.ts` | S 16 |
| `F/posapp/composables/core/useLastInvoicePrinting.ts` | R 74 |
| `F/posapp/composables/core/useNetwork.ts` | B 243 <br> M 42-43 <br> R 52, 55 <br> S 91, 270, 384, 404, 435-436, 460, 478-479 |
| `F/posapp/composables/core/useRtl.ts` | B 20-21, 23 |
| `F/posapp/composables/core/useServerStats.ts` | S 27 |
| `F/posapp/composables/core/useTheme.ts` | B 140 <br> M 115 <br> R 56, 72, 74, 139, 144-146 |
| `F/posapp/composables/core/workspaceCustomization.ts` | M 131, 139-140 <br> R 128 |
| `F/posapp/composables/pos/closing/useClosingShift.ts` | S 233 |
| `F/posapp/composables/pos/invoice/useCartRecovery.ts` | M 142, 248 <br> Q 42, 108, 184, 186 <br> R 63, 138-139, 193-194, 246 |
| `F/posapp/composables/pos/invoice/useInvoiceCurrency.ts` | R 48, 63, 230 <br> S 183, 394, 414 |
| `F/posapp/composables/pos/invoice/useInvoiceDetails.ts` | R 118-119, 130-131, 388 <br> S 181, 268 |
| `F/posapp/composables/pos/invoice/useInvoiceItems.ts` | M 194 <br> R 6, 179 <br> S 539 |
| `F/posapp/composables/pos/invoice/useInvoiceOffers.ts` | R 37, 57, 69 <br> S 1242 |
| `F/posapp/composables/pos/invoice/useInvoiceUI.ts` | M 127, 152 <br> R 8, 147 |
| `F/posapp/composables/pos/items/addition/useItemBatchSerial.ts` | B 28 |
| `F/posapp/composables/pos/items/addition/useItemCreation.ts` | S 252 |
| `F/posapp/composables/pos/items/store/useItemsSync.ts` | S 203, 357 |
| `F/posapp/composables/pos/items/useBarcodePrintOutput.ts` | B 837, 903, 1035-1036 <br> S 381 |
| `F/posapp/composables/pos/items/useBarcodePrintQueue.ts` | S 71, 294, 363 |
| `F/posapp/composables/pos/items/useBundles.ts` | S 13 |
| `F/posapp/composables/pos/items/useCartValidation.ts` | S 158 |
| `F/posapp/composables/pos/items/useItemAddition.ts` | R 1053 |
| `F/posapp/composables/pos/items/useItemDetailFetcher.ts` | S 143 |
| `F/posapp/composables/pos/items/useItemSearch.ts` | R 158 <br> S 157 |
| `F/posapp/composables/pos/items/useItemStorageSafety.ts` | B 62, 90 <br> I 122, 125 <br> R 61, 89 |
| `F/posapp/composables/pos/items/useItemsSelectorSettings.ts` | R 46, 140 <br> S 65 |
| `F/posapp/composables/pos/items/useLastBuyingRate.ts` | S 88 |
| `F/posapp/composables/pos/items/useLastInvoiceRate.ts` | S 103 |
| `F/posapp/composables/pos/items/useScaleBarcodeSettings.ts` | S 187, 231 |
| `F/posapp/composables/pos/items/useScanProcessor.ts` | B 410-411 <br> S 197, 443, 553, 615, 629 |
| `F/posapp/composables/pos/items/useScannerInput.ts` | B 110-111, 131-132, 156-157, 285-286 <br> S 252 |
| `F/posapp/composables/pos/items/useSelectorRowOrder.ts` | M 39 <br> R 17 |
| `F/posapp/composables/pos/items/useSerializationEngine.ts` | S 30 |
| `F/posapp/composables/pos/items/useSsccGenerator.ts` | S 29 |
| `F/posapp/composables/pos/payments/useChangeCurrencies.ts` | R 64 |
| `F/posapp/composables/pos/payments/usePaymentCurrencies.ts` | R 82 |
| `F/posapp/composables/pos/payments/usePaymentMethods.ts` | S 93, 379, 388, 401, 436 |
| `F/posapp/composables/pos/payments/usePaymentPrinting.ts` | R 112, 148 |
| `F/posapp/composables/pos/payments/usePaymentSharing.ts` | R 62 <br> S 61, 81 |
| `F/posapp/composables/pos/payments/usePaymentSubmission.ts` | B 227, 521, 1533 <br> Q 6, 1182-1183, 1253, 1268, 1322, 1359, 1376, 1609 <br> R 350 <br> S 171, 349 |
| `F/posapp/composables/pos/payments/usePosPayData.ts` | B 242, 246, 301, 305, 314 <br> S 82, 139, 207, 255, 352, 383 |
| `F/posapp/composables/pos/payments/usePosPaySubmission.ts` | B 107, 114, 123, 136, 201, 224, 263 <br> S 210 |
| `F/posapp/composables/pos/payments/usePurchaseOrder.ts` | R 249, 252 <br> S 75, 134, 190 |
| `F/posapp/composables/pos/shared/useCustomerDisplayPublisher.ts` | M 193 <br> R 192, 197-198 |
| `F/posapp/composables/pos/shared/useDiscounts.ts` | B 415 |
| `F/posapp/composables/pos/shared/usePosShift.ts` | R 133, 140 <br> S 113, 139 |
| `F/posapp/composables/pos/shared/useStockUtils.ts` | S 197 |
| `F/posapp/composables/runtime/useQueueMetrics.ts` | Q 22, 67 <br> R 6-7, 33, 44-45, 112-113 |
| `F/posapp/format.ts` | B 20-21, 23 <br> R 38, 43, 47-48, 222, 231, 535, 537 |
| `F/posapp/layouts/DefaultLayout.vue` | Q 130, 268 <br> R 961 <br> S 567, 570, 1317 |
| `F/posapp/plugins/vuetify.ts` | B 149-150 <br> R 46, 49 |
| `F/posapp/posapp.ts` | B 69, 198, 204, 220 <br> R 12, 61-63, 260, 298, 306, 378 |
| `F/posapp/services/api.ts` | R 460, 476 <br> S 397 |
| `F/posapp/services/authService.ts` | R 10-11 |
| `F/posapp/services/exchangeRateResolver.ts` | S 157 |
| `F/posapp/services/exportService.ts` | B 37-38, 97-98 |
| `F/posapp/services/itemService.ts` | R 261, 273 |
| `F/posapp/services/offlineReceiptPrint.ts` | Q 39, 41 |
| `F/posapp/services/qzTray.ts` | M 136, 138, 148, 150, 313, 315 <br> R 119, 127, 141, 153, 180, 304, 318, 614 <br> S 99, 188, 613 |
| `F/posapp/services/rawDocumentPrint.ts` | Q 181 <br> R 361 <br> S 360 |
| `F/posapp/services/safeRefresh.ts` | U 55-57 |
| `F/posapp/services/savedInterface.ts` | R 16 |
| `F/posapp/services/settingsPreferences.ts` | M 294 <br> R 140, 158, 172, 190, 249 |
| `F/posapp/services/verifyOfflineData.ts` | U 16, 26-28 |
| `F/posapp/stores/customersStore.ts` | M 71, 74 <br> R 59, 62, 67, 235-236 <br> S 390, 644, 800, 917 <br> U 477 |
| `F/posapp/stores/invoiceStore.ts` | R 261, 307, 309 |
| `F/posapp/stores/offlineSyncStore.ts` | R 11, 49-50, 89-90 |
| `F/posapp/stores/pricingRulesStore.ts` | S 309 |
| `F/posapp/stores/socketStore.ts` | B 10, 150-151 <br> S 5, 136, 139, 167, 200, 220, 242, 265 |
| `F/posapp/stores/syncStore.ts` | Q 4, 11, 24, 66 |
| `F/posapp/stores/updateStore.ts` | R 210, 223, 232, 239, 276, 313, 341, 366, 380-381, 392, 397, 409-410, 423, 501, 513 <br> S 431 |
| `F/posapp/utils/buildCacheReconciler.ts` | R 61, 64 |
| `F/posapp/utils/bundleVersionActivation.ts` | B 65-66, 70 <br> R 5, 9 |
| `F/posapp/utils/cartRecovery.ts` | M 195 <br> Q 173 <br> R 49, 62-63, 88-89, 102, 164-165 |
| `F/posapp/utils/chunkLoadRecovery.ts` | B 93-94, 96 <br> M 38, 138-141, 168-169, 179, 185, 197, 206-207 <br> R 35, 158, 166, 174, 183, 195 |
| `F/posapp/utils/columnPreference.ts` | R 7 |
| `F/posapp/utils/customerDisplay.ts` | M 103, 173 <br> R 51, 54, 95, 151 |
| `F/posapp/utils/documentSources.ts` | S 396, 435, 470 |
| `F/posapp/utils/draftInvoices.ts` | S 27, 49 |
| `F/posapp/utils/errorReporting.ts` | S 114, 127 |
| `F/posapp/utils/exchangeSessionStorage.ts` | R 34 |
| `F/posapp/utils/invoiceSharing.ts` | S 22 |
| `F/posapp/utils/itemSelectionDialog.ts` | B 129 |
| `F/posapp/utils/itemSelectorSettings.ts` | M 34 <br> R 13, 17, 30 |
| `F/posapp/utils/offlineCashier.ts` | M 24, 136, 140 <br> R 40, 104 |
| `F/posapp/utils/opencvWorkerManager.ts` | B 57 <br> I 57 |
| `F/posapp/utils/registerShortcuts.ts` | M 45 <br> R 30 |
| `F/posapp/utils/terminalEmployeeCache.ts` | R 41, 73 |
| `F/posapp/utils/whatsappReceipt.ts` | S 62 |
| `F/posapp/utils/workerUrl.ts` | B 3 |
| `F/posapp/workers/itemWorker.js` | B 127, 131 <br> I 133, 137-148, 156 <br> M 239, 244, 289, 295, 322 <br> R 2, 125, 128, 131, 134, 165, 168, 173, 255-256, 285-286, 309-310 <br> U 237 |
| `F/posapp/workers/opencvWorker.js` | B 60 |
| `F/sw-updater.ts` | B 4, 108, 171, 186, 204, 215, 229, 298, 407 <br> S 329 |
| `F/toConsole.ts` | S 5 |
| `F/utils/clearAllCaches.ts` | B 106, 167, 169, 171-172, 192, 196, 243, 257, 285 <br> M 11, 14, 31, 33, 71 <br> R 8, 13, 18, 22, 28, 36, 40, 46, 50, 52, 264, 268, 289, 292, 295 |
| `F/utils/pos_profile.ts` | I 104, 121 <br> R 32, 51, 96, 118 <br> S 31, 94, 116 |
| `F/utils/startupTrace.ts` | R 128 |
| `P/exchange.py` | Q 306-309, 311 |
| `P/idempotency.py` | Q 58, 69, 77, 86, 93, 121, 161, 171 |
| `P/invoice_processing/creation.py` | Q 931, 1983, 2027 |
| `P/invoice_processing/test_creation.py` | Q 1966, 2228, 2257, 2323, 2527, 2535, 2563, 2587, 2595, 2672, 2692, 2763, 2852 |
| `P/payment_processing/creation.py` | Q 173 |
| `P/payment_processing/processor.py` | Q 349 |
| `P/payment_processing/test_payment_processing.py` | Q 956, 1149, 1207, 1282, 1391 |
| `P/submitted_invoice_edits.py` | Q 521 |
| `P/test_offline_sync_invoices.py` | Q 56, 147, 157 |
| `P/test_submitted_invoice_shift_security.py` | Q 77 |

## API literals by caller

Static namespaces and method candidates include partial names and imports. The app API prefix is omitted.

| File | References |
| --- | --- |
| `F/loader.ts` | `utilities.get_pos_profile_tax_inclusive` |
| `F/offline/cash_movements.ts` | `cash_movement.service.create_cash_deposit`, `cash_movement.service.create_pos_expense` |
| `F/offline/customers.ts` | `customers.create_customer` |
| `F/offline/invoiceOutbox.ts` | `offline_sync.invoices.submit_invoice_outbox_entry` |
| `F/offline/invoiceRecovery.ts` | `offline_sync.invoices.reconcile_invoice_outbox_entry` |
| `F/offline/invoices.ts` | `offline_sync.invoices.submit_invoice_outbox_entry` |
| `F/offline/payments.ts` | `payment_entry.process_pos_payment` |
| `F/offline/stock.ts` | `items.get_items_details` |
| `F/offline/sync/resourceRunner.ts` | `offers.get_offers`, `offline_sync.bootstrap.sync_bootstrap_config`, `offline_sync.currencies.sync_currency_scope`, `offline_sync.customers.sync_customers`, `offline_sync.item_prices.sync_item_prices`, `offline_sync.items.sync_items`, `offline_sync.payment_methods.sync_payment_method_currencies`, `offline_sync.pricing_rules.sync_pricing_rules`, `offline_sync.stock.sync_stock` |
| `F/posapp/components/Navbar.vue` | `employees.get_terminal_employees`, `employees.get_terminal_state`, `employees.lock_terminal`, `settings.authorize_terminal_maintenance` |
| `F/posapp/components/navbar/AboutDialog.vue` | `utilities.get_app_info` |
| `F/posapp/components/navbar/NavbarCashierPinForm.vue` | `employees.get_cashier_pin_status`, `employees.save_cashier_pin` |
| `F/posapp/components/navbar/NavbarMenu.vue` | `utilities.get_current_user_language`, `utilities.set_current_user_language` |
| `F/posapp/components/navbar/QzTrayDialog.vue` | `frappe.client.set_value` |
| `F/posapp/components/pos/Invoice.vue` | `frappe.client.get_list`, `invoices.get_price_list_currency`, `offers.get_applicable_delivery_charges` |
| `F/posapp/components/pos/Payments.vue` | `customers.get_customer_info`, `frappe.client.get_value`, `gift_cards.check_gift_card_balance`, `gift_cards.issue_gift_card`, `gift_cards.top_up_gift_card`, `print_formats.get_print_formats` |
| `F/posapp/components/pos/cash/CashMovementView.vue` | `cash_movement.service.create_cash_deposit`, `cash_movement.service.create_pos_expense` |
| `F/posapp/components/pos/customer/NewAddress.vue` | `customers.make_address` |
| `F/posapp/components/pos/dialogs/customer/UpdateCustomer.vue` | `customers.create_customer`, `customers.find_duplicate_customers` |
| `F/posapp/components/pos/dialogs/purchase/SupplierDialog.vue` | `purchase_orders.create_supplier` |
| `F/posapp/components/pos/employee/EmployeeSwitchDialog.vue` | `employees.save_cashier_pin`, `employees.verify_terminal_employee_pin` |
| `F/posapp/components/pos/flows/InvoiceManagement.vue` | `frappe.client.get`, `frappe.client.get_list`, `invoice_pages.list_invoice_page`, `invoices.delete_invoice`, `invoices.get_invoice_for_return`, `invoices.get_submitted_invoice_for_edit`, `invoices.list_submitted_invoices`, `invoices.preview_submitted_invoice_edit`, `invoices.submit_submitted_invoice_edit`, `payments.repair_overpayment_change_allocations` |
| `F/posapp/components/pos/flows/Returns.vue` | `invoices.get_invoice_for_return`, `invoices.search_invoices_for_return` |
| `F/posapp/components/pos/flows/SalesOrders.vue` | `sales_orders.search_orders` |
| `F/posapp/components/pos/flows/WhatsAppReceipt.vue` | `whatsapp.receipt_options`, `whatsapp.send_receipt` |
| `F/posapp/components/pos/invoice/ItemSalesHistoryModal.vue` | `frappe.client.get`, `items.get_customer_last_sale_rate`, `items.get_item_sales_history` |
| `F/posapp/components/pos/invoice/PostingDateRow.vue` | `customers.get_customer_credit_summary` |
| `F/posapp/components/pos/invoice/invoiceWatchers.ts` | `invoices.get_price_list_currency` |
| `F/posapp/components/pos/invoice_utils/actions.ts` | `invoices.delete_invoice` |
| `F/posapp/components/pos/invoice_utils/customer.ts` | `customers.get_customer_info` |
| `F/posapp/components/pos/invoice_utils/dialogs.ts` | `items.update_price_list_rate` |
| `F/posapp/components/pos/invoice_utils/item_updates.ts` | `items.get_item_detail`, `items.get_items_details` |
| `F/posapp/components/pos/invoice_utils/loader.ts` | `customer.get_customer_balance` |
| `F/posapp/components/pos/invoice_utils/pricing.ts` | `pricing_rules.reconcile_line_prices` |
| `F/posapp/components/pos/invoice_utils/server.ts` | `frappe.client.get`, `invoices.update_invoice`, `invoices.update_invoice_from_order`, `quotations.update_quotation`, `sales_orders.update_sales_order` |
| `F/posapp/components/pos/invoice_utils/stock.ts` | `items.get_available_qty` |
| `F/posapp/components/pos/invoice_utils/validation.ts` | `frappe.client.get` |
| `F/posapp/components/pos/items/Variants.vue` | `items.get_item_detail`, `items.get_item_variants`, `utils.get_default_warehouse` |
| `F/posapp/components/pos/offers/PosCoupons.vue` | `offers.get_active_gift_coupons`, `offers.get_pos_coupon` |
| `F/posapp/components/pos/offers/PosOffers.vue` | `items.get_items` |
| `F/posapp/components/pos/payments/Mpesa-Payments.vue` | `m_pesa.get_mpesa_draft_payments`, `m_pesa.submit_mpesa_payment` |
| `F/posapp/components/pos/purchase/PurchaseDraftDialog.vue` | `purchase_orders.get_draft_purchase_order`, `purchase_orders.search_draft_purchase_orders` |
| `F/posapp/components/pos/purchase/PurchaseManagementDialog.vue` | `purchase_orders.get_purchase_management_order`, `purchase_orders.process_purchase_management_action`, `purchase_orders.search_purchase_management_orders` |
| `F/posapp/components/pos/purchase/PurchaseOrders.vue` | `frappe.client.get_list`, `purchase_orders.create_purchase_order`, `purchase_orders.get_buying_price_list`, `purchase_orders.search_suppliers` |
| `F/posapp/components/pos/purchase/PurchasePaymentDialog.vue` | `print_formats.get_print_formats` |
| `F/posapp/components/pos/shell/BarcodePrinting.vue` | `items.get_items_details`, `label_templates.save_label_template` |
| `F/posapp/components/pos/shell/ImportSourceDialog.vue` | `label_data_sources.`, `label_data_sources.search_label_source_documents` |
| `F/posapp/components/pos/shell/PayView.vue` | `frappe.client.get_list`, `frappe.client.get_value`, `payment_processing.utils.get_available_accounts_for_mop`, `payment_processing.utils.get_mode_of_payment_accounts`, `payment_processing.utils.get_party_account_info`, `purchase_orders.search_suppliers`, `shifts.check_opening_shift` |
| `F/posapp/components/pos/shell/Pos.vue` | `shifts.get_opening_layout` |
| `F/posapp/components/pos/shell/TemplateLibrary.vue` | `label_templates.delete_label_template`, `label_templates.get_label_template_detail`, `label_templates.get_label_templates` |
| `F/posapp/components/pos/shell/VerificationDialog.vue` | `barcode_print_log.get_print_logs`, `barcode_print_log.verify_barcode` |
| `F/posapp/components/pos/shift/OpeningDialog.vue` | `shifts.create_opening_voucher`, `shifts.get_opening_dialog_data` |
| `F/posapp/components/pos/wallet/GiftCardsView.vue` | `gift_cards.check_gift_card_balance`, `gift_cards.issue_gift_card`, `gift_cards.top_up_gift_card` |
| `F/posapp/composables/core/useDatabaseStats.ts` | `utilities.get_database_usage` |
| `F/posapp/composables/core/useServerStats.ts` | `utilities.get_server_usage` |
| `F/posapp/composables/pos/invoice/useInvoiceCurrency.ts` | `invoices.get_available_currencies`, `invoices.get_price_list_currency`, `selling_price_lists.get_pos_selling_price_lists` |
| `F/posapp/composables/pos/invoice/useInvoiceDetails.ts` | `customers.get_customer_addresses`, `utilities.get_sales_person_names` |
| `F/posapp/composables/pos/invoice/useInvoiceItems.ts` | `offers.get_applicable_delivery_charges` |
| `F/posapp/composables/pos/invoice/useInvoiceOffers.ts` | `items.get_items_details` |
| `F/posapp/composables/pos/items/addition/useItemCreation.ts` | `items.get_item_variants` |
| `F/posapp/composables/pos/items/store/useItemsSync.ts` | `items.get_delta_items`, `items.get_items` |
| `F/posapp/composables/pos/items/useBarcodePrintOutput.ts` | `barcode_print_log.batch_create_print_logs` |
| `F/posapp/composables/pos/items/useBarcodePrintQueue.ts` | `item_processing.price.get_price_for_uom`, `items.get_items_details`, `utils.get_warehouses` |
| `F/posapp/composables/pos/items/useBundles.ts` | `bundles.get_bundle_components` |
| `F/posapp/composables/pos/items/useCartValidation.ts` | `invoices.validate_cart_items` |
| `F/posapp/composables/pos/items/useItemDetailFetcher.ts` | `items.get_items_details` |
| `F/posapp/composables/pos/items/useItemSearch.ts` | `frappe.client.get_list` |
| `F/posapp/composables/pos/items/useLastBuyingRate.ts` | `purchase_orders.get_last_buying_rate` |
| `F/posapp/composables/pos/items/useLastInvoiceRate.ts` | `invoices.get_last_invoice_rates` |
| `F/posapp/composables/pos/items/useScaleBarcodeSettings.ts` | `items.build_scale_barcode`, `items.parse_scale_barcode` |
| `F/posapp/composables/pos/items/useScanProcessor.ts` | `items.get_item_detail`, `items.get_items`, `items.get_price_for_uom`, `items.parse_scale_barcode`, `items.search_serial_or_batch_or_barcode_number` |
| `F/posapp/composables/pos/items/useScannerInput.ts` | `items.parse_scale_barcode` |
| `F/posapp/composables/pos/items/useSerializationEngine.ts` | `label_data_sources.get_next_serial_numbers` |
| `F/posapp/composables/pos/items/useSsccGenerator.ts` | `sscc_api.get_next_sscc_serials` |
| `F/posapp/composables/pos/payments/usePaymentMethods.ts` | `invoices.update_invoice`, `m_pesa.get_mpesa_mode_of_payment`, `payments.create_payment_request` |
| `F/posapp/composables/pos/payments/usePaymentSharing.ts` | `frappe.client.get_list` |
| `F/posapp/composables/pos/payments/usePaymentSubmission.ts` | `frappe.client.get_value`, `invoices.validate_cart_items` |
| `F/posapp/composables/pos/payments/usePosPayData.ts` | `customers.get_customer_info`, `frappe.client.get_list`, `m_pesa.get_mpesa_draft_payments`, `payment_entry.auto_reconcile_customer_invoices`, `payment_entry.get_outstanding_invoices`, `payment_entry.get_unallocated_payments` |
| `F/posapp/composables/pos/payments/usePosPaySubmission.ts` | `payment_entry.process_pos_payment` |
| `F/posapp/composables/pos/payments/usePurchaseOrder.ts` | `items.get_price_for_uom`, `purchase_orders.get_supplier_info` |
| `F/posapp/composables/pos/payments/useRedemptionLogic.ts` | `payments.get_available_credit` |
| `F/posapp/composables/pos/shared/usePosShift.ts` | `frappe.client.get`, `shifts.check_opening_shift` |
| `F/posapp/composables/pos/shared/useStockUtils.ts` | `items.get_price_for_uom` |
| `F/posapp/layouts/DefaultLayout.vue` | `utilities.get_pos_profile_tax_inclusive` |
| `F/posapp/services/api.ts` | `frappe.client.get`, `frappe.client.set_value` |
| `F/posapp/services/cashMovementService.ts` | `cash_movement.service` |
| `F/posapp/services/dashboardService.ts` | `dashboard.get_dashboard_data` |
| `F/posapp/services/exchangeRateResolver.ts` | `invoices.resolve_exchange_rate` |
| `F/posapp/services/invoiceService.ts` | `exchange.get_item_exchange`, `exchange.submit_item_exchange`, `invoices.submit_invoice`, `quotations.submit_quotation`, `sales_orders.submit_sales_order` |
| `F/posapp/services/itemService.ts` | `frappe.client.get_list`, `frappe.client.insert`, `item_quick_edit.get_item_quick_edit`, `item_quick_edit.save_item_quick_edit`, `items.get_alternate_items`, `items.get_hot_items`, `items.get_item_brand`, `items.get_items`, `items.get_items_count`, `items.get_items_from_barcode`, `items.get_items_groups` |
| `F/posapp/services/qzTray.ts` | `qz.get_certificate`, `qz.get_certificate_download`, `qz.setup_qz_certificate`, `qz.sign_message`, `settings.get_terminal_printer` |
| `F/posapp/services/rawDocumentPrint.ts` | `frappe.client.get` |
| `F/posapp/services/settingsService.ts` | `settings.`, `settings.get_settings`, `settings.get_settings_context` |
| `F/posapp/stores/customersStore.ts` | `customers.get_customer_names`, `customers.get_customers_count`, `customers.search_customers` |
| `F/posapp/stores/itemsStore.ts` | `items.get_items` |
| `F/posapp/stores/pricingRulesStore.ts` | `pricing_rules.get_active_pricing_rules` |
| `F/posapp/stores/updateStore.ts` | `utilities.get_remote_update_info` |
| `F/posapp/utils/documentSources.ts` | `commercial_flow.commit_document_flow_action`, `commercial_flow.list_source_documents`, `commercial_flow.prepare_document_flow_action` |
| `F/posapp/utils/draftInvoices.ts` | `invoices.get_draft_invoice_doc`, `invoices.get_draft_invoices` |
| `F/posapp/utils/errorReporting.ts` | `utilities.log_client_error` |
| `F/utils/pos_profile.ts` | `frappe.client.get_value`, `utils.get_active_pos_profile` |
