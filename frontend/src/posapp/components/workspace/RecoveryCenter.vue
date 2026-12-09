<template>
	<section class="recovery-center" aria-labelledby="recovery-center-title">
		<h1 id="recovery-center-title">{{ translate("Recovery Center") }}</h1>
		<RecoveryEnrollment v-if="company && workflowDefaults?.can_discover_customers" :key="company"
			:company="company" :online="online" @enrolled="loadQueue()" />
		<RecoveryAutomation v-if="company && workflowDefaults?.can_discover_customers" :key="`automation-${company}`"
			:company="company" :online="online" />
		<RecoveryReport v-if="company" :key="`report-${company}`" :company="company" :online="online" :officers="officers" />
		<RecoveryTargets v-if="company" :key="`targets-${company}`" :company="company" :online="online"
			:manager="Boolean(workflowDefaults?.can_discover_customers)" />
		<div class="recovery-filters">
			<v-select v-model="company" :items="companies" :label="translate('Company')" density="compact" />
			<v-select v-model="queue" :items="queues" :label="translate('Queue')" density="compact" />
			<v-text-field v-model="search" :label="translate('Customer search')" density="compact" />
		</div>
		<details class="recovery-extra-filters">
			<summary>{{ translate("More filters") }}</summary>
			<div v-if="filterKey">
				<v-btn variant="text" size="small" @click="saveFilters">{{ translate("Save filters") }}</v-btn>
				<v-btn variant="text" size="small" :disabled="!hasSavedFilters" @click="restoreFilters">{{ translate("Restore saved filters") }}</v-btn>
				<span v-if="filterNotice" role="status">{{ filterNotice }}</span>
			</div>
			<div class="recovery-filters">
				<v-select v-if="officers.length && queue !== 'my-recovery'" v-model="officer" :items="officers"
					item-title="full_name" item-value="name" :label="translate('Officer')" density="compact" clearable />
				<v-text-field v-model="customerGroup" :label="translate('Customer group')" density="compact" clearable />
				<v-select v-model="priority" :items="priorities" :label="translate('Priority')" density="compact" clearable />
				<template v-if="queue !== 'no-commitment'">
					<v-select v-model="status" :items="statuses" :label="translate('Commitment status')" density="compact" clearable />
					<v-text-field v-model="dueFrom" type="date" :label="translate('Due from')" density="compact" />
					<v-text-field v-model="dueTo" type="date" :label="translate('Due through')" density="compact" />
				</template>
			</div>
		</details>
		<v-alert v-if="queueError" type="error" variant="tonal">
			{{ translate("The recovery queue could not be loaded.") }}
			<v-btn variant="text" @click="loadQueue()">{{ translate("Retry") }}</v-btn>
		</v-alert>
		<section v-if="metrics" class="recovery-metrics" :aria-label="translate('Current page totals')">
			<strong>{{ translate("Current page totals") }}</strong>
			<div>{{ translate("Overdue commitments") }} {{ metrics.overdue_commitments }} ·
				{{ translate("Due follow-ups") }} {{ metrics.due_follow_ups }}</div>
			<div v-for="total in metrics.totals" :key="total.currency">
				<span v-if="metrics.outstanding_available">{{ translate("Outstanding") }} {{ money(total.outstanding, total.currency) }} · </span>
				{{ translate("Remaining due today") }} {{ money(total.expected, total.currency) }}
				<span v-if="metrics.received_available"> · {{ translate("Received today") }} {{ money(total.received, total.currency) }}</span>
			</div>
		</section>
		<div class="recovery-columns">
			<aside :aria-label="translate('Customer queue')">
				<v-progress-linear v-if="queueLoading" indeterminate />
				<v-list density="compact" bg-color="transparent">
					<v-list-item
						v-for="row in accounts" :key="row.name" :title="row.customer_name"
						:subtitle="[translate(row.priority), row.next_due_date, row.reminder_for_date ? translate('Follow-up reminder') : null].filter(Boolean).join(' · ')"
						:active="selected?.name === row.name" :disabled="saving" @click="selectAccount(row)"
					/>
				</v-list>
				<p v-if="company && !queueLoading && !accounts.length && nextStart === null && !queueError">
					{{ translate("No customers match these filters.") }}
				</p>
				<v-btn v-if="nextStart !== null" :loading="queueLoading" variant="text" @click="loadQueue(nextStart)">
					{{ translate("Load more") }}
				</v-btn>
			</aside>
			<section v-if="selected" class="recovery-detail" :aria-label="translate('Customer recovery details')">
				<h2>{{ selected.customer_name }}</h2>
				<p>{{ selected.officer }} · {{ translate(selected.priority) }}</p>
				<RecoveryAssignment v-if="company" :key="`assignment-${selected.name}`" :account="selected.name"
					:company="company" :online="online" :manager="Boolean(workflowDefaults?.can_discover_customers)"
					@assigned="updateAssignedOfficer" />
				<dl v-if="customerDetail" class="recovery-customer-detail">
					<template v-if="customerDetail.mobile_no"><dt>{{ translate("Mobile") }}</dt><dd>{{ customerDetail.mobile_no }}</dd></template>
					<template v-if="customerDetail.email_id"><dt>{{ translate("Email") }}</dt><dd>{{ customerDetail.email_id }}</dd></template>
					<template v-if="customerDetail.credit_limit != null && customerDetail.currency">
						<dt>{{ translate("Credit limit") }}</dt><dd>{{ money(customerDetail.credit_limit, customerDetail.currency) }}</dd>
					</template>
					<template v-if="customerDetail.next_follow_up"><dt>{{ translate("Next follow-up") }}</dt><dd>{{ customerDetail.next_follow_up }}</dd></template>
					<template v-if="customerDetail.last_receipt">
						<dt>{{ translate("Last payment") }}</dt>
						<dd>{{ customerDetail.last_receipt.posting_date }} ·
							{{ money(customerDetail.last_receipt.received_amount, customerDetail.last_receipt.paid_to_account_currency) }}</dd>
					</template>
				</dl>
				<v-progress-linear v-if="detailLoading" indeterminate />
				<v-alert v-if="detailError" type="warning" variant="tonal">
					{{ translate("Some recovery details could not be loaded.") }}
				</v-alert>
				<div v-for="balance in balances" :key="balance.currency">
					{{ translate("Outstanding") }} {{ money(balance.outstanding, balance.currency) }} ·
					{{ translate("Overdue") }} {{ money(balance.overdue, balance.currency) }}
				</div>
				<h3>{{ translate("Record follow-up") }}</h3>
				<form @submit.prevent="save(false)">
					<v-select v-model="outcome" :items="outcomeChoices" :label="translate('Outcome')" density="compact" />
					<v-text-field
						v-if="requiredFields.includes('next_follow_up')"
						v-model="followUpDate" type="date" :label="translate('Next follow-up')"
						density="compact" required
					/>
					<template v-if="outcome === 'Promised'">
						<v-text-field v-model="purpose" :label="translate('Purpose')" density="compact" required />
						<v-text-field v-model="amount" :label="translate('Amount')" inputmode="decimal" density="compact" required />
						<v-text-field v-model="dueDate" type="date" :label="translate('Promise date')" density="compact" required />
					</template>
					<v-textarea v-model="remarks" :label="translate('Remarks')" rows="2" density="compact"
						:required="requiredFields.includes('remarks')" />
					<v-alert v-if="saveMessage" :type="saveFailed ? 'error' : 'success'" variant="tonal">{{ saveMessage }}</v-alert>
					<v-btn type="submit" color="primary" :loading="saving" :disabled="!outcome || !online">
						{{ translate("Save") }}
					</v-btn>
					<v-btn variant="text" :disabled="saving || !outcome || !online" @click="save(true)">
						{{ translate("Save & Next") }}
					</v-btn>
					<p v-if="!online">{{ translate("Connect to save recovery actions.") }}</p>
				</form>
				<h3>{{ translate("Commitments") }}</h3>
				<v-list density="compact">
					<v-list-item v-for="item in commitments" :key="item.name" :title="item.purpose"
						:subtitle="[money(item.received_amount, item.currency) + ' / ' + money(item.amount, item.currency),
							item.due_date, translate(item.status)].join(' · ')">
						<template v-if="revisable(item)" #append>
							<v-btn variant="text" size="small" :disabled="revisionBusy || !online" @click="editRevision(item.name)">
								{{ translate("Revise") }}
							</v-btn>
						</template>
					</v-list-item>
				</v-list>
				<form v-if="revisionTarget" @submit.prevent="saveRevision">
					<v-select v-model="revisionAction" :items="revisionActions" :label="translate('Commitment action')" density="compact" />
					<v-text-field v-if="revisionAction === 'Reschedule'" v-model="revisionDate" type="date"
						:label="translate('New due date')" density="compact" required />
					<v-text-field v-model="revisionReason" :label="translate('Reason')" density="compact" required />
					<v-btn type="submit" color="primary" :loading="revisionBusy" :disabled="!online">{{ translate("Apply revision") }}</v-btn>
					<v-btn variant="text" :disabled="revisionBusy" @click="revisionTarget = null">{{ translate("Close") }}</v-btn>
				</form>
				<v-alert v-if="revisionMessage" :type="revisionFailed ? 'error' : 'success'" variant="tonal">{{ revisionMessage }}</v-alert>
				<RecoveryReminder :key="`reminder-${selected.name}`" :account="selected.name" :online="online" :commitments="commitments" />
				<RecoveryForecast v-if="company" :key="`forecast-${selected.name}`" :account="selected.name"
					:company="company" :online="online" :manager="Boolean(workflowDefaults?.can_discover_customers)" />
				<RecoverySchedules :key="`schedule-${selected.name}`" :account="selected.name" :online="online" @changed="refreshCommitments" />
				<RecoveryReceipts :key="`receipts-${selected.name}`" :account="selected.name" :commitments="commitments"
					:online="online" @matched="refreshCommitments" />
				<h3>{{ translate("Follow-up history") }}</h3>
				<v-list density="compact">
					<v-list-item v-for="item in history" :key="item.name" :title="translate(item.outcome)"
						:subtitle="[item.creation, item.remarks].filter(Boolean).join(' · ')" />
				</v-list>
			</section>
		</div>
	</section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import api from "../../services/api";
import { readRecoveryFilters, workspacePreferenceKey, writeRecoveryFilters } from "../../utils/workspacePreferences";
import RecoveryTargets from "./RecoveryTargets.vue";
import RecoveryAutomation from "./RecoveryAutomation.vue";
import RecoveryReport from "./RecoveryReport.vue";
import RecoveryForecast from "./RecoveryForecast.vue";
import RecoveryAssignment from "./RecoveryAssignment.vue";
import RecoveryEnrollment from "./RecoveryEnrollment.vue";
import RecoveryReminder from "./RecoveryReminder.vue";
import RecoveryReceipts from "./RecoveryReceipts.vue";
import RecoverySchedules from "./RecoverySchedules.vue";
import { translate } from "../../utils/translate";

interface Account {
	name: string;
	customer_name: string;
	officer: string;
	priority: string;
	next_due_date: string | null;
	reminder_for_date: string | null;
}
interface Commitment {
	name: string;
	purpose: string;
	received_amount: number;
	amount: number;
	currency: string;
	due_date: string;
	status: string;
}
interface FollowUp {
	name: string;
	outcome: string;
	creation: string;
	remarks: string;
}
interface CustomerDetail {
	mobile_no: string | null;
	email_id: string | null;
	next_follow_up: string | null;
	credit_limit: number | null;
	currency: string | null;
	last_receipt: { posting_date: string; received_amount: number; paid_to_account_currency: string } | null;
}
interface Balance {
	currency: string;
	outstanding: number;
	overdue: number;
}

const props = defineProps<{ companies: string[]; defaultCompany: string | null; initialCustomer?: string }>();
const company = ref(props.defaultCompany ?? (props.companies.length === 1 ? props.companies[0] : null));
const queues = [
	["my-recovery", "My Recovery"], ["due-today", "Due Today"], ["overdue", "Overdue"],
	["broken-promises", "Broken Promises"], ["follow-up-due", "Follow-up Due"],
	["scheduled-reminders", "Scheduled Reminders"],
	["upcoming", "Upcoming"], ["no-commitment", "No Commitment"], ["all-customers", "All Customers"],
].map(([value, label]) => ({ value, title: translate(label ?? "") }));
const queue = ref(props.initialCustomer ? "all-customers" : "my-recovery");
const search = ref(props.initialCustomer ?? "");
const officer = ref<string | null>(null);
const officers = ref<{ name: string; full_name: string }[]>([]);
interface QueueMetrics {
	totals: { currency: string; outstanding: number; expected: number; received: number }[];
	outstanding_available: boolean;
	received_available: boolean;
	overdue_commitments: number;
	due_follow_ups: number;
}
const metrics = ref<QueueMetrics | null>(null);
const customerGroup = ref<string | null>(null);
const priority = ref<string | null>(null);
const status = ref<string | null>(null);
const dueFrom = ref("");
const dueTo = ref("");
const priorities = ["Normal", "High", "Urgent"].map((value) => ({ value, title: translate(value) }));
const statuses = ["Upcoming", "Due", "Partial", "Completed", "Broken", "Partial Overdue",
	"Rescheduled", "Cancelled", "Disputed", "Review"].map((value) => ({ value, title: translate(value) }));
const filterKey = computed(() => workspacePreferenceKey(globalThis.frappe?.session?.user, company.value ?? null));
const hasSavedFilters = ref(false);
const filterNotice = ref("");
watch(filterKey, (key) => {
	hasSavedFilters.value = Boolean(readRecoveryFilters(key));
	filterNotice.value = "";
}, { immediate: true });
function saveFilters() {
	writeRecoveryFilters(filterKey.value, {
		queue: queue.value, priority: priority.value, status: status.value,
		dueFrom: dueFrom.value, dueTo: dueTo.value,
	});
	hasSavedFilters.value = Boolean(readRecoveryFilters(filterKey.value));
	filterNotice.value = translate(hasSavedFilters.value ? "Filters saved for this company." : "Filters could not be saved.");
}
function restoreFilters() {
	const filters = readRecoveryFilters(filterKey.value);
	if (!filters) return;
	search.value = "";
	customerGroup.value = officer.value = null;
	queue.value = queues.some((entry) => entry.value === filters.queue) ? filters.queue : "my-recovery";
	priority.value = priorities.some((entry) => entry.value === filters.priority) ? filters.priority : null;
	status.value = statuses.some((entry) => entry.value === filters.status) ? filters.status : null;
	dueFrom.value = filters.dueFrom;
	dueTo.value = filters.dueTo;
	filterNotice.value = "";
}
const accounts = ref<Account[]>([]);
const selected = ref<Account | null>(null);
const nextStart = ref<number | null>(null);
const queueLoading = ref(false);
const queueError = ref(false);
const detailLoading = ref(false);
const detailError = ref(false);
const outcomes = ref<Record<string, string[]>>({});
interface WorkflowDefaults {
	can_discover_customers: boolean;
	suggested_follow_up: string;
}
const workflowDefaults = ref<WorkflowDefaults | null>(null);
const commitments = ref<Commitment[]>([]);
const history = ref<FollowUp[]>([]);
const balances = ref<Balance[]>([]);
const customerDetail = ref<CustomerDetail | null>(null);
const outcome = ref<string | null>(null);
const remarks = ref("");
const followUpDate = ref("");
const purpose = ref("");
const amount = ref("");
const dueDate = ref("");
const saving = ref(false);
const revisionTarget = ref<string | null>(null);
const revisionAction = ref("Reschedule");
const revisionDate = ref("");
const revisionReason = ref("");
const revisionBusy = ref(false);
const revisionFailed = ref(false);
const revisionMessage = ref("");
const revisionActions = ["Reschedule", "Dispute", "Cancel", "Review", "Reopen"]
	.map((value) => ({ value, title: translate(value) }));
const saveMessage = ref("");
const saveFailed = ref(false);
const online = ref(navigator.onLine);
const requiredFields = computed(() => outcomes.value[outcome.value ?? ""] ?? []);
const outcomeChoices = computed(() => Object.keys(outcomes.value).map((value) => ({ value, title: translate(value) })));
let queueGeneration = 0;
let detailGeneration = 0;

function get<T>(method: string, args: Record<string, unknown>) {
	return api.call<T>(`posawesome.posawesome.api.${method}`, args, { type: "GET", freeze: false });
}

function money(value: number, currency: string) {
	return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(Number(value || 0));
}

async function loadQueue(start: number | null = 0) {
	if (!company.value || start === null) return;
	const request = ++queueGeneration;
	queueLoading.value = true;
	queueError.value = false;
	metrics.value = null;
	try {
		const result = await get<{ accounts: Account[]; next_start: number | null }>("recovery_queue.list_accounts", {
			company: company.value, queue: queue.value, search: search.value, start,
			customer_group: customerGroup.value || undefined, priority: priority.value || undefined,
			officer: queue.value === "my-recovery" ? undefined : officer.value || undefined,
			...(queue.value === "no-commitment" ? {} : {
				status: status.value || undefined, due_from: dueFrom.value || undefined, due_to: dueTo.value || undefined,
			}),
		});
		if (request !== queueGeneration) return;
		accounts.value = start ? [...accounts.value, ...result.accounts] : result.accounts;
		nextStart.value = result.next_start;
		if (result.accounts.length) {
			void get<QueueMetrics>("recovery_receivables.get_queue_page_metrics", {
				company: company.value, accounts: JSON.stringify(result.accounts.map((row) => row.name)),
			}).then((value) => {
				if (request === queueGeneration) metrics.value = value;
			}).catch(() => {
				if (request === queueGeneration) metrics.value = null;
			});
		}
	} catch {
		if (request === queueGeneration) queueError.value = true;
	} finally {
		if (request === queueGeneration) queueLoading.value = false;
	}
}

async function selectAccount(account: Account, preserveMessage = false) {
	const request = ++detailGeneration;
	selected.value = account;
	revisionTarget.value = null;
	revisionMessage.value = "";
	commitments.value = [];
	history.value = [];
	balances.value = [];
	customerDetail.value = null;
	outcomes.value = {};
	outcome.value = null;
	remarks.value = followUpDate.value = purpose.value = amount.value = dueDate.value = "";
	if (!preserveMessage) saveMessage.value = "";
	detailLoading.value = true;
	detailError.value = false;
	const args = { account: account.name };
	const results = await Promise.allSettled([
		get<{ follow_ups: FollowUp[] }>("recovery.get_account_history", args),
		get<Commitment[]>("recovery.list_commitments", args),
		get<Balance[]>("recovery_receivables.get_outstanding_reconciliation", args),
		get<Record<string, string[]>>("recovery.get_follow_up_outcomes", { company: company.value }),
		get<CustomerDetail>("recovery_receivables.get_customer_recovery_detail", args),
	]);
	if (request !== detailGeneration) return;
	const [followUps, promises, reconciliation, allowed, details] = results;
	if (followUps.status === "fulfilled") history.value = followUps.value.follow_ups;
	if (promises.status === "fulfilled") commitments.value = promises.value;
	if (reconciliation.status === "fulfilled") balances.value = reconciliation.value;
	if (allowed.status === "fulfilled") outcomes.value = allowed.value;
	if (details.status === "fulfilled") customerDetail.value = details.value;
	detailError.value = results.some((result) => result.status === "rejected");
	detailLoading.value = false;
}

function revisable(item: Commitment) {
	return !["Completed", "Rescheduled", "Cancelled"].includes(item.status);
}

function editRevision(name: string) {
	revisionTarget.value = name;
	revisionAction.value = "Reschedule";
	revisionDate.value = revisionReason.value = revisionMessage.value = "";
}

async function saveRevision() {
	const account = selected.value?.name;
	const commitment = revisionTarget.value;
	if (!account || !commitment || !online.value || revisionBusy.value || !revisionReason.value.trim()) return;
	const generation = detailGeneration;
	revisionBusy.value = true;
	revisionMessage.value = "";
	try {
		await api.call("posawesome.posawesome.api.recovery.revise_commitment", {
			account, commitment, action: revisionAction.value, reason: revisionReason.value,
			due_date: revisionAction.value === "Reschedule" ? revisionDate.value : undefined,
		}, { type: "POST", freeze: false });
		if (generation !== detailGeneration) return;
		revisionTarget.value = null;
		revisionFailed.value = false;
		revisionMessage.value = translate("Commitment updated.");
		await refreshCommitments();
		void loadQueue();
	} catch {
		if (generation === detailGeneration) {
			revisionFailed.value = true;
			revisionMessage.value = translate("The revision could not be confirmed. Review the commitments before retrying.");
		}
	} finally {
		revisionBusy.value = false;
	}
}

function updateAssignedOfficer(officer: string) {
	if (selected.value) selected.value = { ...selected.value, officer };
	void loadQueue();
}

async function refreshCommitments() {
	const name = selected.value?.name;
	if (!name) return;
	try {
		const rows = await get<Commitment[]>("recovery.list_commitments", { account: name });
		if (selected.value?.name === name) commitments.value = rows;
	} catch {
		if (selected.value?.name === name) detailError.value = true;
	}
}

async function save(advance: boolean) {
	const account = selected.value;
	if (!account || !outcome.value || saving.value || !online.value) return;
	const values: Record<string, string> = {
		next_follow_up: followUpDate.value, remarks: remarks.value.trim(),
		purpose: purpose.value.trim(), amount: amount.value, due_date: dueDate.value,
	};
	if (requiredFields.value.some((field) => !values[field])) {
		saveFailed.value = true;
		saveMessage.value = translate("Complete the required follow-up fields.");
		return;
	}
	const getNext = () => {
		const index = accounts.value.findIndex((row) => row.name === account.name);
		return index >= 0 ? accounts.value[index + 1] : undefined;
	};
	let next = getNext();
	const generation = detailGeneration;
	saving.value = true;
	saveMessage.value = "";
	try {
		// Fetch the next account before the save can change membership in the current queue.
		if (advance && !next) {
			for (let page = 0; page < 3 && nextStart.value !== null && !next; page++) {
				await loadQueue(nextStart.value);
				if (generation !== detailGeneration) return;
				if (queueError.value) break;
				next = getNext();
			}
		}
		await api.call("posawesome.posawesome.api.recovery.record_follow_up", {
			account: account.name, outcome: outcome.value, remarks: remarks.value,
			...(requiredFields.value.includes("next_follow_up") ? { next_follow_up: followUpDate.value } : {}),
			...(outcome.value === "Promised" ? { purpose: purpose.value, amount: amount.value, due_date: dueDate.value } : {}),
		}, { type: "POST", freeze: false });
		if (generation !== detailGeneration) return;
		saveFailed.value = false;
		saveMessage.value = translate(advance && !next ? "Follow-up saved. No next customer is loaded." : "Follow-up saved.");
		await selectAccount(advance && next ? next : account, true);
		if (!advance) void loadQueue();
	} catch {
		if (generation === detailGeneration) {
			saveFailed.value = true;
			saveMessage.value = translate("The follow-up could not be confirmed. Check history before retrying.");
		}
	} finally {
		saving.value = false;
	}
}

function updateOnline() {
	online.value = navigator.onLine;
}

watch(company, async (value, _old, cleanup) => {
	let active = true;
	cleanup(() => { active = false; });
	officer.value = null;
	officers.value = [];
	workflowDefaults.value = null;
	if (!value) return;
	const [officerList, defaults] = await Promise.allSettled([
		get<typeof officers.value>("recovery_queue.list_officer_filters", { company: value }),
		get<WorkflowDefaults>("recovery.get_workflow_defaults", { company: value }),
	]);
	if (!active) return;
	if (officerList.status === "fulfilled") officers.value = officerList.value;
	if (defaults.status === "fulfilled") workflowDefaults.value = defaults.value;
}, { immediate: true });

watch(outcome, () => {
	if (requiredFields.value.includes("next_follow_up") && !followUpDate.value) {
		followUpDate.value = workflowDefaults.value?.suggested_follow_up || "";
	}
});

watch([company, queue, search, officer, customerGroup, priority, status, dueFrom, dueTo], (_values, _previous, cleanup) => {
	queueGeneration++;
	detailGeneration++;
	accounts.value = [];
	metrics.value = null;
	selected.value = null;
	nextStart.value = null;
	queueError.value = false;
	queueLoading.value = false;
	const timer = window.setTimeout(() => void loadQueue(), 200);
	cleanup(() => window.clearTimeout(timer));
}, { immediate: true });
onMounted(() => {
	window.addEventListener("online", updateOnline);
	window.addEventListener("offline", updateOnline);
});
onUnmounted(() => {
	queueGeneration++;
	detailGeneration++;
	window.removeEventListener("online", updateOnline);
	window.removeEventListener("offline", updateOnline);
});
</script>

<style scoped>
.recovery-center { padding: 16px; }
.recovery-center h1 { font-size: 1.375rem; }
.recovery-filters { display: grid; gap: 12px; grid-template-columns: repeat(3, minmax(0, 1fr)); margin-top: 12px; }
.recovery-extra-filters { margin-block-end: 12px; }
.recovery-metrics { margin-block: 8px 16px; }
.recovery-columns { display: grid; grid-template-columns: minmax(15rem, 1fr) minmax(0, 2fr); gap: 16px; }
.recovery-detail { border-inline-start: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); padding-inline-start: 16px; }
.recovery-detail h2 { font-size: 1.125rem; }
.recovery-customer-detail { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin-block: 8px; }
.recovery-detail h3 { font-size: 1rem; margin-top: 12px; }
@media (max-width: 680px) {
	.recovery-filters, .recovery-columns { grid-template-columns: minmax(0, 1fr); }
	.recovery-detail { border-inline-start: 0; padding-inline-start: 0; }
}
</style>
