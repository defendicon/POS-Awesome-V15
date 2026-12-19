// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { saveItemsBulk, setManualOffline, initPromise } from "../src/offline/index";
import { useUIStore } from "../src/posapp/stores/uiStore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useInvoiceStore } from "../src/posapp/stores/invoiceStore";
import { useInvoiceOffers } from "../src/posapp/composables/pos/invoice/useInvoiceOffers";

const createCartItem = () => ({
	item_code: "dis-water",
	item_name: "DIS WATER",
	uom: "Nos",
	stock_uom: "Nos",
	conversion_factor: 1,
	qty: 25,
	rate: 20,
	price_list_rate: 20,
	base_rate: 20,
	base_price_list_rate: 20,
	discount_amount: 0,
	base_discount_amount: 0,
	discount_percentage: 0,
	posa_row_id: "row-dis-water",
	posa_offers: "[]",
});

describe("useInvoiceOffers", () => {
	beforeEach(() => {
		(window as any).__ = (text: string) => text;
		(window as any).frappe = {
			datetime: {
				nowdate: () => "2026-05-13",
			},
		};
		(globalThis as any).frappe = (window as any).frappe;
		(globalThis as any).flt = vi.fn((value: any, precision = 2) => {
			const numeric = Number.parseFloat(String(value));
			return Number.isFinite(numeric) ? Number(numeric.toFixed(precision)) : 0;
		});
		setActivePinia(createPinia());
	});

	it("adds a first-use gift from the scoped offline catalog", async () => {
		await initPromise;
		const invoice = useInvoiceStore();
		useUIStore().posProfile = { name: "Counter", warehouse: "Main" };
		await saveItemsBulk([{ item_code: "GIFT", stock_uom: "Nos", rate: 25 }], "Counter_Main");
		const offers = useInvoiceOffers();
		setManualOffline(true);
		try {
			offers.handleSetOffers([{
				name: "Water gift", row_id: "gift", offer: "Give Product",
				auto: 1, apply_on: "Item Code", item: "dis-water", min_qty: 25,
				give_item: "GIFT", given_qty: 1, discount_type: "Rate", rate: 0,
			}]);
			invoice.addItem(createCartItem());
			await offers.handelOffers();
			expect(invoice.items.find((item) => item.item_code === "GIFT")).toMatchObject({
				is_free_item: 1, rate: 0, qty: 1, stock_qty: 1,
			});
		} finally {
			offers.cancelScheduledOfferRefresh();
			setManualOffline(false);
		}
	});

	it("refreshes active sale totals when an item price offer changes the item rate", async () => {
		const invoiceStore = useInvoiceStore();
		const offers = useInvoiceOffers();
		invoiceStore.addItem(createCartItem());

		expect(invoiceStore.grossTotal).toBe(500);

		await offers.handleUpdateInvoiceOffers([
			{
				name: "DIS-WATER-QTY-25",
				row_id: "offer-dis-water",
				offer: "Item Price",
				apply_on: "Item Code",
				items: JSON.stringify(["row-dis-water"]),
				discount_type: "Rate",
				rate: 12.345,
				offer_applied: true,
			},
		]);

		expect(invoiceStore.items[0].rate).toBe(12.35);
		expect(invoiceStore.items[0].amount).toBe(308.75);
		expect(invoiceStore.grossTotal).toBe(308.75);
		expect((globalThis as any).flt).toHaveBeenCalled();
	});
});
