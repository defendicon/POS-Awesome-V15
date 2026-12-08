// @vitest-environment jsdom

import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { expect, it, vi } from "vitest";
import RecoveryCenter from "../src/posapp/components/workspace/RecoveryCenter.vue";
import api from "../src/posapp/services/api";

vi.mock("../src/posapp/services/api", () => ({ default: { call: vi.fn() } }));

it("prefetches the next queue page and advances only after the follow-up is confirmed", async () => {
	const account = (name: string) => ({ name, customer_name: name, officer: "Officer", priority: "Normal" });
	let confirm: () => void = () => {};
	vi.mocked(api.call).mockImplementation(async (method, args) => {
		if (method.endsWith("list_accounts")) {
			return args?.start
				? { accounts: [account("Customer B")], next_start: null }
				: { accounts: [account("Customer A")], next_start: 1 };
		}
		if (method.endsWith("get_follow_up_outcomes")) return { Reminded: [] };
		if (method.endsWith("get_account_history")) return { follow_ups: [] };
		if (method.endsWith("get_customer_recovery_detail")) return null;
		if (method.endsWith("get_queue_page_metrics")) return { totals: [] };
		if (method.endsWith("record_follow_up")) return new Promise<void>((resolve) => { confirm = resolve; });
		return [];
	});
	const wrapper = mount(RecoveryCenter, {
		props: { companies: ["Company A"], defaultCompany: "Company A" },
		global: {
			stubs: { RecoveryReceipts: true, RecoveryReminder: true, RecoverySchedules: true },
			components: {
				VSelect: defineComponent({
					props: ["label"], emits: ["update:modelValue"],
					setup(props, { emit }) {
						return () => props.label === "Outcome"
							? h("button", { type: "button", onClick: () => emit("update:modelValue", "Reminded") }, "Outcome")
							: h("div");
					},
				}),
				VBtn: (_, { attrs, slots }) => h("button", { type: "button", ...attrs }, slots.default?.()),
				VList: (_, { slots }) => h("div", slots.default?.()),
				VListItem: (_, { attrs }) => h("button", { type: "button", ...attrs }, String(attrs.title)),
				VTextField: () => h("div"), VTextarea: () => h("div"), VProgressLinear: () => h("div"),
				VAlert: (_, { slots }) => h("div", slots.default?.()),
			},
		},
	});
	try {
		await new Promise((resolve) => setTimeout(resolve, 230));
		await flushPromises();
		await wrapper.findAll("button").find((button) => button.text() === "Customer A")!.trigger("click");
		await flushPromises();
		await wrapper.findAll("button").find((button) => button.text() === "Outcome")!.trigger("click");
		await flushPromises();
		await wrapper.findAll("button").find((button) => button.text() === "Save & Next")!.trigger("click");
		await flushPromises();
		expect(wrapper.get("h2").text()).toBe("Customer A");
		expect(vi.mocked(api.call).mock.calls.some(([method, args]) => method.endsWith("list_accounts") && args?.start === 1)).toBe(true);
		confirm();
		await flushPromises();
		expect(wrapper.get("h2").text()).toBe("Customer B");
	} finally {
		wrapper.unmount();
	}
});
