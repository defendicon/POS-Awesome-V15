import { expect, it, vi } from "vitest";
import { ref } from "vue";

vi.mock("../src/posapp/stores/itemsStore", () => ({ useItemsStore: () => ({}) }));
vi.mock("../src/posapp/format", () => ({ formatUtils: {} }));

import { usePurchaseOrder } from "../src/posapp/composables/pos/payments/usePurchaseOrder";

it("ignores supplier details returned after the supplier changes", async () => {
	let resolveOld!: (value: unknown) => void;
	const call = vi.fn()
		.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
		.mockResolvedValueOnce({ message: { buying_price_list: "Current List", default_currency: "USD" } });
	vi.stubGlobal("frappe", { call });
	try {
		const order = usePurchaseOrder({
			posProfile: ref({ name: "Register", company: "Company", currency: "USD" }),
			receiveNow: ref(false),
			formatFloat: Number,
		});
		order.supplier.value = "Old Supplier";
		const old = order.fetchSupplierInfo("Old Supplier");
		order.supplier.value = "Current Supplier";
		await order.fetchSupplierInfo("Current Supplier");
		resolveOld({ message: { buying_price_list: "Old List", default_currency: "EUR" } });

		expect(await old).toBeNull();
		expect(order.supplierPriceList.value).toBe("Current List");
		expect(order.supplierCurrency.value).toBe("USD");
	} finally {
		vi.unstubAllGlobals();
	}
});
