// @vitest-environment jsdom

import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { defineComponent, h } from "vue";
import { expect, it, vi } from "vitest";
import PayHistoryDialog from "../src/posapp/components/pos_pay/PayHistoryDialog.vue";
import api from "../src/posapp/services/api";

vi.mock("../src/posapp/services/api", () => ({ default: { call: vi.fn() } }));

it("pages the selected party's history and prints only a submitted payment", async () => {
	const payment = {
		posting_date: "2026-12-08",
		payment_type: "Pay",
		mode_of_payment: "Bank Transfer",
		paid_amount: 45,
		received_amount: 40,
		paid_from_account_currency: "USD",
		paid_to_account_currency: "EUR",
	};
	vi.mocked(api.call)
		.mockResolvedValueOnce({
			has_more: true,
			journal_available: true,
			statement_scope: {
				company: "Co & Co",
				party_type: "Supplier",
				party: ["SUP-001"],
			},
			rows: [
				{
					...payment,
					name: "PAY/001",
					status: "Submitted",
					docstatus: 1,
				},
				{
					...payment,
					name: "PAY-002",
					status: "Cancelled",
					docstatus: 2,
				},
			],
		})
		.mockResolvedValueOnce({
			rows: [],
			has_more: false,
			journal_available: true,
		})
		.mockResolvedValueOnce({
			rows: [
				{
					name: "JE-001",
					posting_date: "2026-12-08",
					voucher_type: "Journal Entry",
					docstatus: 1,
				},
			],
			has_more: false,
			journal_available: true,
		});
	const printPayment = vi.fn();
	const content = (_: unknown, { slots }) => h("div", slots.default?.());
	const toggle = defineComponent({
		emits: ["update:modelValue"],
		setup(_, { slots }) {
			return () => h("div", slots.default?.());
		},
	});
	const wrapper = mount(PayHistoryDialog, {
		props: {
			party: "SUP-001",
			partyType: "Supplier",
			posProfile: "Main POS",
			printPayment,
		},
		global: {
			plugins: [createPinia()],
			components: {
				VDialog: content,
				VCard: content,
				VCardTitle: content,
				VCardText: content,
				VCardActions: content,
				VBtnToggle: toggle,
				VProgressLinear: content,
				VBtn: (_, { attrs, slots }) =>
					h("button", attrs, slots.default?.()),
				VTable: (_, { slots }) => h("table", slots.default?.()),
			},
		},
	});

	try {
		await flushPromises();
		expect(api.call).toHaveBeenLastCalledWith(
			"posawesome.posawesome.api.payment_entry.get_payment_history",
			{
				party: "SUP-001",
				party_type: "Supplier",
				pos_profile: "Main POS",
				payment_type: "",
				document_type: "Payment Entry",
				page: 0,
			},
			expect.objectContaining({ type: "GET" }),
		);
		expect(wrapper.get("tbody a").attributes("href")).toBe(
			"/app/payment-entry/PAY%2F001",
		);
		const statement = new URL(
			wrapper.get('button[href^="/app/query-report"]').attributes("href"),
			"https://example.test",
		);
		expect(statement.searchParams.get("company")).toBe("Co & Co");
		expect(JSON.parse(statement.searchParams.get("party")!)).toEqual([
			"SUP-001",
		]);
		expect(wrapper.get("tbody").text()).toContain("45 USD");
		expect(wrapper.get("tbody").text()).toContain("40 EUR");
		expect(wrapper.findAll("tbody button")).toHaveLength(1);
		await wrapper.get("tbody button").trigger("click");
		expect(printPayment).toHaveBeenCalledWith("PAY/001");

		const next = wrapper
			.findAll("button")
			.find((button) => button.text() === "Next");
		expect(next).toBeDefined();
		await next?.trigger("click");
		await flushPromises();
		expect(api.call).toHaveBeenLastCalledWith(
			"posawesome.posawesome.api.payment_entry.get_payment_history",
			expect.objectContaining({ page: 1 }),
			expect.objectContaining({ type: "GET" }),
		);
		wrapper
			.findAllComponents(toggle)[0]!
			.vm.$emit("update:modelValue", "Journal Entry");
		await flushPromises();
		expect(api.call).toHaveBeenLastCalledWith(
			"posawesome.posawesome.api.payment_entry.get_payment_history",
			expect.objectContaining({
				document_type: "Journal Entry",
				page: 0,
			}),
			expect.objectContaining({ type: "GET" }),
		);
		expect(wrapper.get("tbody a").attributes("href")).toBe(
			"/app/journal-entry/JE-001",
		);
		expect(wrapper.findAll("tbody button")).toHaveLength(0);
	} finally {
		wrapper.unmount();
	}
});
