// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { fixture } from "./fixtures/terminalSale";
import { checkout, createReplay } from "../src/offline/terminal/checkout";
import { mount, flushPromises } from "@vue/test-utils";
import CashSale from "../src/platform/CashSale.vue";

it("a mobile host can resume an interrupted sale, reprint and reconcile without a background timer", async () => {
	const { meta, catalog, cart, date } = fixture();
	Object.assign(meta, {
		opening: "S",
		user: "terminal",
		site: "https://example.invalid",
		pages: Object.fromEntries(Object.keys(catalog).map((k) => [k, 1])),
	});
	const disk: any = { cart, revision: 1, sales: [] };
	const now = () => date.getTime();
	function restart() {
		const read = () => ({
			...structuredClone(disk),
			change: (draft: any, id: string, sale: any) => {
				disk.cart = draft;
				disk.revision++;
				disk.sales.push({ ...sale, own: true, attempts: 0 });
			},
			claim: () => {
				disk.sales[0].attempts++;
				return true;
			},
			finish: (_: any, lease: string, journal: any) => {
				disk.sales[0].journal = journal;
			},
		});
		const run = (command: any) =>
			checkout({
				current: { id: "g", meta },
				access: { user: "U", token: "grant" },
				store: {
					register: read,
					page: (_: any, k: string) => ({ rows: catalog[k] }),
				},
				command,
				check: () => {},
				now,
			});
		return { run, read };
	}
	const quoted = await restart().run({ op: "read" });
	expect(quoted.total).toBe(158.4);
	await restart().run({
		op: "pay",
		date: quoted.date,
		generation: "g",
		revision: 1,
		id: "one",
		total: quoted.total,
		paid: quoted.total,
		mode: "Till",
	});
	const { run, read } = restart();
	const printReceipt = vi.fn();
	const wrapper = mount(CashSale, {
		attachTo: document.body,
		props: {
			currency: "PKR",
			host: {
				request: async (_, command) => ({ value: await run(command) }),
				onProgress: () => () => {},
				printReceipt,
			},
		},
	});
	try {
		await flushPromises();
		expect(wrapper.text()).toContain("Pending on this device");
		const preview = wrapper
			.findAll("button")
			.find((b) => b.text() === "Receipt")!;
		await preview.trigger("click");
		await flushPromises();
		const print = document.querySelector<HTMLButtonElement>(
			".sale-preview button",
		)!;
		print.click();
		expect(printReceipt.mock.calls[0][0].invoice.grand_total).toBe(158.4);
		expect(
			printReceipt.mock.calls[0][0].invoice._posa_offline_cashier_token,
		).toBeUndefined();
	} finally {
		wrapper.unmount();
	}
	const call = vi.fn(async (action: string) =>
		action === "probe"
			? {
					client_request_id: "one",
					user: "terminal",
					csrf_token: "token",
					missing: true,
				}
			: {
					client_request_id: "one",
					invoice: {
						doctype: "Sales Invoice",
						name: "SINV-1",
						docstatus: 1,
					},
				},
	);
	const resume = createReplay({
		read,
		call,
		meta,
		generation: "g",
		check: () => {},
		now,
		generate: () => "lease",
	});
	await resume("online_resume");
	await resume("online_resume");
	expect(call).toHaveBeenCalledTimes(2);
	const history = await run({ op: "history" });
	expect(history.submitted[0].erp).toBe("SINV-1");
	expect(history.tenders).toMatchObject([{ pending: 0, submitted: 158.4 }]);
});
