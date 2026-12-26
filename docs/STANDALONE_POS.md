# Standalone workspace in Windows pilot 0.35.0

This first milestone supports one local company per Windows app profile. It covers setup, staff access and settings. Standalone items, inventory, sales and transfer to ERPNext are future work. Use the existing ERPNext workspace for billing.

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

Sign in as administrator and open **Records**. Select a register, enter a row and use **Save record**. Search matches codes, names, barcodes and other displayed values. Clear the search to see the latest 100 matches. Edit existing master rows by their fixed keys. Changing currency, precision or warehouse is blocked once records exist.

Import a UTF-8 comma-separated CSV or the first sheet of an Excel .xlsx workbook. Use the headings below, including optional columns. Format codes, barcodes and phone numbers as text to preserve leading zeros. Use YYYY-MM-DD for dates. Review the first five rows and count before confirming. Files are limited to 2 MB, 10,000 rows and a 4 million character serialized request. Split larger files into smaller batches. Use trusted files only.

| Register | Headers |
| --- | --- |
| Items | code,name,category,unit,barcode |
| Suppliers | code,name,phone |
| Customers | code,name,phone,list |
| Units | item,unit,factor,barcode |
| Prices | list,item,unit,rate |
| Purchases | reference,date,supplier,item,unit,quantity,rate,paid,method |
| Expenses | reference,date,account,amount,method,remarks |

Category, phone, barcode and remarks may be blank. A blank list uses the company default. Use item and supplier codes. Add alternate units before their prices or purchases. Each barcode is unique. Use the payment method names configured in Settings. Enter zero paid for a credit purchase. Purchases record one item per supplier reference, showing total, outstanding and quantity received in base units. Expenses require a unique reference. Both registers are append-only. Use sample data while testing.

These are standalone records. They do not update ERPNext, shift balances, stock ledgers or accounting reports. Purchase orders, multi-line invoices, taxes, reversals and later settlement are outside this pilot. The Windows host stores the encrypted register in a separate SQLite table and rewrites the register on save. Large datasets need further performance testing. Mobile hosts must implement readBook and writeBook with atomic revision checks.
