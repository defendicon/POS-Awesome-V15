// @vitest-environment jsdom

import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { h } from "vue";
import { expect, it, vi } from "vitest";
import { bus } from "../src/posapp/bus";
import WorkspaceDashboard from "../src/posapp/components/workspace/WorkspaceDashboard.vue";
import { fetchWorkspaceDashboard } from "../src/posapp/services/dashboardService";
import { useEmployeeStore } from "../src/posapp/stores/employeeStore";
import { useUIStore } from "../src/posapp/stores/uiStore";

vi.mock("../src/posapp/services/dashboardService", () => ({
	fetchWorkspaceDashboard: vi.fn(),
}));
vi.mock("../src/posapp/stores/syncStore", async () => {
	const { defineStore } = await import("pinia");
	return {
		useSyncStore: defineStore("sync", {
			state: () => ({ pendingInvoicesCount: 2 }),
		}),
	};
});

it("opens a scoped drill-down and clears operational data when supervisor access changes", async () => {
	const pinia = createPinia();
	useUIStore(pinia).setRegisterData({ pos_profile: { name: "Main POS" } });
	const employee = useEmployeeStore(pinia);
	employee.lockDialogOpen = false;
	employee.setCurrentCashier({
		user: "supervisor",
		is_supervisor: true,
		full_name: "Supervisor",
	});
	vi.mocked(fetchWorkspaceDashboard).mockResolvedValueOnce({
		enabled: true,
		company: "Company A",
		profile: "Main POS",
		currency: "USD",
		today: "2026-12-08",
		sales: { net_sales: 25 },
		sales_links: [
			{
				doctype: "Sales Invoice",
				filters: {
					company: "Company A",
					pos_profile: "Main POS",
					docstatus: 1,
					posting_date: "2026-12-08",
				},
			},
		],
		drafts: [],
		company_metrics: [],
		low_stock_threshold: 10,
		low_stock: null,
	});
	const offline = vi.fn();
	bus.on("open_offline_invoices", offline);
	const wrapper = mount(WorkspaceDashboard, {
		global: {
			plugins: [pinia],
			components: {
				VBtn: (_, { attrs, slots }) =>
					h(attrs.href ? "a" : "button", attrs, slots.default?.()),
				VProgressLinear: () => h("div"),
				VAlert: (_, { slots }) => h("div", slots.default?.()),
			},
		},
	});
	try {
		await flushPromises();
		const url = new URL(
			wrapper.get('a[href^="/app/sales-invoice"]').attributes("href"),
			"https://example.test",
		);
		expect(url.searchParams.get("company")).toBe("Company A");
		expect(url.searchParams.get("pos_profile")).toBe("Main POS");
		expect(JSON.parse(url.searchParams.get("docstatus")!)).toEqual([
			"=",
			1,
		]);
		expect(wrapper.text()).toContain("25 USD");
		const review = wrapper
			.findAll("button")
			.find((button) => button.text() === "Review offline invoices");
		await review?.trigger("click");
		expect(offline).toHaveBeenCalledOnce();

		employee.setCurrentCashier({
			user: "cashier",
			is_supervisor: false,
			full_name: "Cashier",
		});
		await flushPromises();
		expect(wrapper.find('a[href^="/app/sales-invoice"]').exists()).toBe(
			false,
		);
		expect(fetchWorkspaceDashboard).toHaveBeenCalledTimes(1);
	} finally {
		wrapper.unmount();
		bus.off("open_offline_invoices", offline);
	}
});
