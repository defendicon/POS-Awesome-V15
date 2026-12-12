# POS-08 customer credit summary

Open **Credit summary** next to the selected customer's balance on a POS Profile with **Show Customer Balance** enabled. The dialog fetches the current snapshot on demand. It closes and discards the snapshot when the customer, company, profile or connection changes.

The server resolves the authorized POS Profile and company, checks customer read access and applies profile customer-group rules. Outstanding and overdue are permission-filtered submitted Sales Invoice balances in their party account currencies. The latest readable, submitted Receive Payment Entry shows its own currency. Available credit uses ERPNext's credit-limit and exposure functions in company currency for administrators and eligible Accounts Managers with access to the underlying documents. Other users see unavailable credit exposure.

The live v16 test uses the disposable POS-07 fixture. It opens the summary, creates a USD 11 credit sale and collects USD 1. It then checks USD 10 outstanding, no overdue invoice, and the USD 1 last payment. A separate live HTTP check confirmed company mismatch rejection. In a rolled-back ERPNext transaction, a USD 100 credit limit with zero exposure yielded USD 100 available credit. The backend unit suite verifies separate USD and EUR totals and withheld values when document permissions are missing. The frontend unit suite verifies offline behavior and stale-response rejection.

Run the live checkout check using the [POS-07 fixture settings](../pos-07/README.md).

## Earlier v16 compatibility

ERPNext 16.29 exposes `get_credit_limit` and lacks `get_credit_limit_settings`. The summary uses the settings helper when available and falls back to the earlier limit helper with open-order exposure included. A regression test covers both helper interfaces and an unconfigured limit. The 53 customer and payment-processing tests passed.

The local ERPNext 16.63 integration also ran the actual credit-limit function extracted from the ERPNext 16.29 release source with the newer settings helper removed from the module. A rolled-back USD 100 limit produced USD 100 available credit through the fallback. A full ERPNext 16.29 runtime was not installed for this check.

## Live foreign-currency and permission follow-up

In a rolled-back v16 integration transaction, a USD 30 invoice and a EUR 20 invoice at conversion rate 1.2 produced USD 54 outstanding in the customer's USD receivable account. Only the USD 30 invoice was overdue. ERPNext requires a consistent party account currency for the customer within one company. A Sales User without POS Profile read permission was rejected by the summary endpoint.
