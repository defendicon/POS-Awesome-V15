<template>
	<v-dialog :model-value="true" scrollable max-width="960" @update:model-value="closeOnDismiss">
		<v-card class="pos-themed-card">
			<v-card-title class="d-flex align-center justify-space-between">
				<span>{{ translate("Payment History") }}</span>
				<v-btn
					icon="mdi-close"
					variant="text"
					:aria-label="translate('Close payment history')"
					@click="emit('close')"
				/>
			</v-card-title>
			<v-card-text>
				<div class="d-flex flex-wrap align-center justify-space-between ga-3 mb-2">
					<strong>{{ party }}</strong>
					<v-btn v-if="statementUrl" :href="statementUrl" variant="text" size="small">
						{{ translate("Party Statement") }}
					</v-btn>
					<v-btn-toggle
						v-if="journalAvailable"
						v-model="documentType"
						mandatory
						density="compact"
						:aria-label="translate('History document type')"
					>
						<v-btn value="Payment Entry">{{ translate("Payment Entries") }}</v-btn>
						<v-btn value="Journal Entry">{{ translate("Journal Entries") }}</v-btn>
					</v-btn-toggle>
					<v-btn-toggle
						v-if="documentType === 'Payment Entry'"
						v-model="direction"
						mandatory
						density="compact"
						:aria-label="translate('Payment direction')"
					>
						<v-btn value="">{{ translate("All") }}</v-btn>
						<v-btn value="Receive">{{ translate("Receive") }}</v-btn>
						<v-btn value="Pay">{{ translate("Pay") }}</v-btn>
					</v-btn-toggle>
				</div>
				<v-progress-linear v-if="loading" indeterminate :aria-label="translate('Loading payments')" />
				<v-alert v-else-if="failed" type="error" variant="tonal">
					{{ translate("Unable to load payment history.") }}
					<v-btn variant="text" @click="retry += 1">{{ translate("Retry") }}</v-btn>
				</v-alert>
				<v-alert
					v-else-if="documentType === 'Payment Entry' && !paymentAvailable"
					type="info"
					variant="tonal"
				>
					{{ translate("Payment history requires permission to read Payment Entries.") }}
				</v-alert>
				<v-table v-else-if="documentType === 'Payment Entry'" density="compact">
					<thead>
						<tr>
							<th>{{ translate("Payment") }}</th>
							<th>{{ translate("Date") }}</th>
							<th>{{ translate("Type") }}</th>
							<th>{{ translate("Mode") }}</th>
							<th>{{ translate("Status") }}</th>
							<th class="text-end">{{ translate("Paid") }}</th>
							<th class="text-end">{{ translate("Received") }}</th>
							<th>{{ translate("Receipt") }}</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="entry in rows" :key="entry.name">
							<td>
								<a :href="documentUrl('payment-entry', entry.name)">{{ entry.name }}</a>
							</td>
							<td>{{ entry.posting_date }}</td>
							<td>{{ translate(entry.payment_type) }}</td>
							<td>{{ entry.mode_of_payment }}</td>
							<td>{{ translate(entry.status) }}</td>
							<td class="text-end">
								{{ formatAmount(entry.paid_amount, entry.paid_from_account_currency) }}
							</td>
							<td class="text-end">
								{{ formatAmount(entry.received_amount, entry.paid_to_account_currency) }}
							</td>
							<td>
								<v-btn
									v-if="entry.docstatus === 1"
									size="small"
									variant="text"
									:loading="printing === entry.name"
									:disabled="printing !== null"
									@click="printReceipt(entry.name)"
								>
									{{ translate("Print") }}
								</v-btn>
							</td>
						</tr>
						<tr v-if="!rows.length">
							<td colspan="8">{{ translate("No recorded payments found.") }}</td>
						</tr>
					</tbody>
				</v-table>
				<v-table v-else density="compact">
					<thead>
						<tr>
							<th>{{ translate("Journal Entry") }}</th>
							<th>{{ translate("Date") }}</th>
							<th>{{ translate("Voucher type") }}</th>
							<th>{{ translate("Status") }}</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="entry in journals" :key="entry.name">
							<td>
								<a :href="documentUrl('journal-entry', entry.name)">{{ entry.name }}</a>
							</td>
							<td>{{ entry.posting_date }}</td>
							<td>{{ translate(entry.voucher_type) }}</td>
							<td>{{ translate(entry.docstatus === 2 ? "Cancelled" : "Submitted") }}</td>
						</tr>
						<tr v-if="!journals.length">
							<td colspan="4">{{ translate("No recorded journal entries found.") }}</td>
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
import { useToastStore } from "../../stores/toastStore";
import { translate } from "../../utils/translate";

interface JournalRow {
	name: string;
	posting_date: string;
	docstatus: number;
	voucher_type: string;
}

interface StatementScope {
	company: string;
	party_type: string;
	party: string[];
}

interface PaymentRow {
	name: string;
	posting_date: string;
	payment_type: string;
	mode_of_payment: string;
	status: string;
	docstatus: number;
	paid_amount: number;
	received_amount: number;
	paid_from_account_currency: string;
	paid_to_account_currency: string;
}

const props = defineProps<{
	party: string;
	partyType: string;
	posProfile: string;
	printPayment: (name: string) => Promise<void>;
}>();
const emit = defineEmits<{ close: [] }>();
const toast = useToastStore();
const rows = ref<PaymentRow[]>([]);
const direction = ref("");
const documentType = ref("Payment Entry");
const journals = ref<JournalRow[]>([]);
const journalAvailable = ref(false);
const paymentAvailable = ref(true);
const statementUrl = ref("");
const page = ref(0);
const retry = ref(0);
const hasMore = ref(false);
const loading = ref(true);
const failed = ref(false);
const printing = ref<string | null>(null);
const criteria = [
	() => props.party,
	() => props.partyType,
	() => props.posProfile,
	direction,
	documentType,
] as const;

watch(
	criteria,
	() => {
		page.value = 0;
	},
	{ flush: "sync" },
);
watch(
	[...criteria, page, retry],
	async ([party, partyType, posProfile, paymentType, type, pageNumber], _old, onCleanup) => {
		const controller = new AbortController();
		onCleanup(() => controller.abort());
		rows.value = [];
		journals.value = [];
		statementUrl.value = "";
		loading.value = true;
		failed.value = false;
		try {
			const result = await api.call<{
				rows: PaymentRow[] | JournalRow[];
				has_more: boolean;
				journal_available?: boolean;
				payment_available?: boolean;
				statement_scope?: StatementScope | null;
			}>(
				"posawesome.posawesome.api.payment_entry.get_payment_history",
				{
					party,
					party_type: partyType,
					pos_profile: posProfile,
					payment_type: type === "Payment Entry" ? paymentType : "",
					document_type: type,
					page: pageNumber,
				},
				{ type: "GET", signal: controller.signal },
			);
			if (controller.signal.aborted) return;
			if (type === "Journal Entry") journals.value = result.rows as JournalRow[];
			else rows.value = result.rows as PaymentRow[];
			journalAvailable.value = Boolean(result.journal_available);
			paymentAvailable.value = result.payment_available !== false;
			const scope = result.statement_scope;
			if (scope) {
				const query = new URLSearchParams({ ...scope, party: JSON.stringify(scope.party) });
				statementUrl.value = `/app/query-report/General%20Ledger?${query}`;
			}
			hasMore.value = result.has_more;
		} catch (error) {
			if (controller.signal.aborted) return;
			console.error("Unable to load payment history", error);
			failed.value = true;
		} finally {
			if (!controller.signal.aborted) loading.value = false;
		}
	},
	{ immediate: true },
);

function closeOnDismiss(open: boolean) {
	if (!open) emit("close");
}

async function printReceipt(name: string) {
	if (printing.value) return;
	printing.value = name;
	try {
		await props.printPayment(name);
	} catch (error) {
		console.error("Unable to print payment receipt", error);
		toast.show({ title: translate("Unable to print payment receipt"), color: "error" });
	} finally {
		printing.value = null;
	}
}

function documentUrl(slug: string, name: string) {
	return `/app/${slug}/${encodeURIComponent(name)}`;
}

function formatAmount(amount: number, currency: string) {
	return `${Number(amount).toLocaleString(undefined, { maximumFractionDigits: 6 })} ${currency}`;
}
</script>
