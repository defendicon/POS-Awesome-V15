<template>
	<section :aria-label="translate('Recovery report')">
		<v-btn variant="text" @click="open = !open">{{ translate(open ? "Close report" : "Recovery report") }}</v-btn>
		<template v-if="open">
			<form class="report-filters" @submit.prevent="load()">
				<v-select v-if="officers.length" v-model="officer" :items="officers" item-title="full_name" item-value="name"
					:label="translate('Officer')" density="compact" clearable :disabled="loading" />
				<v-text-field v-model="through" type="date" :label="translate('Forecast through')" density="compact" :disabled="loading" />
				<v-btn type="submit" variant="tonal" :disabled="!online" :loading="loading">{{ translate("Run report") }}</v-btn>
			</form>
			<v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
			<template v-if="report">
				<h3>{{ translate("Account reconciliation · current page") }}</h3>
				<p v-if="!report.outstanding_available">{{ translate("Invoice outstanding requires Sales Invoice read access.") }}</p>
				<p v-if="!report.rows.length">{{ translate("No outstanding invoices or commitments for this page.") }}</p>
				<v-table v-else density="compact">
					<thead><tr>
						<th scope="col">{{ translate("Customer") }}</th>
						<th scope="col">{{ translate("Officer") }}</th>
						<th scope="col">{{ translate("Remaining promises") }}</th>
						<th scope="col">{{ translate("Overdue promises") }}</th>
						<th v-if="report.outstanding_available" scope="col">{{ translate("Outstanding invoices") }}</th>
						<th v-if="report.outstanding_available" scope="col">{{ translate("Excess promises") }}</th>
					</tr></thead>
					<tbody>
						<tr v-for="row in report.rows" :key="`${row.account}-${row.currency}`">
							<td>{{ row.customer_name }}</td><td>{{ row.officer }}</td>
							<td>{{ money(row.committed, row.currency) }}</td><td>{{ money(row.overdue, row.currency) }}</td>
							<td v-if="report.outstanding_available">{{ money(row.outstanding, row.currency) }}</td>
							<td v-if="report.outstanding_available">{{ money(row.excess, row.currency) }}</td>
						</tr>
					</tbody>
				</v-table>
				<template v-if="report.forecast">
					<h3>{{ translate("Expected collections · current page") }}</h3>
					<p>{{ report.forecast.as_of }} – {{ report.forecast.through }}</p>
					<v-table v-if="report.forecast.rows.length" density="compact">
						<thead><tr><th scope="col">{{ translate("Date") }}</th><th scope="col">{{ translate("Open commitments") }}</th>
							<th scope="col">{{ translate("Projected installments") }}</th><th scope="col">{{ translate("Expected cash in") }}</th></tr></thead>
						<tbody>
							<tr v-for="row in report.forecast.rows" :key="`${row.date}-${row.currency}`">
								<td>{{ row.date }}</td><td>{{ money(row.committed, row.currency) }}</td>
								<td>{{ money(row.recurring, row.currency) }}</td><td>{{ money(row.expected_cash_in, row.currency) }}</td>
							</tr>
						</tbody>
					</v-table>
				</template>
				<v-btn v-if="report.next_start !== null" :loading="loading" variant="text" @click="load(report.next_start)">
					{{ translate("Next report page") }}
				</v-btn>
			</template>
		</template>
	</section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface ReportRow {
	account: string;
	customer_name: string;
	officer: string;
	currency: string;
	committed: number;
	overdue: number;
	outstanding: number | null;
	excess: number | null;
}
interface Report {
	rows: ReportRow[];
	next_start: number | null;
	outstanding_available: boolean;
	forecast: {
		as_of: string;
		through: string;
		rows: { date: string; currency: string; committed: number; recurring: number; expected_cash_in: number }[];
	} | null;
}
const props = defineProps<{ company: string; online: boolean; officers: { name: string; full_name: string }[] }>();
const open = ref(false);
const loading = ref(false);
const error = ref("");
const officer = ref<string | null>(null);
const through = ref("");
const report = ref<Report | null>(null);
let submitted: { officer?: string; through_date?: string } = {};
function money(value: number | null, currency: string) {
	return value == null ? "—" : new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
}
async function load(start: number | null = 0) {
	if (start === null || loading.value || !props.online) return;
	loading.value = true;
	error.value = "";
	if (!start) submitted = { officer: officer.value || undefined, through_date: through.value || undefined };
	try {
		report.value = await api.call<Report>("posawesome.posawesome.api.recovery_report.get_company_recovery_report",
			{ ...submitted, company: props.company, start }, { type: "GET", freeze: false });
	} catch {
		report.value = null;
		error.value = translate("The recovery report could not be loaded.");
	} finally {
		loading.value = false;
	}
}
</script>

<style scoped>
.report-filters { display: flex; gap: 12px; flex-wrap: wrap; align-items: start; }
h3 { font-size: 1rem; margin-top: 12px; }
</style>
