// @vitest-environment jsdom

import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { describe, expect, it, vi } from "vitest";
import WorkspaceHome from "../src/posapp/components/workspace/WorkspaceHome.vue";
import api from "../src/posapp/services/api";

vi.mock("../src/posapp/services/api", () => ({
	default: { call: vi.fn() },
}));

function mountHome() {
	return mount(WorkspaceHome, {
		global: {
			stubs: {
				WorkspaceSearch: true,
				WorkspaceDrafts: true,
			},
			components: {
				VProgressLinear: () => h("div"),
				VSelect: () => h("div"),
				VList: (_, { slots }) => h("div", slots.default?.()),
				VListItem: defineComponent({
					props: { href: String, title: String },
					setup(props) {
						return () => h("a", { href: props.href }, props.title);
					},
				}),
			},
		},
	});
}

describe("Workspace Home", () => {
	it("opens the permitted Desk list scoped to the available company", async () => {
		vi.mocked(api.call).mockResolvedValueOnce({
			companies: ["Test & Co"],
			default_company: null,
			inventory_available: false,
			party_types: [],
			purchase_types: [],
			quick_create: [],
			destinations: [{ label: "Purchase Order", path: "/app/purchase-order" }],
		});
		vi.mocked(api.call).mockResolvedValueOnce({
			companies: [],
			default_company: null,
		});
		const wrapper = mountHome();
		await flushPromises();
		expect(wrapper.get('a[href^="/app/purchase-order?"]').attributes("href")).toBe("/app/purchase-order?company=Test+%26+Co");
		expect(wrapper.findAll('a[href]').map((link) => link.attributes("href")))
			.toEqual(["/app/purchase-order?company=Test+%26+Co"]);
		expect(api.call).toHaveBeenCalledWith(
			"posawesome.posawesome.api.workspace.get_workspace_context",
			{},
			{ type: "GET", freeze: false },
		);
		wrapper.unmount();
	});
});
