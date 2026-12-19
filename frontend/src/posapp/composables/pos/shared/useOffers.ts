import { ref } from "vue";
import { useUIStore } from "../../../stores/uiStore.js";
import { getCachedOffers, memoryInitPromise } from "../../../../offline/index";

export function useOffers() {
	const uiStore = useUIStore();
	const offers = ref<any[]>([]);
	const normalizeOfferRowId = (value: any) => String(value ?? "").trim();
	const normalizeOffers = (list: any[]) =>
		(Array.isArray(list) ? list : []).map((entry: any) => {
			const offer = { ...(entry || {}) };
			const rowId = normalizeOfferRowId(offer.row_id || offer.name);
			if (rowId) {
				offer.row_id = rowId;
			}
			return offer;
		});

	async function get_offers(profileName: string) {
		await memoryInitPromise;
		if (uiStore.posProfile?.name && uiStore.posProfile.name !== profileName) return;
		offers.value = normalizeOffers(getCachedOffers(profileName));
		uiStore.setOffers(offers.value);
		return offers.value;
	}

	return { offers, get_offers };
}
