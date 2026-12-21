import { afterEach, describe, expect, it, vi } from "vitest";
import { paritySales, saleContext } from "./fixtures/posParity";
import { get_invoice_doc } from "../src/posapp/components/pos/invoice_utils/document";
import { prepareOfflinePrintDocument } from "../src/offline_print_template";
import { getInvoiceStockQuantity } from "../src/offline/stock";
import { captureOfflineInvoiceTime } from "../src/offline/invoiceTimestamp";

vi.mock("../src/offline/db", () => ({ memory: {}, persist: vi.fn() }));
vi.mock("../src/offline/cache", () => ({}));
vi.mock("../src/offline/index", () => ({
	isOffline: () => true,
	getTaxInclusiveSetting: () => false,
	getTaxTemplate: (name: string) => ({
		taxes: [
			{
				account_head: name,
				charge_type: "On Net Total",
				rate: name === "VAT 5" ? 5 : 10,
			},
		],
	}),
}));

describe("POS sale parity", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});
	it.each(paritySales)(
		"preserves $profile.name invoice and local receipt",
		({ profile, time, tender, change, expected }) => {
			vi.stubGlobal("frappe", {
				boot: { time_zone: { system: "Asia/Karachi" } },
			});
			vi.stubGlobal("flt", (value: unknown, precision = 2) =>
				Number(Number(value || 0).toFixed(precision)),
			);
			const doc = get_invoice_doc(saleContext(profile));
			captureOfflineInvoiceTime(doc, new Date(time));
			const line = {
				item_code: "TEST-BOX",
				qty: 2,
				uom: "Box",
				conversion_factor: 6,
				rate: 49.5,
				amount: 99,
				discount_percentage: 10,
				discount_amount: 5.5,
				price_list_rate: 55,
			};
			expect(doc).toMatchObject({
				...expected,
				doctype: "Sales Invoice",
				update_stock: 1,
				items: [line],
				total: 99,
			});
			expect(getInvoiceStockQuantity(doc.items[0])).toBe(12);
			doc.payments[0].amount = tender;
			doc.change_amount = change;
			doc._posa_offline_cashier_token = "test-only";
			const receipt = prepareOfflinePrintDocument(doc);
			expect(receipt).toMatchObject({
				...expected,
				items: [line],
				paid_amount: expected.rounded_total,
				change_amount: change,
			});
			expect(receipt).not.toHaveProperty("_posa_offline_cashier_token");
			expect(doc._posa_offline_cashier_token).toBe("test-only");
		},
	);
});
