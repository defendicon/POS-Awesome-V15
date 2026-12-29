# Standalone workspace in Windows pilot 0.35.0

This first milestone supports one local company per Windows app profile. It covers setup, staff access and settings. Standalone items, inventory, sales and transfer to ERPNext are future work. Use the existing ERPNext workspace for billing.

## Interface

The standalone workspace uses one shared, minimal design system (`frontend/src/platform/standalone.css`) across setup, unlock, billing, records, reports, shift, staff, settings and the ERPNext link panel. Signed-in screens share the deep-navy sidebar of the ERPNext-connected register, billing shows tappable product cards beside a cart panel whose Pay button stays on screen, and colours follow the light/dark theme. Discount, tax and split payment are chip actions that open a small panel (percentage/amount with quick values) and then appear as lines in the totals, instead of permanent form fields under the cart items. The redesign is presentation-only: local storage, billing maths, sync and every button/label name are unchanged.


## Professional POS + accounting features

Settings are grouped into Store profile (phone, address, tax ID/NTN), Receipt
(invoice prefix, 58/80 mm paper width, header, footer, return policy,
auto-print, customer/cashier visibility), Tax & billing rules (tax name such as
GST, default tax rate applied to every sale, maximum cashier discount percent,
require an open shift to bill), Payments & defaults (including an optional
currency symbol) and Appearance (accent colour and comfortable/compact
density, applied live). A live receipt preview updates while editing. Every
new setting is optional with a default, so older portable backups restore
unchanged; each sale snapshots the receipt profile so reprints match the
original.

The administrator overview is a dashboard: today sales/net, receivables,
payables, low-stock count, expenses this month, a 7-day sales chart, top items,
recent sales and alerts. Reports adds Profit & Loss (revenue excl.
tax, COGS at weighted-average purchase cost, expenses by account, net profit),
stock valuation with low-stock flags (item reorder level, else 5), customer and
supplier party balances with 0–30/31–60/61–90/90+ ageing, sales by item, a tax
summary (output tax less recorded purchase input tax) and expenses by
account. Each report downloads as CSV.

Khata (credit) accounting: the append-only **Payments** register records money
received from customers and paid to suppliers by payment method, moving drawer
expected cash and net payments. In Billing, selecting a named customer enables
**Credit sale**: part-payment (including zero) saves the balance due on the
receipt, the customer's outstanding and optional credit limit are shown and
enforced, and opening balances on customers/suppliers count from day one.
Items gain optional reorder level and brand; customers gain address. Billing
also supports hold/recall sales (kept on the device), receipt search, and
keyboard shortcuts F2 discount, F4 customer, F6 hold, F9 pay.

## Double-entry accounting

The administrator **Accounting** page derives a full double-entry journal by
replaying the local book; there is no stored journal and no migration, so
older backups gain accounting automatically. Sales post Dr Cash/Bank/Mobile
Wallet (JazzCash/Easypaisa/Raast methods) and Dr Accounts Receivable for the
udhaar balance, Dr Discount Allowed, Cr Sales and Cr Tax Payable, plus
Dr Cost of Goods Sold / Cr Inventory at weighted-average purchase cost.
Returns mirror this through Sales Returns. Purchases post Dr Inventory and
Dr Input Tax Receivable against Cr Accounts Payable, with the paid part
settled to Cash/Bank; khata Payments settle receivable/payable; Expenses
debit their named account (auto-added to the chart); opening stock and
stock adjustments value at average cost against Opening Balance Equity /
Stock Adjustment; customer, supplier and custom-account opening balances
post against Opening Balance Equity. Shift open/close is a drawer count,
not a posting.

Tabs: **Chart of Accounts** (seeded retail chart plus custom accounts added
on the page or via Accounting → Registers → Accounts; tap a row for its ledger), **Day
Book** (every posting, date-filtered, with a journal-voucher form for
drawings, capital, loans and corrections — contra/receipt/payment are
covered by Payments and Journals), **Ledger** (running Dr/Cr balance),
**Trial Balance**, **Profit & Loss** (from the journal, so manual journals
and stock adjustments are included and it can differ from the Reports
Reports by those entries), **Balance Sheet** (retained profit in equity;
Assets = Liabilities + Equity), **Cash & Bank** (daily closing balance per
cash/bank/wallet account) and **Audit Log** (who recorded what, latest
first, filterable by user, derived from the entries). Every tab downloads
as CSV. Journal vouchers are append-only and both accounts must exist in
the chart; correct mistakes with a reversing voucher.

Purchase input tax: the optional `tax` column on each Purchases line is the
tax amount **included in that line's total** (rate × quantity). Invoice
total, paid and outstanding are unchanged; the tax is claimed in the tax
report (net tax = output − input, negative means credit carried forward)
and excluded from inventory cost, since it is recoverable. Leave it blank
when the supplier charged no tax. ERPNext sync does not send Payments,
Accounts or Journals yet — the integration inbox would reject them — so
khata and manual journals stay local until server posting is added.

## Phase 3: labels, quotes, orders, cheques, promotions, loyalty

- **Barcode labels** (Inventory → Labels): select items and copies, choose
  38×25 mm, 50×30 mm or an A4 sheet grid (default from Settings →
  Loyalty/Promotions), optionally show the store name, and print. The
  barcode is the item barcode, or its code when none is set, encoded as
  Code 39 with a mod-43 checksum by a dependency-free encoder
  (`frontend/src/offline/terminal/code39.mjs`).
- **Quotations**: **Save quote** in Billing stores an estimate (customer,
  lines, discount, tax, total). Quotes never move stock, money or reports.
  Open quotes list under the catalog; **Convert to sale** loads the cart
  and marks the quote Converted, **Expire** closes it. Only the status can
  change after saving.
- **Purchase orders** (Purchases → Orders): multi-line orders grouped by
  supplier + reference; they do not move stock. **Receive order** creates
  the unpaid Purchases invoice and marks the order Received, adding stock.
  Only the status can change after saving.
- **Purchase returns** (Purchases → PurchaseReturns): append-only goods sent
  back to a supplier. Stock and the supplier payable both reduce, party
  balances show a Returns column, and accounting posts Dr Accounts
  Payable / Cr Inventory. Correct mistakes with a new purchase.
- **Cheque register** (Parties → Cheques): party, bank, cheque number,
  amount, due date and status Pending → Deposited → Cleared/Bounced.
  Amount and party lock after saving; status, due date and remarks can
  change. Cheques due within 7 days (or overdue) appear in dashboard
  alerts. Cheques are a register only — record the money itself in
  Payments when it clears.
- **Promotions** (Accounting → Registers → Promotions): percent or amount offers with an
  optional minimum subtotal and active Yes/No. Applying a promotion in
  Billing **replaces** the manual discount (they never stack).
- **Loyalty** (Settings → Loyalty/Promotions): when enabled, named
  customers earn points per 100 spent and can redeem points as a discount
  before tax at the configured point value. Earn/redeem are stored on the
  sale, balances are derived from sales/returns, and redemption posts
  through Discount Allowed so the journal always balances.
- **Billing extras**: category filter chips above the product grid,
  **Ctrl+K** search over items/customers/receipts/pages (arrow keys +
  Enter), and a **WhatsApp reminder** button on customer party balances
  (Roman Urdu template; local numbers starting with 0 are treated as
  Pakistani +92).
- **Sample data** (**Add sample data** on an empty overview, or
  **Load demo data** in Settings → Backup & data): one click seeds a
  realistic demo general store through the normal records/billing
  paths — 24 items with prices/barcodes, 8 customers, 5 suppliers,
  opening stock, purchases (paid/partial/unpaid, one with input tax),
  about two weeks of dated sales including udhaar, returns, expenses,
  khata payments, cheques, quotes, orders and promotions, plus the
  Phase 4 registers: a second warehouse with a transfer, batch/expiry
  lots (one expiring soon, one expired), employees with attendance, a
  fixed asset, budgets, a gift card, a delivery, a repair job, a
  rental item with an open contract and a recurring plan, all marked
  `DEMO-`. Existing records are never edited or deleted, and loading
  twice is refused while DEMO- records are present.
- **Erase store and start fresh** (Settings → Backup & data, admin
  only): uninstalling or deleting the app folder does not remove the
  store data in the Windows profile, so a reinstall shows the old
  profile. Erase requires typing the company name plus the admin PIN,
  then deletes the workspace, book and sync metadata and returns to
  setup. Create a portable backup first if the data may be needed.
- **Data folder and version** (Settings → Backup & data): the tab
  shows the running app version and the actual data folder, with an
  **Open data folder** button. On Windows the data lives in
  `%APPDATA%\pos-offline-pilot` (the package name, not the
  `POS Offline Pilot` display name) — deleting a
  `%APPDATA%\POS Offline Pilot` folder therefore changes nothing, and
  uninstalling or deleting the app folder leaves the data untouched,
  so a new build opens the old profile. The app is single-instance
  and can sit in the Windows tray: before replacing builds, exit the
  old app from the tray (**Exit POS**), otherwise launching the new
  build may only bring the old running window forward.
- **Staff permissions**: a cashier discount above the limit now asks for
  the **admin PIN** in the discount panel instead of a hard block; the PIN
  is verified server-side with the same lockout as unlock and re-verified
  on posting. **Cashiers can process refunds** is a setting (default off,
  admin-only as before).
- ERPNext sync does not send Quotes, Orders, PurchaseReturns, Cheques or
  Promotions yet, like Payments/Accounts/Journals.

## Phase 4A: bank reconciliation, export center, scheduled backup

- **Bank Reconciliation** (Accounting → Statements → **Bank
  Reconciliation**): paste or choose a bank statement CSV — date,
  description and amount columns are detected, separate debit/credit
  columns, DR/CR suffixes, bracketed negatives and day-first dates
  (`05/01/2026`, `07 Jan 2026`) are understood. Lines are stored as
  `BankStatement` records (signed amount: positive money in, negative
  money out; only status/match can change after import, like Cheques)
  and importing the same statement again skips lines already present.
  **Auto-match** suggests book entries from the derived journal for the
  chosen Cash & Bank account with the exact amount within 5 days;
  lines can also be matched manually to any unmatched book entry,
  unmatched, or ignored (bank charges). The tab shows book balance,
  statement balance, reconciled (matched) balance and the difference,
  plus book entries not yet on the statement. Matching never edits the
  book, and statement lines are not sent to ERPNext.
- **Export full book** (Settings → Backup & data): one click downloads
  an Excel workbook for the accountant — README, sales and sale lines,
  journal, trial balance, profit & loss, balance sheet, chart of
  accounts, customer/supplier balances with ageing, stock valuation,
  tax summary and one sheet per register exactly as recorded. Numbers
  stay numeric. The workbook is generated in the app with no new
  dependency (`frontend/src/offline/terminal/exportBook.mjs`).
- **Automatic backup & cloud copy** (Settings → Backup & data): choose
  a schedule (off/daily/weekly), how many automatic backups to keep,
  and a backup folder through the native picker. Point the folder at a
  OneDrive or Google Drive synced folder and scheduled backups become
  cloud copies — no cloud account is connected by the app itself. A due
  backup runs right after unlock (any user) without delaying sign-in;
  **Back up now to folder** forces one. Files are named
  `POS-auto-<date>-<time>-<id>.posabackup` (or `.backup`) and retention
  deletes older `POS-auto-*` files in that folder beyond the keep
  count, nothing else. Set a **backup password** (12+ characters) and
  each automatic backup is a portable backup restorable on another PC;
  the password is stored encrypted with the Windows profile key
  (safeStorage), never in settings and never inside a backup. Without
  a password the automatic backup is the encrypted database copy,
  readable only with this PC's profile key — useful against disk
  failure only if the profile survives, so a password is recommended
  for cloud copies. Last backup time, kind and file are shown in the
  tab. If the folder disappears (drive disconnected, folder moved) the
  backup fails with a message and the folder must be chosen again.

## Phase 4B: batch/expiry, serials, warehouses, branches, manufacturing

Everything in this slice is optional: rows without batch, serial,
warehouse or branch behave exactly as before (unbatched stock in the
**Main** warehouse, untagged branch), and total stock, billing maths
and receipts for non-batch items are unchanged. The derivation lives in
`frontend/src/offline/terminal/inventoryCore.mjs`; new registers are not
sent to ERPNext.

- **Batch/expiry**: optional `batch` + `expiry` (YYYY-MM-DD) on
  Purchases, Opening, Adjustments, Transfers and Production lines
  (behind a collapsible "Batch, serial, warehouse (optional)" section
  in the forms). Batch stock is derived per item + warehouse + batch +
  expiry. Sales spend lots **FEFO** (earliest expiry first, unbatched
  stock last) and record the allocation on the sale line; returns bring
  the original batches back. **Inventory → Batches** is the batch stock
  table (Expired / Expiring soon ≤30 days / OK); expired and
  expiring-soon lots also appear in the dashboard "Needs attention"
  alerts. Opening stock may be entered lot by lot (one opening per
  item + warehouse + batch).
- **Serial numbers**: set `serialTracked` = Yes on an item (optional
  `warrantyMonths`). Purchases/opening/production then require one
  comma-separated serial per base unit; serials are unique forever and
  duplicates are rejected. Billing asks for serial numbers on
  serial-tracked cart lines and validates each is in stock in the
  selling warehouse. **Inventory → Serials** is the register/lookup:
  status In stock / Sold / Returned to supplier / Adjusted out,
  warehouse, batch, customer, sale reference and warranty-until date
  (sale date + warranty months). Returns put serials back In stock.
- **Multi-warehouse + transfers**: **Inventory → Warehouses** registers
  extra locations (Main always exists). Purchases, opening, adjustments,
  purchase returns and production take an optional warehouse; Billing
  shows a warehouse selector when more than one exists (default from
  Settings → Billing rules → Default warehouse, else Main). Stock is
  spent only from the selling warehouse — another warehouse's stock
  cannot cover a sale. **Transfers** is an append-only voucher moving
  stock (batches FEFO and serials travel with the goods);
  **Inventory → WarehouseStock** shows stock by warehouse and always
  sums to the Inventory total.
- **Multi-branch**: **Inventory → Branches** registers branch codes;
  Settings → Billing rules → Default branch tags every sale (Billing
  can switch branch per sale), purchases carry an optional branch, and
  **Reports → Branches** splits sales/returns/tax/credit/purchases by
  branch, summing to the consolidated Summary. Scope is deliberately
  single-device: branches are reporting tags on one book, not separate
  branch books or multi-device consolidation.
- **Manufacturing/BOM**: **Inventory → BOMs** is the recipe register
  (finished item + output quantity + component lines as JSON, e.g.
  `[{"item":"FLOUR","unit":"Kg","quantity":"5"}]`; serial-tracked
  components are not supported). **Production** runs consume components
  FEFO from the chosen warehouse (validated against warehouse stock),
  produce finished stock (optional batch/expiry/serials) at rolled-up
  weighted-average component cost, so finished goods carry a real cost
  into stock valuation and COGS. Accounting posts Dr Inventory
  (finished) / Cr Inventory (components) — net zero, visible in the
  day book.


## Phase 4C: customer search, FBR/PRA, gift cards, installments, layaway, delivery

- **Customer search like POS Awesome**: Billing's customer select is
  now a typeahead — placeholder **Search customer**, type to search
  name/phone/code, dropdown rows show phone, outstanding khata
  balance and credit-limit hint, keyboard ↑/↓/Enter/Esc, clear back
  to Walk-in, **Add new customer** inline dialog (name/phone/address,
  auto-selected; cashiers can add at the till), edit selected
  customer, and **View customer invoices** (recent sales + balance).
  Quick add/edit goes through the billing op and cannot change the
  price list, credit limit, opening balance or tax ID — those stay
  admin-controlled in Parties. The selected customer still drives
  credit, price list and loyalty, and customer switching stays
  locked once the cart has items, as before.
- **FBR/PRA digital invoicing** (Settings → **Digital invoicing**):
  mode off/FBR/PRA, POS ID, sandbox/production, API token (stored
  only in the encrypted workspace settings — never printed on a
  receipt or exported in the full book), optional endpoint override,
  province, FBR sale type and sandbox scenario. Every sale made
  while a mode is on queues a `DigitalInvoices` row (Pending) with
  the authority payload — FBR Digital Invoicing format
  (`sellerNTNCNIC`, buyer, items with the optional `hsCode` from
  Inventory → Items, tax apportioned per line, `invoiceRefNo`; the
  sandbox `scenarioId` is included only outside production) or the
  PRA/PRAL IMS format (`POSID`, `USIN`, items with `PCTCode`). The
  receipt prints the mode, POS ID and a real QR code (in-house
  encoder, byte mode EC-M, `frontend/src/offline/terminal/qr.mjs`)
  encoding mode, invoice reference (authority number once
  submitted), seller NTN, date, total and tax. **Sales are never
  blocked**: submission is a separate queue action (Submit now /
  Retry submission / Submit all waiting) that POSTs the stored
  payload with the bearer token to the authority endpoint (FBR
  `gw.fbr.gov.pk/di_data/v1/di/postinvoicedata[_sb]`, PRA
  `ims.pral.com.pk/ims/{sandbox|production}/api/Live/PostData`, or
  the configured override, including a local PRA component) and
  records Submitted/Failed with attempts and the authority message.
  Without credentials or network it fails gracefully with a clear
  message and stays queued. Honest limits: the app cannot register
  the store — seller NTN/CNIC, POS ID and token come from FBR IRIS /
  the PRA portal after registration and sandbox scenario testing;
  HS codes, sale types, provinces and units must match the
  authority reference lists exactly (unmapped items send a
  `0000.0000` placeholder and will be rejected until mapped); buyer
  NTN/CNIC comes from the optional customer `taxId`. Verify current
  endpoints/fields against your onboarding pack before production.
- **Gift cards** (Operations → Gift Cards, Billing → Gift card chip):
  issue (code generated or typed, amount, method, optional customer
  and expiry) posts Dr Cash/Bank, Cr **Gift Card Liability** (seeded
  2110). Redeem in Billing as a payment component (balance check,
  partial redemption, blocked/expired/exhausted refused); balance is
  derived (issued − redeemed + restored), and a refund restores its
  share to the card. Only Active/Blocked status can change after
  issue. Summary and drawer count issue cash in and redemption as
  non-cash.
- **Installments (qist)** (Operations → Installments, also listed in
  Parties; Billing chip on a credit sale): a plan over one credit
  sale's udhaar balance with a generated weekly/monthly schedule
  (exact minor-unit split, last installment absorbs rounding, month
  ends clamp). Khata Payments carrying the plan reference allocate
  FIFO; paid/remaining/next-due/overdue are derived. Overdue plans
  alert on the dashboard and in Parties. The receivable already
  exists from the credit sale, so plans post no journal of their
  own; payments post as normal khata receipts.
- **Layaway** (Billing → Layaway chip, Operations → Layaway): hold a
  named customer's cart against a deposit (Dr Cash/Bank, Cr
  **Layaway Deposits**, seeded 2120; stock is reserved, not
  deducted). Complete loads the held lines back into Billing and the
  deposit applies as a payment component of the sale; any excess
  deposit becomes khata credit (or cash refund). Cancel (admin)
  refunds the deposit or converts it to khata credit. Deposit,
  applied and balance are derived from the sale/refund entries.
- **Delivery** (Operations → Delivery, Billing chip, or **Create
  delivery order** on a receipt): orders linked to a sale with
  customer, address, rider, charges and status
  Pending → Dispatched → Delivered/Cancelled. Charges collected with
  the order post Dr Cash/Bank, Cr **Delivery Income** (seeded 4020);
  cancelling reverses them. Pending/dispatched orders alert on the
  dashboard.
- The new **Operations** module (admin, toggleable in Settings →
  Modules) homes Gift Cards / Installments / Layaway / Delivery;
  Parties also lists Installments beside khata. New registers are
  not sent to ERPNext. Known edge: a layaway deposit refunded or a
  delivery charge reversed in a later shift than it was taken is
  correct in Summary/reports (resolution date) but the open drawer's
  expected cash only sees it when the original row was created after
  shift open.

## Phase 4D: advanced permissions, HR/payroll, fixed assets, budgets

- **Advanced permissions** (Staff → **Permissions** per cashier): a
  per-user matrix stored on the workspace user record — module access
  list, max discount % (blank follows Settings → Max cashier discount
  %), can refund (Store default follows **Cashiers can process
  refunds**, or explicit Yes/No), can edit prices, can view reports,
  can view accounting, can change settings, can erase, can export,
  can manage staff. The administrator always has full access and
  cannot be restricted, so a store cannot lock itself out. A cashier
  with no saved matrix keeps the old behaviour exactly (Billing +
  Quotations, store discount/refund settings); existing users need no
  migration. Enforcement is in the logic ops
  (`frontend/src/offline/terminal/permissions.mjs` +
  `standalone.mjs`): records saves check the kind's module (Prices
  also needs edit-prices), settings/erase/export/staff/shift check
  their flags, billing checks the Billing/Quotations module, and the
  per-user discount limit and refund flag are enforced when posting
  (above-limit discount still asks for the admin PIN). Reports needs
  both the Reports module and view-reports (likewise Accounting,
  Settings, Staff). A non-admin staff manager cannot edit their own
  matrix or reset the admin PIN. The full-book Excel export is gated
  in the renderer and by the records/export ops. ERPNext sync and
  sample data stay administrator-only.
- **HR / Payroll** (new **HR** module, toggleable in Settings →
  Modules): Employees register (code, name, phone, optional CNIC,
  designation, monthly salary, join date, Active/Inactive),
  Attendance (one row per employee + date: Present/Absent/Leave/Half;
  re-marking corrects it; Leave is paid), and a monthly payroll run
  previewing every active employee — salary − absent deduction
  (absent days × salary ÷ days in month, Half counts 0.5) + overtime
  + bonus = net, exact in minor units. Payslips are append-only
  `Payroll` records, one per employee + month, posting Dr **Salaries
  Expense** (seeded 5030) / Cr Cash, Bank or **Salaries Payable**
  (2130, method Payable — pay it later with a manual journal Dr
  Salaries Payable, Cr Cash/Bank). Each payslip has a printable
  payslip view. The dashboard alerts when payroll is due (previous
  month unpaid, or current month from the 25th) with the estimated
  net total.
- **Fixed assets & depreciation** (Accounting → **Assets**): register
  with purchase date, cost, salvage, life in months, GL account
  (default seeded **Fixed Assets** 1300) and paid-by method (Cash,
  Bank, Payable = on credit, Opening = owned before this book,
  posting against Opening Balance Equity). The monthly depreciation
  run posts straight-line charges from the purchase month —
  (cost − salvage) ÷ life, cumulative rounding so charges sum
  exactly — as append-only `Depreciation` records (Dr **Depreciation
  Expense** 5040, Cr **Accumulated Depreciation** 1310); a wrong
  amount or a second run for the same asset + month is refused, and
  cost/life/account lock once depreciation or a disposal exists. The
  book-value report shows cost, accumulated and book value per asset
  with its full schedule. Disposal (append-only) records proceeds;
  proceeds + accumulated depreciation clear the cost and the
  difference posts to **Gain/Loss on Asset Disposal** (4030/5050).
- **Budgets & targets**: Budgets register (Accounting → Registers →
  Budgets; one row per month + expense account, saving again
  updates) and a **Monthly sales target** in Settings → Billing rules
  (0 = off). Reports → **Budget vs Actual** compares each budget with
  journal actuals for the month (expenses, payroll, depreciation and
  manual journals all count), shows variance and % used, and tracks
  sales-target progress (net sales incl. tax after returns); the
  dashboard shows the same target as a progress bar. Budget rows and
  the HR/asset registers are not sent to ERPNext.

## Phase 4E: repair jobs, CRM, rentals, subscriptions, online-store files, statements

- **Service/repair jobs** (Operations → **Jobs**): job cards
  (customer, device/item, optional serial, issue, estimate, parts
  note) move Received → In Progress → Ready → Delivered/Cancelled.
  **Complete + invoice** appends a service sale for the charges in
  the same book write (Dr Cash/Bank or Accounts Receivable for
  khata credit, Cr seeded **Service Income** 4040) and locks the
  card against its invoice; a printable **Job slip** shows the
  ticket for the customer. Estimate/charges/parts are editable
  while repairing; customer/device/issue lock at creation.
- **CRM & campaigns** (Operations → **CRM**): customers gain
  optional **birthday/anniversary** (Parties → Customers). Segments
  are derived from sales and khata — top spenders, inactive 30d+,
  outstanding balance, new this month — never stored, so customers
  move between them as they buy and pay. Campaign templates are
  saved texts with `{name}`/`{store}`/`{balance}` placeholders;
  each segment row has a one-tap WhatsApp (`wa.me`) link carrying
  the filled message (store numbers with country code, e.g.
  92300…). Upcoming birthdays/anniversaries list in CRM and alert
  on the dashboard. There is no bulk-send API — sending stays
  one tap per customer, which keeps the shop's number safe.
- **Rental** (Operations → **Rental**): a hire catalogue (item,
  daily rate, deposit, units owned, live availability) and rental
  contracts (customer, quantity, start/due dates). The deposit
  received is a liability (seeded **Rental Deposits** 2140) until
  return; overdue contracts derive from the due date with late
  days billed at the daily rate, and the dashboard alerts on
  them. Return settles exactly — deposit + extra due = charges +
  refund — posting charges to seeded **Rental Income** 4050,
  refunding the deposit balance, and collecting any extra in
  cash/bank or on khata credit (receivable + party balance). A
  settled contract locks.
- **Subscriptions / recurring** (Operations → **Recurring**):
  weekly/monthly templates per customer, either description +
  fixed amount or stock-item lines priced from the customer's
  price list (stock deducted on generation). **Generate invoice**
  posts a khata credit sale for the due period (Dr Accounts
  Receivable, Cr Sales) and advances the next due date in the
  same write; a period can never be billed twice, and due/overdue
  subscriptions alert on the dashboard.
- **E-commerce file sync** (Operations → **Online store**):
  deliberately file-based — no live store API keys in the till.
  Export a **WooCommerce CSV**, **Shopify CSV**, **catalog JSON**
  or **stock sync CSV** (items, store price list, derived stock)
  and upload it to the shop; export orders from the shop as
  `order_id,customer,phone,sku,quantity,price` CSV and import
  them here — each order becomes a bank-paid sale (stock
  deducted, drawer never expects cash), buyers match by phone
  (new buyers become customers), and duplicate order IDs are
  skipped so re-importing a file is safe. An unknown SKU aborts
  the whole import.
- **Party statements** (Parties → Customers/Suppliers →
  **Statement**): opening balance, invoices, payments and a
  running balance with 0–30/31–60/61–90/90+ ageing, derived
  on-device. Share by **Print / PDF**, a WhatsApp text link, or
  an exported standalone **HTML file**. There is no hosted
  customer/supplier portal — the statement file/message is the
  portal substitute, and the UI says so.
- All Phase 4E registers (JobCards, Campaigns, RentalItems,
  Rentals, Recurring) and service/recurring sales are excluded
  from ERPNext sync; online-order sales sync as ordinary sales.
  New kinds map to the Operations module in the permission matrix
  (Campaigns also Parties); the default cashier keeps
  Billing + Quotations only.

## Phase 4F: subscription licensing + portal

- **Trial by default**: every store runs with all modules on until a
  subscription is activated, so existing users are unbroken. A trial
  banner says so; **Settings → Subscription** shows status, plan,
  customer, expiry (with days left), entitled modules, last verified
  time and the offline-grace countdown, plus the license server URL
  and activation key fields with **Activate / Refresh license /
  Deactivate** buttons.
- **Signed entitlements**: the portal signs a small token
  `{customer, plan, modules, expiry}` with an Ed25519 private key;
  the app embeds only the public key
  (`frontend/src/offline/terminal/license.mjs`) and the desktop host
  verifies the signature with platform crypto before the token is
  stored in whitelisted settings (the settings form cannot forge
  license fields — they are preserve-only, like the backup folder).
  The stored token is re-verified on every use, so a forged token in
  a restored backup never unlocks modules.
- **Gating like disabledModules**: non-entitled optional modules hide
  from the sidebar and their pages block. Overview, Billing and
  Settings are always on. Logic ops gate by kind → module (the
  permission matrix map): non-entitled register writes, quotes,
  gift-card/layaway/delivery/installment/job/recurring/online-import
  till actions and the drawer are refused with a subscription
  message, while sales, refunds and till customer saves are core and
  **billing is never blocked**. Reading the book stays open
  (dashboard is core; data is never held hostage).
- **Graceful offline**: activation/refresh is an HTTPS fetch from the
  renderer (like FBR); the app also re-verifies quietly after unlock
  when the last check is over a day old. Offline, a **14-day grace**
  from the last successful verification applies, with a countdown
  banner in the last week. After grace, expiry or revoke the store
  degrades to the core modules with a clear banner until it verifies
  again — no data loss, billing unaffected. Deactivate returns the
  PC to trial (e.g. moving the license to another PC). Licensing is
  entitlement management, not hard DRM: trial mode is full access.
- **Portal** (`portal/` in this repo): a dependency-free Node server
  (http + crypto + JSON file store) with an admin web UI — customers,
  plans, subscriptions with per-subscription module toggles, expiry,
  device limits, issue/list/revoke activation keys, reset devices —
  and the API the app calls: `POST /api/activate {key, deviceId}` and
  `POST /api/verify {key|token, deviceId}` returning a fresh signed
  token or `revoked`/`expired`. Admin login is a scrypt password hash
  from the environment; keys bind to devices (default 1). Keypair
  generation and deployment (VPS, domain, HTTPS reverse proxy, env
  vars, systemd) are documented in `portal/README.md`.
- **Honest external dependencies** (code done, needs the outside
  world): the portal must be **hosted** (VPS + domain + HTTPS) and a
  real keypair generated — the public key shipped in the repo is a
  placeholder whose private half was discarded, so paste your
  generated public key into `license.mjs` and rebuild before selling
  subscriptions. FBR/PRA needs the retailer's own registration,
  token and HS-code mapping. Scheduled cloud backup needs a
  OneDrive/Google Drive **synced folder** chosen by the user (no
  cloud account is connected by the app). E-commerce sync is
  **file-based** (CSV/JSON export-import, no live store API). There
  is **no hosted party portal** — party statements are print/PDF,
  WhatsApp or an HTML file. ERPNext-side posting for khata Payments,
  Accounts, Journals and the Phase 3/4 registers remains server work;
  local books are complete.

## Responsive layout, receipt designs, modules, settings tabs

The workspace is fluid: content uses the full window width, the product
grid gains columns on large screens, the cart scales with viewport
width/height (`clamp`/`dvh`) and Pay stays visible without page scroll on
desktop sizes; on tablet/mobile the layout stacks with an always-visible
pay bar. Verified at 1920×1080, 1440×900, 1280×720, 1024×768 and 390 px
with zero horizontal overflow.

Settings are organized into sub-tabs (Store profile, Tax, Receipt,
Billing rules, Payments, Appearance, Modules, Subscription,
Loyalty/Promotions, Digital invoicing, Backup & data) with one
**Save settings** for all tabs. The Receipt tab
has design picker cards — **classic, modern, compact, detailed, minimal**
— with a live preview, font size, optional logo text and an optional
Code 39 invoice barcode. The design is snapshotted on each sale so
reprints match; the `TOTAL <amount>` line format is unchanged.

The app is modular: `frontend/src/platform/modules.ts` is the registry
(id, label, icon, page, roles, order, optional, component) that drives
the sidebar and routing. Settings → **Modules** switches optional
modules off per store; Overview, Billing and Settings always stay on
and disabled pages are blocked. (A pre-split `records` toggle still
maps to the register modules it split into.)

Module map — every register has one home:

| Module | Contents |
| --- | --- |
| Overview | Dashboard KPIs, chart, alerts, sample data |
| Billing | Sales only; **Save quote** stays as an action |
| Quotations | Quotes list, convert to sale, expire/cancel |
| Purchases | Purchases, Orders, PurchaseReturns, Suppliers |
| Inventory | Items, Units, Prices, Opening, Adjustments, Inventory, Batches, Serials, Warehouses, WarehouseStock, Transfers, Branches, BOMs, Production, Ledger, Labels |
| Parties | Customers, Suppliers, Payments (khata), Cheques, Installments, party statements |
| Operations | Gift Cards, Installments, Layaway, Delivery, Jobs, CRM, Rental, Recurring, Online store |
| HR | Employees, Attendance, Payroll (payslips) |
| Reports | P&L, stock valuation, party balances, tax, CSV export |
| Accounting | Statements (chart/day book/ledger/trial/P&L/balance sheet/cash-bank/bank reconciliation/audit) + Assets (register/depreciation/book value/disposal) + Expenses, Accounts, Journals, Promotions, Budgets registers |
| Shift | Drawer open/close and history |
| ERPNext | Optional link, sync and reconciliation |
| Settings | Store, tax, receipt, billing rules, payments, appearance, modules, subscription, loyalty, digital invoicing, backup |
| Staff | Cashiers, PINs, enable/disable, per-user permission matrix | To add a module: build its component under
`frontend/src/platform/`, add one registry entry, add any record kinds
to `columns` in `records.mjs` (filtering them in `erpLink.mjs` if
ERPNext does not understand them), and add any settings to the whitelist
in `standalone.mjs` with defaults plus a Settings section.

Uninstall/installer polish (NSIS shortcuts and an uninstall entry in the
app folder) is deferred to finalization; testing builds remain the
ready-to-run zip.

## Module roadmap: what remains for a complete app

Done: Overview dashboard, Billing, Quotations, Purchases, Inventory,
Parties (khata), Reports, Accounting (double-entry), Shift, ERPNext
link, Settings customization, Staff, sample data, backup/restore,
bank reconciliation, full-book Excel export, scheduled backup with
cloud-folder copy (Phase 4A), batch/expiry FEFO, serial numbers,
multi-warehouse transfers, branch tags/report and manufacturing/BOM
(Phase 4B), customer typeahead, FBR/PRA digital invoicing queue + QR,
gift cards, installments/layaway and delivery (Phase 4C), advanced
permissions, HR/payroll, fixed assets/depreciation and
budgets/targets (Phase 4D), repair jobs, CRM/campaigns, rentals,
subscriptions, e-commerce file sync and party statements
(Phase 4E), subscription licensing with signed entitlements, offline
grace and the self-hosted portal (Phase 4F). The module map above is
complete: every module is done.

Remaining, in priority order for a proper retail accounting app:

**Must-have next**
1. ~~**Bank reconciliation**~~ — done in Phase 4A (statement CSV import, auto/manual matching, difference).
2. ~~**Batch/expiry tracking**~~ — done in Phase 4B (FEFO selling, batch stock table, expiry alerts).
3. ~~**FBR/PRA digital invoicing**~~ — done in Phase 4C (queue, QR on receipt, retry; store registration/token and HS-code mapping remain the retailer's).
4. ~~**Advanced permissions**~~ — done in Phase 4D (per-user module/flag matrix, enforced in the logic ops).
5. ~~**Backup scheduling + cloud copy**~~ — done in Phase 4A (daily/weekly to a chosen OneDrive/Google Drive folder, retention, portable with backup password).
6. ~~**Data export center**~~ — done in Phase 4A (full-book .xlsx in Settings → Backup & data).

**Nice-to-have**
7. ~~**HR/Payroll**~~ — done in Phase 4D (employees, attendance, monthly payroll run, payslips).
8. ~~**Fixed assets & depreciation**~~ — done in Phase 4D (register, straight-line monthly run, book value, disposal gain/loss).
9. ~~**Budgets & targets**~~ — done in Phase 4D (monthly expense budgets vs journal actuals, sales target progress).
10. ~~**Multi-warehouse & transfers**~~ — done in Phase 4B (warehouses register, transfer vouchers, stock by warehouse).
11. ~~**Gift cards & installments/layaway**~~ — done in Phase 4C.
12. ~~**Delivery management**~~ — done in Phase 4C (orders, rider, charges, status).
13. ~~**Service/repair jobs**~~ — done in Phase 4E (job cards, service invoice, job slip).
14. ~~**CRM & campaigns**~~ — done in Phase 4E (segments, saved templates, WhatsApp links, occasions).
15. ~~**E-commerce / online store sync**~~ — done in Phase 4E as file sync (WooCommerce/Shopify feeds, orders CSV import, stock export; no live API).
16. ~~**Multi-branch**~~ — branch tags + branch-wise report done in Phase 4B (single-device scope; separate branch books/consolidation across devices remain).
17. ~~**Manufacturing/BOM**~~ — done in Phase 4B (BOM register, production runs, cost rollup).
18. ~~**Rental, subscriptions**~~ — done in Phase 4E (deposit liability, late fees, recurring invoices).
19. ~~**Customer/supplier portal**~~ — statement substitute done in Phase 4E (print/PDF, WhatsApp, HTML file); a hosted portal still needs a hosted service.
20. ~~**Subscription licensing + vendor portal**~~ — done in Phase 4F (trial/full access by default, Ed25519-signed entitlements, 14-day offline grace, core-module degradation, `portal/` admin + activate/verify API); hosting it (VPS/domain/HTTPS) and generating the real keypair remain the vendor's step — see `portal/README.md`.

ERPNext-side posting for khata Payments, Accounts, Journals and the
Phase 3 registers also remains server work; local books are complete.

## Offline setup

1. Open the Windows pilot. If an ERPNext register is open, use **Lock terminal** to reach the sign-in screen.
2. Select **Use standalone POS**. Enter the company, defaults and administrator details. Choose a 6–12 digit PIN and select **Create local company**.
3. Review **Settings** for warehouse, price list, default customer, currency, precision, time zone, payment methods and negative stock policy. These defaults belong only to this local company.
4. In **Staff**, add a cashier. Use **Lock workspace** and sign in as the cashier to verify that only the overview is available. The administrator can disable or re-enable cashiers and reset PINs.
5. Restart offline. The workspace should require a PIN. Five incorrect PIN attempts pause that account for one minute, including across restarts.
6. To return to the existing sign-in screen, select **Lock workspace** and then **Switch to ERPNext**. Switching preserves both workspaces. It does not link companies or upload local records. A previously configured ERPNext background service can continue to sync its own register.

## Storage and recovery

The shared service in `frontend/src/offline/terminal/standalone.mjs` owns validation, roles and session checks. The Windows adapter in `desktop-pilot/standalone.cjs` stores a protected settings and staff record in `standalone.sqlite` under the app user data directory. Future hosts must provide protected storage, revision checks, IDs and PIN derivation and verification.

Keep the administrator PIN safe. There is no remote reset or portable restore in this pilot. Preserve the Windows user profile and app data. Copying the SQLite file alone to another PC may leave the protected record unreadable. If storage fails, keep the original files intact.

## Local records in Windows pilot 0.36.0

Sign in as administrator and open **Inventory** (or Purchases/Parties for their registers). Select a register, enter a row and use **Save record**. Search matches codes, names, barcodes and other displayed values. Clear the search to see the latest 100 matches. Edit existing master rows by their fixed keys. Changing currency, precision or warehouse is blocked once records exist.

Import a UTF-8 comma-separated CSV or the first sheet of an Excel .xlsx workbook. Use the headings below, including optional columns. Format codes, barcodes and phone numbers as text to preserve leading zeros. Use YYYY-MM-DD for dates. Review the first five rows and count before confirming. Files are limited to 2 MB, 10,000 rows and a 4 million character serialized request. Split larger files into smaller batches. Use trusted files only.

| Register | Headers |
| --- | --- |
| Items | code,name,category,unit,barcode,reorderLevel,brand |
| Suppliers | code,name,phone,openingBalance |
| Customers | code,name,phone,list,address,creditLimit,openingBalance,taxId,birthday,anniversary |
| Units | item,unit,factor,barcode |
| Prices | list,item,unit,rate |
| Purchases | reference,date,supplier,item,unit,quantity,rate,paid,method,tax |
| Expenses | reference,date,account,amount,method,remarks |
| Payments | reference,date,partyType,party,amount,method,remarks |
| Accounts | code,name,type,group,openingBalance |
| Journals | reference,date,debitAccount,creditAccount,amount,narration |
| Quotes | reference,date,customer,total,status,data |
| Orders | reference,date,supplier,item,unit,quantity,rate,status |
| PurchaseReturns | reference,date,supplier,item,unit,quantity,rate,reason |
| Cheques | reference,date,partyType,party,bank,chequeNumber,amount,dueDate,status,remarks |
| Promotions | code,name,type,value,minSubtotal,active |

Category, phone, barcode and remarks may be blank. A blank list uses the company default. Use item and supplier codes. Add alternate units before their prices or purchases. Each barcode is unique. Use the payment method names configured in Settings. Enter zero paid for a credit purchase. In 0.36 purchases record one item per supplier reference, showing total, outstanding and quantity received in base units. Expenses require a unique reference. Both registers are append-only. Use sample data while testing.

These are standalone records. They do not update ERPNext, shift balances, stock ledgers or accounting reports. Purchase orders, multi-line invoices, taxes, reversals and later settlement are outside this pilot. The Windows host stores the encrypted register in a separate SQLite table and rewrites the register on save. Large datasets need further performance testing. Mobile hosts must implement readBook and writeBook with atomic revision checks.

## Inventory and receipts in 0.37.0

Open **Records** as administrator. Inventory is local to the company warehouse. No ERPNext migration or re-import is required. Existing 0.36 purchase quantities count automatically. Do not include those receipts a second time in opening stock.

- **Opening** accepts one positive opening per item on or before the first movement. Skip items starting at zero. Import headers are `reference,date,item,unit,quantity`.
- **Purchases** accepts multiple lines with **Add purchase line**. Enter paid once. Imports use the previous headers and repeat supplier, reference, date, payment method and invoice-level paid amount on every line. Combine identical item/unit pairs before saving. Each line total rounds at company precision. Invoice total, payment and outstanding appear on the first saved line. A failed line rejects the entire batch.
- **Adjustments** accepts a unique reference, positive quantity, direction In or Out and reason. Import headers are `reference,date,item,unit,direction,quantity,reason`. Use compensating entries to correct stock. This does not reverse a purchase or its payment.
- **Inventory** includes zero balances. **Ledger** shows changes and per-item running balances, newest first. Both use base units, including fractional quantities to six decimal places. Each entry freezes the converted quantity. Opening precedes same-day movements, then posting order applies. All entered dates count immediately, including future dates. A backdated issue cannot cause a negative running balance unless negative stock is enabled.

These quantity reports derive from the encrypted local register. No separate balance migration is needed. This pilot does not provide stock valuation, transfers between warehouses, sales deductions or ERPNext posting.

## Standalone checkout in 0.38.0

Admins and cashiers can open **Billing**. Set up items, stock and prices under **Records** first. Choose the customer before adding items. Only priced units for the selected price list appear. Search by code, name or barcode. Enter on a barcode adds the matching unit. Use Remove to correct the cart. Leaving Billing discards the unsaved cart.

Discount is invoice-wide, in currency or percent. Tax is an additional percentage of the discounted subtotal. Both default to zero. Set the optional second payment amount and leave cash blank to tender the exact remainder. **Pay** records a local fully paid sale and deducts stock in one save. Cash given above the remainder is change. No external bank transaction is initiated.

Use **Receipts** for reprints. Cashiers see their own receipts and admins see all. Print through the system dialog or select a QZ Tray printer. Check history before retrying after interruptions. Standalone sales do not post to ERPNext or change the web POS register.

## Admin returns in 0.39.0

Open Billing → Receipts and select an original sale. Under **Return items**, enter quantities in the sold units and a reason. Review the refund before confirming. Confirmation adds stock back and creates a separate refund receipt. The original sale stays in history. Only administrators can confirm returns.

Refunds use saved amounts and base quantities. Cumulative rounding reconciles discounts, tax and split tender when the last units are returned. A refund records the original payment split locally. The operator must separately hand back cash or process external refunds. Only use this for stock suitable for return to inventory.

## Reports in 0.40.0

Administrators can open Records → Reports. Both dates are inclusive. Leave both empty for all dates. Refunds reduce sales, tax, discount and tender on the refund date. Purchase totals include unpaid amounts. Payment movements deduct only purchase payments and expenses. Net payments exclude change handed back. These figures describe activity, not profit or a live bank balance.

## Optional register shifts in 0.41.0

An admin opens **Shift** and enters the starting cash count. There is one drawer for the local register across all users and restarts. Posting order determines which sales, returns, purchases and expenses belong to the count. Refresh before closing. Count the actual cash, add notes for any discrepancy and close. History preserves expected and counted amounts separately. Opening and closing do not post to ERPNext. Billing outside shifts remains available and appears in reports only.

## Standalone backup in 0.42.0

An administrator can choose **Overview → Back up standalone data**. Wait for the verified path and size. The app creates a uniquely named SQLite snapshot beside standalone.sqlite and checks SQLite integrity and the stored revisions and encrypted contents of the workspace and company register. The copy includes local users, settings, records, receipts and shifts as of that save. Existing backups are retained. Each copy consumes additional disk space.

Keep the original Windows account, app profile and protected keys. This is a local recovery copy, not a portable export. It does not contain ERPNext register data. Preserve the original files if recovery is needed. This release does not replace a running database or provide a restore wizard.

## Moving to a new PC or reinstalling Windows in 0.43.0

1. Before reinstalling, open the working standalone company as administrator. Finish any unsaved cart. Stop taking transactions on the old copy when making the final backup.
2. In **Overview → Create portable backup**, enter a separate recovery password twice (12–256 characters). Choose a folder on a different drive, preferably removable storage. Wait for the verified path. Keep the .posabackup file off the old PC and the password separately. There is no password reset. Keep at least one original administrator PIN.
3. Install the same or a compatible version on the new PC. Select **Use standalone POS → Restore portable backup** before creating a company. Enter the recovery password and select your trusted file. Check the company, timestamp and record count before confirming.
4. Unlock with the original PIN. Compare the latest receipt, stock, staff and shift status before using the new register. Keep a backup. Avoid operating both copies independently.

The snapshot contains the standalone company workspace and entire saved local register, including staff, settings, all masters, purchases, spending, receipts, refunds, movements and shifts. Unsaved forms, ERPNext credentials, ERPNext outbox and system printer installations are outside this backup. No data is merged. Only an empty standalone store can be restored. The original .backup format still needs the original Windows profile. If Windows is already lost and there is no portable backup, this feature cannot recover the old protected file.

The Windows adapter uses a versioned file with scrypt and AES-256-GCM. Limit 256 MiB per file. Restore validates the file, re-protects both records with the destination profile and writes them in one SQLite transaction. The portable file is a point-in-time copy. Create a fresh copy after further activity.

## Optional ERPNext record sync in 0.44.0

Update POS Awesome on the target bench, run `bench --site <site> migrate` and restart the bench. This adds the System Manager read-only **POS Standalone Record** DocType. Start against a disposable site. No ERPNext account is required for local checkout.

1. In the standalone administrator workspace open **ERPNext**. Enter an HTTPS site origin and the exact POS Profile name. Sign in using a System Manager account. This connection uses an isolated session and does not require opening an ERPNext shift.
2. Check the destination company, warehouse, price list and currency. Enter the ERPNext default customer ID and map each configured payment method. Confirm before the first upload. The store is bound to that destination on the first attempt to prevent accidental delivery to a different company.
3. Choose **Sync standalone records**. A completed upload reports created, updated and unchanged records. For a failed upload, reconnect and retry. Locking the workspace ends the connection. Earlier acknowledged batches remain on the site.
4. In ERPNext inspect **POS Standalone Record** by source ID and record type. This is an integration inbox. A stored row is not an ERPNext accounting or stock posting. Do not import these rows into the ledger manually as well.

Each batch carries at most 100 business records plus the mapping. Master identities use source company UUID, type and local code or composite key. Transactions are immutable. A purchase carries all its lines under supplier and reference. The server enforces a unique source key, rejects conflicting transaction contents and checks profile binding. Staff include ID, name, role and enabled status, excluding PIN data. Only saved standalone data is copied. Keep only one working copy after restoring a backup.

### ERPNext master reconciliation

In Desk open a POS Standalone Record for Items, Customers, Suppliers or Staff. Use **Link existing** to select the exact Item, Customer, Supplier or Employee. Item base units must match. For a new Item, Customer or Supplier use **Create master** after checking the code, name, phone or barcode. Choose the ERPNext groups and territory. This creates a real master with the current user's normal ERPNext permissions. New customers default to Individual, suppliers to Company and items to stock items. Link an existing record for other types. Matching names or codes block automatic creation. A link is permanent through this screen and later uploads do not overwrite ERPNext master fields. Staff linking does not create an ERPNext login.

### Native invoice drafts

After linking the customer or supplier and items, open a Sale, Return or Purchases record and use **Create invoice draft**. This action inserts a real draft under normal ERPNext permissions. It never submits the draft. A retry reuses the stored link. Reconcile older ERPNext documents before creating drafts. Records created outside the connector may lack a matching source identifier.

Check company, warehouse, stock cutoff, tender, original returns, taxes and supplier payments before submission. Receipts use net cash after change. The original Sales Invoice must be linked and submitted before drafting a return. Use the mapped profile's tax rules. The server rejects detected differences instead of silently changing the source. Supplier payments need separate reconciliation. Opening stock, adjustments, shifts, price rows, alternate UOMs and expenses are staged only.

## Optional submission in 0.45.0

Update the server code and migrate before connecting. Test in a disposable company first. An ordinary sync stages only changed records, using a local content fingerprint and an acknowledged upload checkpoint. To post, review the cutoff and maps, link the masters in Desk, then explicitly select **Submit all unposted invoices, stock and expenses**. This includes earlier history, including records staged before this version. Do not enable it if the same transactions were entered manually without links.

The server locks one source record at a time. A linked submitted document is reused on retry. Cancelled documents require review. Sales and returns update stock on the invoice itself. Supplier payments use a separate Payment Entry for the paid amount. Company currency, the correct payment accounts, ERPNext UOMs and matching invoice totals are required. Expenses need the exact company expense account name. Stock movements require untracked items. Incoming stock needs a positive ERPNext valuation rate. Opening stock requires an empty item ledger for that warehouse.

A posting failure pauses the run. Check the displayed reference, reconcile the server data and retry. Already committed documents remain posted. Source keys protect retries of the same store, not independently created records in other systems.

## Linked incremental downloads in 0.46.0

After the server update and migration, sign in to the standalone ERPNext panel. Choose **Apply ERPNext changes** to receive linked Item, Customer and Supplier names and disabled flags, and active general selling prices in the mapped list and currency. Existing linked master names and prices take their ERPNext values when downloaded. Local edits upload to the integration inbox. They do not blindly change ERPNext masters.

Stock downloads require both download and submission switches. All pending local postings must succeed first. ERPNext Bin quantities for the mapped warehouse become the local balance through identifiable ERPNext adjustment rows. The uploader excludes these rows to avoid stock feedback. The client advances each download cursor only after validating every page and saving the SQLite change. If a response is lost, replaying the same balance cannot add it twice. Use one active installation per store UUID.

Select **Repeat every minute** and run once to start polling while the panel stays open and signed in. Leaving the panel or an error stops repetition. Reconnect and retry after resolving errors. The desktop still computes local fingerprints across saved records. The network carries changes, not the entire catalog, after the first checkpoint.

Scope is linked records only. Hard deletes, expiring offers, customer-specific prices, unknown units, unlinked ERPNext masters and external invoice history are outside this download. The change query targets MariaDB. Validate the integration in a disposable company before production, including the stock cutoff and account balances.

## Standalone background sync in 0.47.0

In **Standalone → ERPNext**, sign in, check the site and POS Profile and choose the posting and download options. Select **Keep syncing in the Windows tray** and run sync. Enabling the worker alone does not enable posting. A successful initial sync stores a separate Windows-protected ERPNext session. Background access is limited to this store, user, site, mapping and selected operations. It never unlocks the cashier.

Closing the ERPNext panel, locking the workspace or using the window X keeps the worker running. The installer starts the tray at Windows sign-in. Local saves trigger an early attempt. The idle interval is one minute. Connection errors retry with backoff. Use the tray's Sync now command to request an immediate check. An explicit **Exit POS and stop sync**, shutdown or forced termination stops work until next launch.

Review status in ERPNext. Reauthorize after session expiry or a mapping change. **Stop background sync and forget its session** removes only the standalone credential. Manual sync replaces the prior background authorization. Recheck the background option before syncing. Portable backups do not transfer this authorization to a different PC.

## Background recovery and history in 0.48.0

The tray checks the Windows network indication every five seconds and wakes both sync workers after an offline-to-online change. A reachable network does not guarantee that the ERPNext server is available, so failed requests also retry on a timer. Use **ERPNext → Sync now** for the saved background options or **Refresh status** to review the latest result. The previous 100 background attempts are stored locally with time, status and record counts. The log excludes transaction payloads and session credentials. It stays on the device when transferring a portable business backup. Session expiry requires a new sign-in. Verify the posting and download checkboxes before authorizing a new session.

## Accounting review in 0.49.0

Sign in to the linked profile and choose **Reconcile accounting**. The read-only comparison uses the saved local documents and checks their ERPNext copies and linked vouchers in groups of 50. It reports missing, draft, cancelled or changed documents and compares invoice totals, discount, tax, payments, supplier allocations, outstanding and expense account amounts. Later supplier payments may explain a changed outstanding. Review differences before taking action. This is a document comparison, not a complete general ledger audit or a scan for unrelated ERPNext transactions.

Billing indexes prices by item and UOM for the selected customer and scans exact barcodes before partial results. Background sync reuses completed upload hashes only for unchanged book revisions, staff and posting mode. Remote polling continues. Changed books are hashed in batches of 128.

### Linked posting recovery (0.51)

When ERPNext receives a retry for an already submitted invoice or expense, it checks the linked voucher and original supplier payment before acknowledging it. A later settlement may change outstanding. Review that difference in Reconcile accounting. For a missing, cancelled or inconsistent payment, inspect the original ERPNext voucher and allocation before retrying. The worker never creates a replacement for that linked payment. Locally acknowledged records are reviewed on demand, not polled on every heartbeat.

Opening the ERPNext panel with background sync enabled restores the saved posting and pull choices. Confirm those choices before syncing. Test a dropped response and a later supplier settlement on a staging company before rollout.

### Voucher reconciliation

Reconcile accounting reads active GL entries for linked submitted standalone sales, returns, purchases, supplier payments and expenses. It checks company, voucher, date, debit/credit balance, sales income, tenders and tax, payable party, payment and journal accounts. It requires GL Entry read permission. A legacy server reports document checks only. No repair, repost or cancellation occurs. Results cover the local book, not unrelated company vouchers or a company trial balance.

Stock audit checks linked local openings and adjustments against active Stock Ledger Entries for the mapped item, warehouse, date and signed quantity. For valued movements under perpetual inventory it also compares GL turnover with stock value. ERPNext-origin mirror adjustments are excluded. Older servers show an explicit exclusion.

Windows release verification requires a valid timestamped signature on both binaries with matching signer thumbprints. Set POS_SIGNER_THUMBPRINT in trusted release CI to pin the expected certificate. windows:verify writes a .sha256 sidecar for comparison after transfer. This checksum alone does not authenticate a publisher. Only distribute production packages after windows:release succeeds.

Invoice stock verification aggregates the local base quantities by mapped stock item and compares signed active Stock Ledger Entry totals for sales, returns and purchases. Services are excluded. Changed item mapping, classification or warehouse can require manual review.

### Company trial balance

After interactive sign-in, a local administrator can verify a company date range. This read-only action requires System Manager, Accounts Manager, GL read access and no ERPNext User Permission restrictions. It uses the profile company and company currency. All finance books and closing vouchers are included. Opening is the net before the first date per account. Entries within the inclusive period count as activity even when tagged opening. Cancelled entries are excluded. The same request flags vouchers with nonzero net through the cutoff, including prior periods, and shows up to 50. An empty ledger never passes. A balanced result cannot detect omitted or misclassified balanced transactions. Compare against the same date scope on staging before rollout.

Run npm run windows:preflight with Python 3 and frontend dependencies available. The signed release command runs these isolated accounting, mobile host and POS regression tests before building and signing. Desktop and packaged tests remain mandatory after signing. The isolated suite does not require ERPNext credentials.

### Fresh Windows profile protection

Setup and portable restore wait for Chromium to persist the protected Windows key in Local State before committing the first encrypted company. A fresh profile may take about 10 seconds. If protection stays unavailable the operation fails without committing the company. Preserve the whole profile and portable backups. This check does not reconstruct a previously lost key.

Run npm run test:installed-pos -- day against an isolated build. It creates a temporary company, imports 5,000 products and prices, posts local documents, terminates the test process immediately after a confirmed sale, restarts, rejects a stale retry and over-refund, then checks stock, drawer, backup and SQLite integrity. The temporary profile is removed afterwards.

### Large standalone stores (0.57)

Before upgrading, export a portable backup and keep its password separately. The Windows host still reads existing single-row encrypted books. For books at least 256 KiB it can separate the encrypted snapshot and the latest batch of up to 128 receipts or shift events. Both rows commit in one SQLite transaction and are checked during local backup. Catalog edits, remote merges and compaction write a complete book. An older executable cannot read an active split book. For downgrade, use a verified portable export with a compatible version on an empty profile. Never remove snapshot rows manually.

Billing only resolves the requested items at checkout and continues validating the entire stock ledger. The customer list and receipt history are paged in groups of 50. Search customers by code, name or phone without silently switching the selected account.

Set POS_SOAK_SECONDS=300 and run npm run test:installed-pos -- day for a five-minute offline load test in a disposable profile. Set POS_PILOT_EXE to a QA executable if testing an installation. It uses 10,000 products, 10,000 retail prices and 10,000 extra customers. The timer measures the sustained sale/refund loop. Samples report sale IPC round trips, including validation and persistence, and main-process resident memory. Setup and recovery run outside that interval. Use 28800 for an eight-hour run on a dedicated device with sufficient free disk space. No external postings or physical printing occur.
