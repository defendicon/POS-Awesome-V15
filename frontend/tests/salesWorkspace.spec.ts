// @vitest-environment jsdom

import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { expect, it, vi } from "vitest";
import SalesWorkspace from "../src/posapp/components/workspace/SalesWorkspace.vue";
import api from "../src/posapp/services/api";
import { printSalesReceipt } from "../src/posapp/services/salesReceiptPrint";
import { useUIStore } from "../src/posapp/stores/uiStore";

vi.mock("../src/posapp/services/api", () => ({
	default: { call: vi.fn() },
}));
vi.mock("../src/posapp/services/salesReceiptPrint", () => ({
	printSalesReceipt: vi.fn(),
}));

it("debounces invoice search and opens the selected server-provided preview", async () => {
	vi.useFakeTimers();
	const pinia = createPinia();
	const router = createRouter({
		history: createMemoryHistory(),
		routes: ["/sales", "/pos"].map((path) => ({
			path,
			component: { render: () => null },
		})),
	});
	await router.push("/sales");
	const openMappedDoc = vi.fn();
	vi.stubGlobal("frappe", { model: { open_mapped_doc: openMappedDoc } });
	useUIStore(pinia).setRegisterData({ pos_profile: { name: "Main POS" } });
	vi.mocked(api.call)
		.mockResolvedValueOnce({ rows: [], has_more: false })
		.mockResolvedValueOnce({
			has_more: false,
			receipt_profile: { name: "Main POS", print_format: "Receipt" },
			rows: [
				{
					name: "INV-001",
					customer_name: "Acme",
					posting_date: "2026-12-08",
					status: "Paid",
					grand_total: 250,
					outstanding_amount: 0,
					currency: "USD",
					items_count: 1,
					item_preview: [
						{ idx: 1, item_name: "Test item", qty: 2, uom: "Nos" },
					],
				},
			],
		});

	const wrapper = mount(SalesWorkspace, {
		global: {
			plugins: [pinia, router],
			components: {
				VBtn: (_, { slots, attrs }) =>
					h("button", attrs, slots.default?.()),
				VTextField: (_, { attrs }) =>
					h("input", {
						onInput: (event: Event) => {
							const update = attrs["onUpdate:modelValue"] as (
								value: string,
							) => void;
							update((event.target as HTMLInputElement).value);
						},
					}),
				VSelect: (_, { attrs }) =>
					h(
						"select",
						{
							onChange: (event: Event) => {
								const update = attrs["onUpdate:modelValue"] as (
									value: string,
								) => void;
								update(
									(event.target as HTMLSelectElement).value,
								);
							},
						},
						[
							h(
								"option",
								{ value: "Sales Invoice" },
								"Sales Invoice",
							),
							h(
								"option",
								{ value: "Pending Dispatch" },
								"Pending Dispatch",
							),
						],
					),
				VProgressLinear: () => h("div"),
				VTable: (_, { slots }) => h("table", slots.default?.()),
				VList: (_, { slots }) => h("div", slots.default?.()),
				VListItem: (_, { slots }) => h("div", slots.default?.()),
				VListItemTitle: (_, { slots }) => h("div", slots.default?.()),
				VListItemSubtitle: (_, { slots }) =>
					h("div", slots.default?.()),
			},
		},
	});

	try {
		await vi.advanceTimersByTimeAsync(0);
		await wrapper.get("input").setValue("Ac");
		await wrapper.get("input").setValue("Acme");
		await vi.advanceTimersByTimeAsync(249);
		expect(api.call).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		await nextTick();
		expect(api.call).toHaveBeenLastCalledWith(
			"posawesome.posawesome.api.submitted_invoice_edits.search_sales_workspace_invoices",
			{
				doctype: "Sales Invoice",
				pos_profile: "Main POS",
				search: "Acme",
				page: 0,
			},
			expect.objectContaining({ type: "GET" }),
		);
		await wrapper.get("tbody button").trigger("click");
		expect(wrapper.get("aside").text()).toContain("Test item");
		expect(wrapper.get("aside button[href]").attributes("href")).toBe(
			"/app/sales-invoice/INV-001",
		);
		await wrapper
			.get("aside")
			.findAll("button")
			.find((button) => button.text() === "Print receipt")!
			.trigger("click");
		expect(printSalesReceipt).toHaveBeenCalledWith({
			doctype: "Sales Invoice",
			name: "INV-001",
			profile: { name: "Main POS", print_format: "Receipt" },
		});

		vi.mocked(api.call).mockResolvedValueOnce({
			has_more: false,
			pos_profile: "Main POS",
			company: "Main Co",
			rows: [
				{
					name: "SO-001",
					customer_name: "Acme",
					transaction_date: "2026-12-08",
					status: "To Deliver",
					grand_total: 250,
					currency: "USD",
					workspace_actions: [
						"order_to_delivery_note",
						"order_to_invoice",
					],
				},
			],
		});
		await wrapper.get("select").setValue("Pending Dispatch");
		await vi.advanceTimersByTimeAsync(0);
		await nextTick();
		expect(api.call).toHaveBeenLastCalledWith(
			"posawesome.posawesome.api.commercial_flow.search_sales_workspace_documents",
			{
				source: "order",
				pending_dispatch: 1,
				pos_profile: "Main POS",
				search: "Acme",
				page: 0,
			},
			expect.objectContaining({ type: "GET" }),
		);
		expect(wrapper.find("aside").exists()).toBe(false);
		await wrapper.get("tbody button").trigger("click");
		expect(wrapper.get("aside button[href]").attributes("href")).toBe(
			"/app/sales-order/SO-001",
		);
		await wrapper
			.get("aside")
			.findAll("button")
			.find((button) => button.text() === "Draft Delivery Note")!
			.trigger("click");
		expect(openMappedDoc).toHaveBeenCalledWith({
			method: "posawesome.posawesome.api.commercial_flow.map_sales_workspace_document",
			source_name: "SO-001",
			args: { action: "order_to_delivery_note", pos_profile: "Main POS" },
		});
		await wrapper
			.get("aside")
			.findAll("button")
			.find((button) => button.text() === "Prepare invoice in POS")!
			.trigger("click");
		await vi.advanceTimersByTimeAsync(0);
		expect(router.currentRoute.value.path).toBe("/pos");
		expect(useUIStore(pinia).pendingSalesConversion).toEqual({
			action: "order_to_invoice",
			name: "SO-001",
			profile: "Main POS",
			company: "Main Co",
		});
	} finally {
		wrapper.unmount();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	}
});
