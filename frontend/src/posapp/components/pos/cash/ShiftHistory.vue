<template>
	<v-card variant="outlined" class="mt-4">
		<v-card-title class="d-flex align-center ga-2">
			{{ __("Shift History") }}
			<v-spacer />
			<v-btn icon="mdi-refresh" variant="text" :aria-label="__('Refresh')" :disabled="loading" @click="load(0)" />
		</v-card-title>
		<v-progress-linear v-if="loading" indeterminate />
		<v-alert v-else-if="error" type="error" variant="tonal" density="compact">{{ error }}</v-alert>
		<v-alert v-else-if="!available" type="info" variant="tonal" density="compact">
			{{ __("Shift history requires permission to read POS Opening Shift records.") }}
		</v-alert>
		<v-table v-else density="compact">
			<thead>
				<tr>
					<th>{{ __("Shift") }}</th>
					<th>{{ __("Cashier") }}</th>
					<th>{{ __("Status") }}</th>
					<th>{{ __("Opened") }}</th>
					<th>{{ __("Closed") }}</th>
					<th>{{ __("Closing Total") }}</th>
				</tr>
			</thead>
			<tbody>
				<tr v-for="row in rows" :key="row.name">
					<td><a :href="deskUrl('pos-opening-shift', row.name)">{{ row.name }}</a></td>
					<td>{{ row.user }}</td>
					<td>{{ __(row.status) }}</td>
					<td>{{ row.period_start_date }}</td>
					<td>
						<a v-if="row.closing" :href="deskUrl('pos-closing-shift', row.closing.name)">
							{{ row.closing.period_end_date }}
						</a>
						<span v-else>{{ row.period_end_date || "—" }}</span>
					</td>
					<td>{{ row.closing ? formatTotal(row.closing.grand_total) : "—" }}</td>
				</tr>
				<tr v-if="!rows.length">
					<td colspan="6">{{ __("No shifts found for this POS Profile.") }}</td>
				</tr>
			</tbody>
		</v-table>
		<v-card-actions v-if="offset || hasMore" class="justify-end">
			<v-btn :disabled="loading || !offset" @click="load(offset - pageSize)">{{ __("Previous") }}</v-btn>
			<v-btn :disabled="loading || !hasMore" @click="load(offset + pageSize)">{{ __("Next") }}</v-btn>
		</v-card-actions>
	</v-card>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import api from "../../../services/api";

interface Shift {
	name: string;
	user: string;
	status: string;
	period_start_date: string;
	period_end_date?: string;
	closing?: { name: string; grand_total: number; period_end_date: string };
}

const props = defineProps<{ profile: string }>();
const __ = window.__ || ((message: string) => message);
const rows = ref<Shift[]>([]);
const error = ref("");
const loading = ref(false);
const available = ref(false);
const hasMore = ref(false);
const offset = ref(0);
const pageSize = 25;
const currency = ref("");
let requestId = 0;

async function load(nextOffset: number) {
	const request = ++requestId;
	loading.value = true;
	error.value = "";
	try {
		const result = await api.call("posawesome.posawesome.api.cash_movement.shift_history.get_shift_history", {
			pos_profile: props.profile,
			offset: nextOffset,
		});
		if (request !== requestId) return;
		rows.value = result.rows;
		available.value = result.available;
		hasMore.value = result.has_more;
		currency.value = result.currency || "";
		offset.value = nextOffset;
	} catch {
		if (request === requestId) error.value = __("Unable to load shift history.");
	} finally {
		if (request === requestId) loading.value = false;
	}
}

function deskUrl(doctype: string, name: string) {
	return `/app/${doctype}/${encodeURIComponent(name)}`;
}

function formatTotal(total: number) {
	return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(total)} ${currency.value}`.trim();
}

watch(() => props.profile, () => {
	rows.value = [];
	offset.value = 0;
	hasMore.value = false;
	void load(0);
}, { immediate: true });
</script>
