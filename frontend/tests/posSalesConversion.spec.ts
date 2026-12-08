// @vitest-environment jsdom

import { expect, it, vi } from "vitest";
import {
	canPrepareSalesConversion,
	prepareSalesConversion,
} from "../src/posapp/components/pos/invoice_utils/salesConversion";
import api from "../src/posapp/services/api";

vi.mock("../src/posapp/services/api", () => ({ default: { call: vi.fn() } }));
const { offline } = vi.hoisted(() => ({ offline: vi.fn(() => false) }));
vi.mock("../src/offline/index", () => ({ isOffline: offline }));

it("requires a recovered empty cart and ignores a response after the cart changes", async () => {
	const draft = { prepared_doc: { items: [{ item_code: "ITEM-1" }] } };
	const context = {
		uiStore: {
			pendingSalesConversion: {
				action: "order_to_invoice" as const,
				name: "SO-1",
				profile: "POS",
				company: "Test Co",
			},
		},
		pos_profile: { name: "POS", company: "Test Co" },
		pos_opening_shift: { name: "OPEN-1" },
		currentCashier: { user: "test-cashier" },
		employeeStore: { isLocked: false },
		isOnline: true,
		cartRecoveryReady: false,
		items: [] as unknown[],
		invoiceStore: { metadata: { changeVersion: 1 } },
		handleLoadFlow: vi.fn(),
		toastStore: { show: vi.fn() },
		cartRecoveryBusy: false,
		cartRecoveryError: "",
		paymentVisible: false,
		exchangeSession: null,
		isReturnInvoice: false,
		salesConversionBusy: false,
	};
	const prepare = () => prepareSalesConversion(context);
	expect(canPrepareSalesConversion(context)).toBe(false);
	await prepare();
	expect(api.call).not.toHaveBeenCalled();

	context.cartRecoveryReady = true;
	offline.mockReturnValueOnce(true);
	await prepare();
	expect(api.call).not.toHaveBeenCalled();
	vi.mocked(api.call).mockImplementationOnce(async () => {
		context.items.push({ item_code: "CART-ITEM" });
		return draft;
	});
	await prepare();
	expect(context.handleLoadFlow).not.toHaveBeenCalled();
	expect(context.items).toHaveLength(1);

	context.items = [];
	vi.mocked(api.call).mockResolvedValueOnce(draft);
	await prepare();
	expect(context.handleLoadFlow).toHaveBeenCalledWith(draft);
	expect(context.uiStore.pendingSalesConversion).toBeNull();
});
