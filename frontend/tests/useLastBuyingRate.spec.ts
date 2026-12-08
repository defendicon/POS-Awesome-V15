import { expect, it, vi } from "vitest";
import { ref } from "vue";
import { useLastBuyingRate } from "../src/posapp/composables/pos/items/useLastBuyingRate";

it("does not expose an old purchase rate after changing the POS Profile", async () => {
	const profile = ref({ name: "Register A", company: "Company A" });
	const item = { item_code: "ITEM-1" };
	let resolveHistory!: (value: unknown) => void;
	const call = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { resolveHistory = resolve; }));
	vi.stubGlobal("frappe", { call });
	try {
		const history = useLastBuyingRate({
			pos_profile: profile,
			displayedItems: [item],
			show_last_buying_rate: true,
		});
		const request = history.fetchLastBuyingRates();
		profile.value = { name: "Register B", company: "Company B" };
		resolveHistory({ message: { "ITEM-1": { rate: 100 } } });
		await request;
		expect(history.getLastBuyingRate(item)).toBeNull();
		expect(call.mock.calls[0][0].args).toMatchObject({ pos_profile: "Register A", company: "Company A" });
	} finally {
		vi.unstubAllGlobals();
	}
});
