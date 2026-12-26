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
