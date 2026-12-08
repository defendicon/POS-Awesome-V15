<template>
	<v-dialog :model-value="Boolean(item)" max-width="800" @update:model-value="(open) => !open && emit('close')">
		<v-card v-if="item">
			<v-card-title>{{ __("Compare Suppliers") }}</v-card-title>
			<v-card-subtitle>{{ item.item_name || item.item_code }}</v-card-subtitle>
			<v-card-text>
				<v-progress-linear v-if="loading" indeterminate />
				<v-alert v-else-if="error" type="error" variant="tonal" density="compact">{{ error }}</v-alert>
				<template v-else-if="rows.length">
					<p class="mb-2 text-body-2">
						{{ __("Latest invoiced rate per supplier, unit, and currency. Compare rates for the same unit and currency.") }}
					</p>
					<v-table density="compact">
						<thead>
							<tr>
								<th>{{ __("Supplier") }}</th>
								<th>{{ __("Unit") }}</th>
								<th class="text-right">{{ __("Rate") }}</th>
								<th>{{ __("Date") }}</th>
								<th>{{ __("Invoice") }}</th>
							</tr>
						</thead>
						<tbody>
							<tr v-for="row in rows" :key="JSON.stringify([row.supplier, row.uom, row.currency])">
								<td>{{ row.supplier }}</td>
								<td>{{ row.uom }}</td>
								<td class="text-right">{{ formatRate(row.rate) }} {{ row.currency }}</td>
								<td>{{ row.posting_date }}</td>
								<td><a :href="invoiceUrl(row.invoice)">{{ row.invoice }}</a></td>
							</tr>
						</tbody>
					</v-table>
				</template>
				<v-alert v-else type="info" variant="tonal" density="compact">
					{{ __("No purchase invoice rates are available for this item.") }}
				</v-alert>
			</v-card-text>
			<v-card-actions class="justify-end">
				<v-btn variant="text" @click="emit('close')">{{ __("Close") }}</v-btn>
			</v-card-actions>
		</v-card>
	</v-dialog>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import api from "../../../services/api";

type Rate = {
	supplier: string;
	uom: string;
	rate: number;
	currency: string;
	posting_date: string;
	invoice: string;
};

const props = defineProps<{ item: { item_code: string; item_name?: string } | null; profile?: string }>();
const emit = defineEmits<{ close: [] }>();
const __ = window.__ || ((text: string) => text);
const loading = ref(false);
const rows = ref<Rate[]>([]);
const error = ref("");
const rateFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 9 });

const formatRate = (rate: number) => rateFormatter.format(rate);
const invoiceUrl = (name: string) => `/app/purchase-invoice/${encodeURIComponent(name)}`;

watch(
	[() => props.item?.item_code, () => props.profile],
	async ([itemCode, profile], _previous, onCleanup) => {
		let current = true;
		onCleanup(() => { current = false; });
		rows.value = [];
		error.value = "";
		loading.value = Boolean(itemCode);
		if (!itemCode) return;
		try {
			const result = await api.call<Rate[]>("posawesome.posawesome.api.purchase_orders.get_purchase_supplier_comparison", {
				item_code: itemCode,
				pos_profile: profile,
			});
			if (current) rows.value = result;
		} catch {
			if (current) error.value = __("Unable to load supplier comparison.");
		} finally {
			if (current) loading.value = false;
		}
	},
	{ immediate: true },
);
</script>
