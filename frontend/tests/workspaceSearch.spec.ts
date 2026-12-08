// @vitest-environment jsdom

import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { expect, it, vi } from "vitest";
import WorkspaceSearch from "../src/posapp/components/workspace/WorkspaceSearch.vue";
import api from "../src/posapp/services/api";

vi.mock("../src/posapp/services/api", () => ({ default: { call: vi.fn() } }));

it("queries only the final typed prefix and keeps command search local", async () => {
	vi.mocked(api.call).mockResolvedValue({ records: [] });
	const wrapper = mount(WorkspaceSearch, {
		props: { company: "Company A", commands: [{ key: "inventory", title: "Inventory" }], shortcut: "off" },
		global: {
			components: {
				VBtn: (_, { attrs, slots }) => h("button", attrs, slots.default?.()),
				VDialog: defineComponent({
					props: ["modelValue"],
					setup(props, { slots }) {
						return () => props.modelValue ? h("section", slots.default?.()) : null;
					},
				}),
				VTextField: defineComponent({
					emits: ["update:modelValue"],
					setup(_, { emit }) {
						return () => h("input", { onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value) });
					},
				}),
				VCard: (_, { slots }) => h("section", slots.default?.()),
				VCardText: (_, { slots }) => h("div", slots.default?.()),
				VList: (_, { slots }) => h("div", slots.default?.()),
				VListItem: (_, { attrs }) => h("div", String(attrs.title)),
				VSelect: () => h("div"),
				VProgressLinear: () => h("div"),
			},
		},
	});
	try {
		await wrapper.get("button").trigger("click");
		expect(wrapper.text()).toContain("Inventory");
		expect(api.call).not.toHaveBeenCalled();
		for (const prefix of ["P", "PO", "PO-", "PO-1"]) await wrapper.get("input").setValue(prefix);
		await new Promise((resolve) => setTimeout(resolve, 260));
		await flushPromises();
		expect(api.call).toHaveBeenCalledOnce();
		expect(api.call).toHaveBeenCalledWith(
			"posawesome.posawesome.api.workspace_search.search_records",
			{ company: "Company A", query: "PO-1" }, { type: "GET", freeze: false },
		);
	} finally {
		wrapper.unmount();
	}
});
