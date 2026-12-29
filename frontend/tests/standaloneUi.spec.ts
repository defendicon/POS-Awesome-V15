import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

// The standalone (no-ERPNext) screens were redesigned around a shared
// design system in platform/standalone.css. These checks pin the
// user-facing contract the installed Windows tests drive by label and
// button name, so a future restyle cannot silently break those flows.
const read = (path: string) =>
	readFileSync(new URL("../src/" + path, import.meta.url), "utf8");

describe("standalone POS UI contract", () => {
	it("keeps the shell, navigation and auth labels", () => {
		// Nav labels live in the module registry; the panel renders them.
		const panel =
			read("platform/StandalonePanel.vue") + read("platform/modules.ts");
		for (const text of [
			"sa-shell",
			"sa-sidebar",
			"Billing",
			"Quotations",
			"Purchases",
			"Inventory",
			"Parties",
			"Reports",
			"Overview",
			"Shift",
			"Accounting",
			"ERPNext",
			"Settings",
			"Staff",
			// Login/setup must never render below the signed-in shell:
			// explicit condition, not a v-else captured by the palette.
			'v-if="!account || !state" class="sa-auth-wrap"',
			"Lock workspace",
			"Switch to ERPNext",
			"Unlock workspace",
			"Local user",
			"Local PIN",
			"Create local company",
			"Company name",
			"Admin name",
			"Back up standalone data",
			"Create portable backup",
			"Restore portable backup",
			"Recovery password",
			"Choose backup folder",
			"Choose backup file",
			"Add cashier",
			"Cashier name",
			// Settings customization sections + live receipt preview.
			"Store profile",
			"Tax ID (NTN)",
			"Receipt header",
			"Receipt footer",
			"Return policy",
			"Invoice prefix",
			"Paper width",
			"Auto-print",
			"Tax &amp; billing rules",
			"Default tax rate %",
			"Max cashier discount %",
			"Require open",
			"Payments &amp; defaults",
			"Currency symbol",
			"Appearance",
			"Accent colour",
			"Density",
			"Receipt preview",
			"Save settings",
			// Settings sub-tabs, receipt designs, modules, sample data.
			"Billing rules",
			"Loyalty/Promotions",
			"Backup & data",
			"Receipt design",
			"Add sample data",
			"Load demo data",
			"Erase store and start fresh",
			"Open data folder",
			"Data folder",
			"Ctrl+K",
		]) {
			expect(panel, text).toContain(text);
		}
	});

	it("keeps billing, inventory, shift and ERPNext labels", () => {
		const billing = read("platform/LocalBilling.vue");
		for (const text of [
			"Item, name or barcode",
			"Receipts ·",
			"Print receipt",
			"New sale",
			"Return items",
			"Review refund",
			"Confirm refund and restock",
			"Clear and reload",
			// Discount/tax/split are chip actions opening a panel, never
			// permanent fields under the cart items.
			"Add discount",
			"Apply discount",
			"Apply tax",
			"Split payment",
			"sa-action-chip",
			'aria-label="Quantity"',
			// Khata, hold and shortcuts.
			"Credit sale",
			"Save credit sale",
			"Balance due (udhaar)",
			"Outstanding (udhaar)",
			"Hold sale",
			"Held sales",
			"Search receipts by reference or customer",
			// Phase 3 billing actions.
			"Save quote",
			"Promotion",
			"Loyalty",
			"Admin PIN",
		]) {
			expect(billing, text).toContain(text);
		}

		const quotations = read("platform/LocalQuotations.vue");
		for (const text of [
			"Quotations",
			"Convert to sale",
			"Cancel quote",
			"Search quotations",
		]) {
			expect(quotations, text).toContain(text);
		}

		const records = read("platform/RegisterBook.vue");
		for (const text of [
			"Record type",
			"Save record",
			"Add purchase line",
			"Import Excel or CSV",
			"Confirm import",
			"Search list",
			'class="extra"',
			"Receive order",
		]) {
			expect(records, text).toContain(text);
		}

		const reports = read("platform/LocalReports.vue");
		for (const text of [
			"Profit & Loss",
			"Party balances",
			"Sales by item",
			"Download CSV",
			"WhatsApp reminder",
		]) {
			expect(reports, text).toContain(text);
		}

		const dashboard = read("platform/LocalDashboard.vue");
		for (const text of [
			"Today sales",
			"Receivables",
			"Payables",
			"Low stock",
			"Start billing",
		]) {
			expect(dashboard, text).toContain(text);
		}

		const accounting = read("platform/LocalAccounting.vue");
		for (const text of [
			"Chart of Accounts",
			"Day Book",
			"Ledger",
			"Trial Balance",
			"Balance Sheet",
			"Cash &amp; Bank",
			"Audit Log",
			"Journal voucher",
			"Save journal voucher",
			"Save account",
			"Download CSV",
		]) {
			expect(accounting, text).toContain(text);
		}

		const drawer = read("platform/LocalDrawer.vue");
		for (const text of [
			"Opening cash",
			"Counted cash",
			"Open shift",
			"Close shift",
		]) {
			expect(drawer, text).toContain(text);
		}

		const erp = read("platform/LocalERP.vue");
		for (const text of [
			"ERPNext site",
			"POS Profile",
			"Sign in and check profile",
			"Sync standalone records",
			"Reconcile accounting",
		]) {
			expect(erp, text).toContain(text);
		}
	});

	it("ships the shared design system with responsive and dark-theme tokens", () => {
		const css = read("platform/standalone.css");
		for (const token of [
			"--v-theme-surface",
			"--v-theme-primary",
			".sa-sidebar",
			".sa-product",
			".sa-cart",
			".sa-pay",
			"@media (max-width: 860px)",
			"prefers-reduced-motion",
			// Slip preview fits its container, never scrolls sideways.
			".sa-slip",
			"container-type: inline-size",
			"100cqw",
		]) {
			expect(css, token).toContain(token);
		}
		// Chrome 109 (the supported floor) has no color-mix.
		expect(css).not.toContain("color-mix(");
	});
});
