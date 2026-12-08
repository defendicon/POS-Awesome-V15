<template>
	<section :aria-label="translate('Payments and ledger')">
		<h3>{{ translate("Payments and ledger") }}</h3>
		<div class="receipt-actions">
			<v-btn v-if="access?.can_receive" :disabled="!online" variant="tonal" @click="receive">
				{{ translate("Receive Payment") }}
			</v-btn>
			<v-btn v-if="access?.can_view_invoices" :href="invoiceUrl" variant="text">{{ translate("Invoices") }}</v-btn>
			<v-btn v-if="access?.can_view_ledger" :href="ledgerUrl" variant="text">{{ translate("Ledger") }}</v-btn>
			<v-btn variant="text" :loading="loading" @click="loadReceipts()">{{ translate("Refresh receipts") }}</v-btn>
		</div>
		<v-alert v-if="message" :type="failed ? 'error' : 'success'" variant="tonal">{{ message }}</v-alert>
		<v-select v-model="receipt" :items="receiptOptions" :label="translate('Receipt history')" density="compact"
			:disabled="busy" />
		<v-btn v-if="more" variant="text" :loading="loading" @click="loadReceipts(true)">{{ translate("More receipts") }}</v-btn>
		<template v-if="receipt">
			<v-btn :href="`/app/payment-entry/${encodeURIComponent(receipt)}`" variant="text">{{ translate("Open receipt") }}</v-btn>
			<v-list density="compact">
				<v-list-item v-for="row in allocations" :key="row.name" :title="`${row.amount} ${row.currency} · ${row.commitment}`"
					:subtitle="row.reversed ? `${translate('Reversed')} · ${row.reversal_reason}` : row.reason">
					<template v-if="!row.reversed" #append>
						<v-btn variant="text" :disabled="!online || busy" @click="reversal = row.name; reversalReason = ''">
							{{ translate("Reverse match") }}
						</v-btn>
					</template>
				</v-list-item>
			</v-list>
			<v-btn v-if="access?.can_match_invoice && currentReceipt?.docstatus === 1" variant="tonal"
				:disabled="!online || busy" @click="matchByInvoice">{{ translate("Match invoice reference") }}</v-btn>
			<v-list v-if="reviews.length" density="compact" :aria-label="translate('Matching reviews')">
				<v-list-item v-for="row in reviews" :key="row.name" :title="row.issue_label"
					:subtitle="[translate(row.status), row.resolution_note].filter(Boolean).join(' · ')">
					<template v-if="access?.can_resolve_reviews && row.status === 'Open'" #append>
						<v-btn variant="text" :disabled="busy || !online" @click="review = row.name; reviewReason = ''">
							{{ translate("Resolve") }}
						</v-btn>
					</template>
				</v-list-item>
			</v-list>
			<form v-if="review" @submit.prevent="resolveReview">
				<v-select v-model="resolution" :items="resolutions" :label="translate('Resolution')" density="compact" />
				<v-text-field v-model="reviewReason" :label="translate('Resolution reason')" density="compact" required />
				<v-btn type="submit" color="primary" :loading="busy" :disabled="!online || !reviewReason.trim()">
					{{ translate("Close review") }}
				</v-btn>
			</form>
			<form v-if="reversal" @submit.prevent="reverse">
				<v-text-field v-model="reversalReason" :label="translate('Reversal reason')" density="compact" required />
				<v-btn type="submit" :disabled="!online || !reversalReason.trim()" :loading="busy" color="primary">
					{{ translate("Confirm reversal") }}
				</v-btn>
				<v-btn variant="text" :disabled="busy" @click="reversal = null">{{ translate("Close") }}</v-btn>
			</form>
			<form v-if="currentReceipt?.docstatus === 1 && choices.length" @submit.prevent="allocate">
				<v-select v-model="commitment" :items="choices" :label="translate('Match to commitment')" density="compact" required />
				<v-text-field v-model="amount" :label="translate('Allocation amount')" inputmode="decimal" density="compact" required />
				<v-text-field v-model="reason" :label="translate('Allocation reason')" density="compact" required />
				<v-btn type="submit" :disabled="!online || !commitment || !amount || !reason.trim()" :loading="busy" color="primary">
					{{ translate("Match receipt") }}
				</v-btn>
			</form>
		</template>
	</section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Receipt {
	name: string;
	posting_date: string;
	received_amount: number;
	paid_to_account_currency: string;
	docstatus: number;
}
interface Allocation {
	name: string;
	commitment: string;
	amount: number;
	currency: string;
	reason: string;
	reversed: boolean;
	reversal_reason: string;
}
interface MatchReview {
	name: string;
	issue_label: string;
	status: string;
	resolution_note: string;
}
interface DocumentAccess {
	company: string;
	customer: string;
	can_receive: boolean;
	can_match_invoice: boolean;
	can_resolve_reviews: boolean;
	can_view_invoices: boolean;
	can_view_ledger: boolean;
}
const props = defineProps<{
	account: string;
	online: boolean;
	commitments: { name: string; purpose: string; amount: number; received_amount: number; status: string }[];
}>();
const emit = defineEmits<{ matched: [] }>();
const receipts = ref<Receipt[]>([]);
const allocations = ref<Allocation[]>([]);
const reviews = ref<MatchReview[]>([]);
const review = ref<string | null>(null);
const reviewReason = ref("");
const resolution = ref("Dismissed");
const resolutions = ["Dismissed", "Allocated"].map((value) => ({ value, title: translate(value) }));
const access = ref<DocumentAccess | null>(null);
const receipt = ref<string | null>(null);
const commitment = ref<string | null>(null);
const amount = ref("");
const reason = ref("");
const reversal = ref<string | null>(null);
const reversalReason = ref("");
const loading = ref(false);
const busy = ref(false);
const more = ref(false);
const failed = ref(false);
const message = ref("");
let request: { signature: string; id: string } | null = null;
const currentReceipt = computed(() => receipts.value.find((row) => row.name === receipt.value));
const receiptOptions = computed(() => receipts.value.map((row) => ({
	value: row.name,
	title: [row.name, row.posting_date, `${row.received_amount} ${row.paid_to_account_currency}`,
		row.docstatus === 2 ? translate("Cancelled") : ""].filter(Boolean).join(" · "),
})));
const choices = computed(() => props.commitments
	.filter((row) => ["Upcoming", "Due", "Partial", "Partial Overdue", "Broken"].includes(row.status))
	.map((row) => ({ title: row.purpose, value: row.name })));
const invoiceUrl = computed(() => `/app/sales-invoice?${new URLSearchParams({
	company: access.value?.company ?? "", customer: access.value?.customer ?? "",
})}`);
const ledgerUrl = computed(() => `/app/query-report/General%20Ledger?${new URLSearchParams({
	company: access.value?.company ?? "", party_type: "Customer",
	party: JSON.stringify([access.value?.customer ?? ""]),
})}`);

function get<T>(method: string, args = {}) {
	return api.call<T>(`posawesome.posawesome.api.${method}`, { account: props.account, ...args },
		{ type: "GET", freeze: false });
}
function failure(text: string) {
	failed.value = true;
	message.value = translate(text);
}
async function loadReceipts(append = false) {
	if (loading.value) return;
	loading.value = true;
	try {
		const rows = await get<Receipt[]>("recovery_allocation.list_receipts", { start: append ? receipts.value.length : 0 });
		receipts.value = append ? [...receipts.value, ...rows] : rows;
		more.value = rows.length === 50;
		if (!append && receipt.value && !receipts.value.some((row) => row.name === receipt.value)) receipt.value = null;
	} catch {
		failure("Receipt history could not be loaded.");
	} finally {
		loading.value = false;
	}
}
async function loadAllocations(name: string | null) {
	if (!name) return;
	try {
		const rows = await get<Allocation[]>("recovery_allocation.list_receipt_allocations", { payment_entry: name });
		if (name === receipt.value) allocations.value = rows;
	} catch {
		if (name === receipt.value) failure("Allocation history could not be loaded.");
	}
}
function receive() {
	const context = access.value;
	if (!context?.can_receive || !props.online) return;
	const desk = globalThis.frappe as { new_doc?: (doctype: string, values: Record<string, string>) => void };
	if (!desk?.new_doc) {
		failure("Open Recovery Center from the ERPNext workspace to create a receipt.");
		return;
	}
	desk.new_doc("Payment Entry", {
		company: context.company, payment_type: "Receive", party_type: "Customer", party: context.customer,
	});
}
async function allocate() {
	const name = receipt.value;
	const target = commitment.value;
	if (!name || !target || !amount.value || !reason.value.trim() || !props.online || busy.value) return;
	const payload = {
		account: props.account, payment_entry: name, allocations: { [target]: amount.value }, reason: reason.value,
	};
	const signature = JSON.stringify(payload);
	if (request?.signature !== signature) request = { signature, id: crypto.randomUUID() };
	busy.value = true;
	message.value = "";
	try {
		await api.call("posawesome.posawesome.api.recovery_allocation.allocate_receipt",
			{ ...payload, request_id: request.id }, { type: "POST", freeze: false });
		request = null;
		amount.value = reason.value = "";
		commitment.value = null;
		failed.value = false;
		message.value = translate("Receipt matched.");
		emit("matched");
		await loadAllocations(name);
	} catch {
		failure("The match could not be confirmed. Review the allocation history before changing the request.");
		await loadAllocations(name);
	} finally {
		busy.value = false;
	}
}

async function reverse() {
	const name = receipt.value;
	if (!name || !reversal.value || !reversalReason.value.trim() || busy.value || !props.online) return;
	busy.value = true;
	message.value = "";
	try {
		await api.call("posawesome.posawesome.api.recovery_allocation.reverse_allocation", {
			account: props.account, payment_entry: name, allocation: reversal.value, reason: reversalReason.value,
		}, { type: "POST", freeze: false });
		reversal.value = null;
		reversalReason.value = "";
		failed.value = false;
		message.value = translate("Receipt match reversed.");
		emit("matched");
	} catch {
		failure("The reversal could not be confirmed. Check allocation history before retrying.");
	} finally {
		await loadAllocations(name);
		busy.value = false;
	}
}

async function loadReviews(name: string) {
	try {
		const rows = await get<MatchReview[]>("recovery_allocation.list_receipt_reviews", { payment_entry: name });
		if (name === receipt.value) reviews.value = rows;
	} catch {
		if (name === receipt.value) failure("Matching reviews could not be loaded.");
	}
}

async function matchByInvoice() {
	const name = receipt.value;
	if (!name || !access.value?.can_match_invoice || !props.online || busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		const result = await api.call<{ status: string; reason?: string }>(
			"posawesome.posawesome.api.recovery_allocation.match_single_invoice_receipt",
			{ account: props.account, payment_entry: name }, { type: "POST", freeze: false },
		);
		if (result.status === "Matched") {
			failed.value = false;
			message.value = translate("Receipt matched.");
			emit("matched");
		} else {
			failed.value = true;
			message.value = result.reason || translate("The receipt requires review.");
		}
	} catch {
		failure("The invoice match could not be confirmed.");
	} finally {
		await Promise.all([loadReviews(name), loadAllocations(name)]);
		busy.value = false;
	}
}

async function resolveReview() {
	const name = receipt.value;
	if (!name || !review.value || !reviewReason.value.trim() || !props.online || busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		await api.call("posawesome.posawesome.api.recovery_allocation.resolve_receipt_review", {
			account: props.account, payment_entry: name, review: review.value,
			resolution: resolution.value, reason: reviewReason.value,
		}, { type: "POST", freeze: false });
		review.value = null;
		failed.value = false;
		message.value = translate("Review closed.");
	} catch {
		failure("The review could not be closed. An allocated resolution requires an active match.");
	} finally {
		await loadReviews(name);
		busy.value = false;
	}
}

watch(receipt, (name) => {
	reviews.value = [];
	review.value = null;
	reversal.value = null;
	reversalReason.value = "";
	allocations.value = [];
	commitment.value = null;
	amount.value = reason.value = "";
	void loadAllocations(name);
	if (name) void loadReviews(name);
});
onMounted(async () => {
	void loadReceipts();
	try {
		access.value = await get<DocumentAccess>("recovery_receivables.get_account_document_access");
	} catch {
		failure("Payment and ledger access could not be loaded.");
	}
});
</script>

<style scoped>
.receipt-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-block: 8px; }
</style>
