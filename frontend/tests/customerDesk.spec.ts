// @vitest-environment jsdom
import { mount, flushPromises } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import CustomerDesk from "../src/platform/CustomerDesk.vue";

function desk(request: ReturnType<typeof vi.fn>, onCreated = vi.fn()) {
	return mount(CustomerDesk, {
		props: {
			onCreated,
			customer: "A",
			online: true,
			empty: true,
			host: { request, onProgress: () => () => {} },
		},
	});
}

it("drops late credit data after changing the sale customer", async () => {
	let finish!: (response: unknown) => void;
	const wrapper = desk(
		vi.fn(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		),
	);
	await wrapper.findAll("button")[1].trigger("click");
	await wrapper.setProps({ customer: "B" });
	finish({
		value: {
			customer: "A",
			summary: { company: "Private", outstanding: { PKR: 100 } },
			invoices: [],
		},
	});
	await flushPromises();
	expect(wrapper.text()).not.toContain("Private");
});

it("requests a catalog refresh only after ERPNext acknowledges creation", async () => {
	const request = vi
		.fn()
		.mockResolvedValueOnce({value:{count:0}})
		.mockResolvedValueOnce({
			value: { groups: ["Retail"], territories: ["Local"] },
		})
		.mockResolvedValueOnce({ error: "lost" })
		.mockResolvedValueOnce({ value: { name: "C-1" } });
	const refresh = vi.fn();
	const wrapper = desk(request, refresh);
	await wrapper.get("button").trigger("click");
	await flushPromises();
	await wrapper.get("form").trigger("submit");
	await flushPromises();
	expect(refresh).not.toHaveBeenCalled();
	expect(wrapper.text()).toContain("unconfirmed");
	await wrapper.get("form").trigger("submit");
	await flushPromises();
	expect(wrapper.text()).toContain("Created C-1");
	expect(refresh).toHaveBeenCalledTimes(1);
	await wrapper.setProps({ online: false });
	expect(wrapper.get("button").attributes("disabled")).toBeUndefined();
});
