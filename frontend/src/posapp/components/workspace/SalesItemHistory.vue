<template>
	<v-dialog :model-value="true" max-width="820" scrollable @update:model-value="dismiss">
		<v-card class="pos-themed-card">
			<v-card-title class="d-flex align-center justify-space-between">
				<span>{{ translate("Sales history for {0}", [itemName || itemCode]) }}</span>
				<v-btn
					icon="mdi-close"
					variant="text"
					:aria-label="translate('Close item history')"
					@click="emit('close')"
				/>
			</v-card-title>
			<v-card-text>
				<v-progress-linear
					v-if="loading"
					indeterminate
					:aria-label="translate('Loading item history')"
				/>
				<v-alert v-else-if="failed" type="error" variant="tonal">
					{{ translate("Unable to load item sales history.") }}
					<v-btn variant="text" @click="retry += 1">{{ translate("Retry") }}</v-btn>
				</v-alert>
				<v-table v-else density="compact">
					<thead>
						<tr>
							<th>{{ translate("Invoice") }}</th>
							<th>{{ translate("Date") }}</th>
							<th>{{ translate("Customer") }}</th>
							<th class="text-end">{{ translate("Quantity") }}</th>
							<th class="text-end">{{ translate("Amount") }}</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="row in rows" :key="`${row.doctype}:${row.invoice}`">
							<td>
								<a :href="invoiceUrl(row)">{{ row.invoice }}</a>
							</td>
							<td>{{ row.posting_date }}</td>
							<td>{{ row.customer_name || row.customer }}</td>
							<td class="text-end">{{ row.qty }}</td>
							<td class="text-end">
								{{ row.amount.toLocaleString(undefined, { maximumFractionDigits: 6 }) }}
								{{ row.currency }}
							</td>
						</tr>
						<tr v-if="!rows.length">
							<td colspan="5">{{ translate("No item sales found for this POS Profile.") }}</td>
						</tr>
					</tbody>
				</v-table>
			</v-card-text>
			<v-card-actions v-if="!loading && !failed" class="justify-end">
				<v-btn :disabled="page === 0" @click="page -= 1">{{ translate("Previous") }}</v-btn>
				<span aria-live="polite">{{ translate("Page {0}", [page + 1]) }}</span>
				<v-btn :disabled="!hasMore" @click="page += 1">{{ translate("Next") }}</v-btn>
			</v-card-actions>
		</v-card>
	</v-dialog>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface ItemSale {
	doctype: "Sales Invoice" | "POS Invoice";
	invoice: string;
	posting_date: string;
	customer: string;
	customer_name: string;
	qty: number;
	amount: number;
	currency: string;
}

const props = defineProps<{
	itemCode: string;
	itemName: string;
	company: string;
	profileName: string;
	doctype: ItemSale["doctype"];
}>();
const emit = defineEmits<{ close: [] }>();
const pageSize = 25;
const page = ref(0);
const retry = ref(0);
const loading = ref(true);
const failed = ref(false);
const hasMore = ref(false);
const rows = ref<ItemSale[]>([]);

watch(
	[page, retry],
	async ([currentPage], _previous, cleanup) => {
		const controller = new AbortController();
		cleanup(() => controller.abort());
		loading.value = true;
		failed.value = false;
		try {
			const result = await api.call<{ rows: ItemSale[]; has_more: boolean }>(
				"posawesome.posawesome.api.items.get_item_sales_history",
				{
					item_code: props.itemCode,
					company: props.company,
					pos_profile: props.profileName,
					profile_only: 1,
					doctype_filter: props.doctype,
					limit_start: currentPage * pageSize,
					limit_page_length: pageSize,
				},
				{ signal: controller.signal },
			);
			if (controller.signal.aborted) return;
			rows.value = result.rows;
			hasMore.value = result.has_more;
		} catch (error) {
			if (controller.signal.aborted) return;
			console.error("Unable to load item sales history", error);
			failed.value = true;
		} finally {
			if (!controller.signal.aborted) loading.value = false;
		}
	},
	{ immediate: true },
);

function dismiss(open: boolean) {
	if (!open) emit("close");
}

function invoiceUrl(row: ItemSale) {
	const slug = row.doctype === "POS Invoice" ? "pos-invoice" : "sales-invoice";
	return `/app/${slug}/${encodeURIComponent(row.invoice)}`;
}
</script>
