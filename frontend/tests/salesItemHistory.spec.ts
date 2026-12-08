// @vitest-environment jsdom

import { flushPromises, mount } from "@vue/test-utils";
import { h } from "vue";
import { expect, it, vi } from "vitest";
import SalesItemHistory from "../src/posapp/components/workspace/SalesItemHistory.vue";
import api from "../src/posapp/services/api";

vi.mock("../src/posapp/services/api", () => ({ default: { call: vi.fn() } }));

it("requests only the selected profile's item history and links to the recorded invoice", async () => {
	vi.mocked(api.call).mockResolvedValue({
		has_more: false,
		rows: [
			{
				doctype: "POS Invoice",
				invoice: "POS/001",
				customer_name: "Test Buyer",
				posting_date: "2026-12-08",
				qty: 2,
				amount: 42,
				currency: "USD",
			},
		],
	});
	const content = (_, { slots }) => h("div", slots.default?.());
	const wrapper = mount(SalesItemHistory, {
		props: {
			itemCode: "ITEM-1",
			itemName: "Test Item",
			company: "Test Company",
			profileName: "Main POS",
			doctype: "POS Invoice",
		},
		global: {
			components: {
				VDialog: content,
				VCard: content,
				VCardTitle: content,
				VCardText: content,
				VCardActions: content,
				VBtn: content,
				VProgressLinear: content,
				VTable: (_, { slots }) => h("table", slots.default?.()),
			},
		},
	});
	await flushPromises();
	expect(api.call).toHaveBeenCalledWith(
		"posawesome.posawesome.api.items.get_item_sales_history",
		{
			item_code: "ITEM-1",
			company: "Test Company",
			pos_profile: "Main POS",
			profile_only: 1,
			doctype_filter: "POS Invoice",
			limit_start: 0,
			limit_page_length: 25,
		},
		expect.objectContaining({ signal: expect.any(AbortSignal) }),
	);
	expect(wrapper.get("tbody a").attributes("href")).toBe(
		"/app/pos-invoice/POS%2F001",
	);
	expect(wrapper.get("tbody").text()).toContain("42 USD");
	wrapper.unmount();
});
