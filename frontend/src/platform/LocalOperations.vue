<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { TerminalHost } from "./terminalHost";
import { deliveries, giftCards, installments, layaways } from "../offline/terminal/operations.mjs";
import {
	campaigns,
	catalogJson,
	crmSegments,
	fillTemplate,
	jobCards,
	recurringTemplates,
	rentalItems,
	rentals,
	shopifyCsv,
	stockSyncCsv,
	waLink,
	wooCommerceCsv,
} from "../offline/terminal/verticals.mjs";

// Operations module: gift cards, installment (qist) plans, layaway
// holds and delivery orders. Balances/statuses are derived in
// operations.mjs; writes go through the records op (admin) or the
// billing op (layaway cancel), exactly like the other registers.
const props = defineProps<{
	host: TerminalHost;
	settings: Record<string, any>;
	title?: string;
	icon?: string;
}>();
const emit = defineEmits<{ completeLayaway: [row: any] }>();

const tab = ref("Gift Cards");
const tabs = [
	"Gift Cards",
	"Installments",
	"Layaway",
	"Delivery",
	"Jobs",
	"CRM",
	"Rental",
	"Recurring",
	"Online store",
];
const entries = ref<any[]>([]);
const revision = ref(-1);
const busy = ref(false);
const message = ref("");
const query = ref("");
const today = () =>
	new Intl.DateTimeFormat("sv-SE", { timeZone: props.settings.timezone }).format(new Date());
const money = (n: number) => Number(n || 0).toFixed(props.settings.precision);
const customers = computed(() => entries.value.filter((r) => r.kind === "Customers"));
const customerName = (code: string) => customers.value.find((c) => c.code === code)?.name || code;
const creditSales = computed(() =>
	entries.value.filter((r) => r.kind === "Sale" && Number(r.balance) > 0).reverse(),
);
const allSales = computed(() => entries.value.filter((r) => r.kind === "Sale").reverse());
const cards = computed(() => giftCards(entries.value, props.settings.precision, today()));
const plans = computed(() => installments(entries.value, props.settings.precision, today()));
const holds = computed(() => layaways(entries.value, props.settings.precision));
const orders = computed(() => [...deliveries(entries.value)].reverse());
const filtered = (rows: any[]) =>
	rows.filter((r) =>
		JSON.stringify(r, (_key, value) => (typeof value === "bigint" ? String(value) : value))
			.toLowerCase()
			.includes(query.value.toLowerCase()),
	);

async function act(fn: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		await fn();
	} catch (e) {
		message.value = e instanceof Error ? e.message : "Unable to save.";
	} finally {
		busy.value = false;
	}
}
async function load() {
	const result = await props.host.standalone!({ op: "records" });
	if (result.error || !result.value) throw Error(result.error || "Unable to open Operations.");
	const book = result.value as any;
	entries.value = book.entries;
	revision.value = book.revision;
}
async function save(kind: string, row: any, update = false) {
	const result = await props.host.standalone!({
		op: "records",
		kind,
		revision: revision.value,
		rows: [JSON.parse(JSON.stringify(row))],
		update,
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to save.");
	const book = result.value as any;
	entries.value = book.entries;
	revision.value = book.revision;
}

// Gift cards
const giftForm = ref({ code: "", amount: "", method: props.settings.cash, customer: "", expiry: "" });
const giftCheckCode = ref("");
const giftCheck = computed(() =>
	giftCheckCode.value
		? cards.value.find((c: any) => c.code.toLowerCase() === giftCheckCode.value.trim().toLowerCase())
		: undefined,
);
async function issueGift() {
	await save("GiftCards", {
		code: giftForm.value.code.trim() || "GC-" + (revision.value + 1),
		date: today(),
		amount: giftForm.value.amount,
		method: giftForm.value.method,
		customer: giftForm.value.customer,
		expiry: giftForm.value.expiry,
		status: "Active",
	});
	message.value = "Gift card issued. Redeem it from Billing → Gift card.";
	giftForm.value = { code: "", amount: "", method: props.settings.cash, customer: "", expiry: "" };
}
async function toggleGift(card: any) {
	const row = entries.value.find((r) => r.kind === "GiftCards" && r.code === card.code);
	await save("GiftCards", { ...row, status: card.status === "Blocked" ? "Active" : "Blocked" }, true);
	message.value = "Gift card " + card.code + " updated.";
}

// Installments
const planForm = ref({ saleRef: "", count: 3, frequency: "Monthly", firstDue: "" });
const selectedPlan = ref("");
const planPayment = ref({ amount: "", method: props.settings.cash, date: today() });
async function createPlan() {
	const sale = creditSales.value.find((r) => r.reference === planForm.value.saleRef);
	if (!sale) throw Error("Select a credit sale.");
	await save("Installments", {
		reference: "QIST-" + (revision.value + 1),
		date: today(),
		customer: sale.customerCode,
		saleRef: sale.reference,
		total: String(sale.balance),
		count: String(planForm.value.count),
		frequency: planForm.value.frequency,
		firstDue: planForm.value.firstDue,
		status: "Active",
		data: "",
	});
	message.value = "Installment plan created for " + sale.reference + ".";
}
async function recordPlanPayment(plan: any) {
	await save("Payments", {
		reference: "PAY-" + (revision.value + 1),
		date: planPayment.value.date,
		partyType: "Customer",
		party: plan.customer,
		amount: planPayment.value.amount,
		method: planPayment.value.method,
		remarks: "Installment " + plan.reference,
		plan: plan.reference,
	});
	message.value = "Installment payment recorded for " + plan.reference + ".";
	planPayment.value.amount = "";
}

// Layaway
async function cancelLayaway(row: any, resolution: string) {
	if (
		!window.confirm(
			"Cancel layaway " +
				row.reference +
				" and " +
				(resolution === "Refund"
					? "refund the deposit in cash?"
					: "convert the deposit to khata credit?"),
		)
	)
		return;
	const result = await props.host.standalone!({
		op: "billing",
		revision: revision.value,
		layawayCancel: { reference: row.reference, resolution, method: props.settings.cash },
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to cancel layaway.");
	await load();
	message.value = "Layaway " + row.reference + " cancelled (" + resolution.toLowerCase() + ").";
}

// Delivery
const deliveryForm = ref({
	saleRef: "",
	customer: "",
	address: "",
	rider: "",
	charges: "0",
	method: props.settings.cash,
});
async function createDelivery() {
	const sale = allSales.value.find((r) => r.reference === deliveryForm.value.saleRef);
	if (!sale) throw Error("Select a sale.");
	await save("Delivery", {
		reference: "DL-" + (revision.value + 1),
		date: today(),
		saleRef: sale.reference,
		customer: deliveryForm.value.customer || sale.customer,
		address: deliveryForm.value.address,
		rider: deliveryForm.value.rider,
		charges: deliveryForm.value.charges || "0",
		method: deliveryForm.value.method,
		status: "Pending",
		remarks: "",
		statusDate: "",
	});
	message.value = "Delivery order created (Pending).";
	deliveryForm.value = {
		saleRef: "",
		customer: "",
		address: "",
		rider: "",
		charges: "0",
		method: props.settings.cash,
	};
}
async function setDeliveryStatus(row: any, status: string) {
	await save("Delivery", { ...row, status, statusDate: today() }, true);
	message.value = "Delivery " + row.reference + " marked " + status + ".";
}

// ---- Service / repair jobs -----------------------------------------
const jobs = computed(() => jobCards(entries.value, props.settings.precision));
const jobForm = ref({ customer: "", device: "", serial: "", issue: "", estimate: "" });
const jobEdit = ref<Record<string, { charges: string; parts: string; method: string }>>({});
const selectedJob = ref<any>();
async function createJob() {
	await save("JobCards", {
		reference: "JOB-" + (revision.value + 1),
		date: today(),
		customer: jobForm.value.customer,
		device: jobForm.value.device,
		serial: jobForm.value.serial,
		issue: jobForm.value.issue,
		estimate: jobForm.value.estimate,
		charges: "",
		parts: "",
		status: "Received",
		saleRef: "",
		payMethod: "",
		statusDate: today(),
	});
	message.value = "Job card created (Received). Print the job slip for the customer.";
	jobForm.value = { customer: "", device: "", serial: "", issue: "", estimate: "" };
}
async function setJobStatus(job: any, status: string) {
	const row = entries.value.find((r) => r.kind === "JobCards" && r.reference === job.reference);
	await save("JobCards", { ...row, status, statusDate: today() }, true);
	message.value = "Job " + job.reference + " marked " + status + ".";
}
async function completeJob(job: any) {
	const edit = jobEdit.value[job.reference] || {
		charges: job.charges || job.estimate,
		parts: job.parts,
		method: props.settings.cash,
	};
	const result = await props.host.standalone!({
		op: "billing",
		revision: revision.value,
		jobComplete: {
			reference: job.reference,
			charges: edit.charges,
			parts: edit.parts,
			method: edit.method,
		},
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to complete job.");
	await load();
	message.value =
		"Job " + job.reference + " delivered and invoiced (" + (result.value as any).receipt.reference + ").";
}
function printJobSlip(job: any) {
	selectedJob.value = job;
	setTimeout(() => window.print(), 50);
}

// ---- CRM & campaigns -------------------------------------------------
const segments = computed(() => crmSegments(entries.value, props.settings.precision, today()));
const segmentName = ref("topSpenders");
const segmentLabels: Record<string, string> = {
	topSpenders: "Top spenders",
	inactive: "Inactive 30d+",
	outstanding: "Outstanding balance",
	newThisMonth: "New this month",
};
const campaignRows = computed(() => campaigns(entries.value));
const campaignForm = ref({
	name: "",
	message: "Assalam-o-Alaikum {name}! Special offer at {store} this week. Visit us soon.",
});
const selectedCampaign = ref("");
const campaignMessage = computed(
	() =>
		campaignRows.value.find((c: any) => c.code === selectedCampaign.value)?.message ||
		campaignForm.value.message,
);
async function saveCampaign() {
	await save("Campaigns", {
		code: "CAMP-" + (revision.value + 1),
		name: campaignForm.value.name,
		data: campaignForm.value.message,
		status: "Active",
	});
	message.value = "Campaign template saved. Pick it below to message a segment.";
	campaignForm.value.name = "";
}
const segmentRows = computed(() => (segments.value as any)[segmentName.value] || []);

// ---- Rental ----------------------------------------------------------
const hireItems = computed(() => rentalItems(entries.value, props.settings.precision));
const hireContracts = computed(() => rentals(entries.value, props.settings.precision, today()));
const rentalItemForm = ref({ name: "", dailyRate: "", deposit: "", quantity: "1" });
const rentalForm = ref({
	customer: "",
	rentalItem: "",
	quantity: "1",
	startDate: today(),
	dueDate: "",
	deposit: "",
	depositMethod: props.settings.cash,
});
const returnEdit = ref<Record<string, { returnDate: string; charges: string; method: string }>>({});
async function createRentalItem() {
	await save("RentalItems", {
		code: "HIRE-" + (revision.value + 1),
		name: rentalItemForm.value.name,
		stockItem: "",
		dailyRate: rentalItemForm.value.dailyRate,
		deposit: rentalItemForm.value.deposit,
		quantity: rentalItemForm.value.quantity,
		status: "Active",
	});
	message.value = "Rental item added.";
	rentalItemForm.value = { name: "", dailyRate: "", deposit: "", quantity: "1" };
}
async function createRental() {
	const item = hireItems.value.find((r: any) => r.code === rentalForm.value.rentalItem);
	await save("Rentals", {
		reference: "RNT-" + (revision.value + 1),
		date: rentalForm.value.startDate,
		customer: rentalForm.value.customer,
		rentalItem: rentalForm.value.rentalItem,
		quantity: rentalForm.value.quantity,
		startDate: rentalForm.value.startDate,
		dueDate: rentalForm.value.dueDate,
		deposit: rentalForm.value.deposit || item?.deposit || "0",
		depositMethod: rentalForm.value.depositMethod,
		status: "Out",
		returnDate: "",
		charges: "",
		refund: "",
		extraDue: "",
		payMethod: "",
		remarks: "",
	});
	message.value = "Rental checked out. Deposit held as a liability until return.";
}
async function returnRental(row: any) {
	const edit = returnEdit.value[row.reference] || {
		returnDate: today(),
		charges: String(row.rentDue),
		method: props.settings.cash,
	};
	const deposit = Number(row.deposit || 0);
	const charges = Number(edit.charges || 0);
	const refund = Math.max(0, deposit - charges);
	const extra = Math.max(0, charges - deposit);
	const stored = entries.value.find((r) => r.kind === "Rentals" && r.reference === row.reference);
	await save(
		"Rentals",
		{
			...stored,
			status: "Returned",
			returnDate: edit.returnDate,
			charges: charges.toFixed(props.settings.precision),
			refund: refund.toFixed(props.settings.precision),
			extraDue: extra.toFixed(props.settings.precision),
			payMethod: extra > 0 ? edit.method : "",
		},
		true,
	);
	message.value =
		"Rental " +
		row.reference +
		" returned: charges " +
		money(charges) +
		(refund ? ", deposit refund " + money(refund) : "") +
		(extra ? ", extra due " + money(extra) : "") +
		".";
}

// ---- Recurring / subscriptions ---------------------------------------
const subscriptions = computed(() => recurringTemplates(entries.value, props.settings.precision, today()));
const recurringForm = ref({
	customer: "",
	description: "",
	amount: "",
	cycle: "Monthly",
	nextDue: today(),
	item: "",
	quantity: "1",
});
const stockItems = computed(() => entries.value.filter((r) => r.kind === "Items"));
async function createRecurring() {
	const item = stockItems.value.find((r) => r.code === recurringForm.value.item);
	await save("Recurring", {
		reference: "SUB-" + (revision.value + 1),
		date: today(),
		customer: recurringForm.value.customer,
		description: recurringForm.value.description,
		amount: item ? "" : recurringForm.value.amount,
		cycle: recurringForm.value.cycle,
		nextDue: recurringForm.value.nextDue,
		status: "Active",
		data: item
			? JSON.stringify([{ item: item.code, unit: item.unit, quantity: recurringForm.value.quantity }])
			: "",
		lastGenerated: "",
	});
	message.value = "Subscription saved. Generate the invoice when it falls due.";
}
async function generateRecurring(row: any) {
	const result = await props.host.standalone!({
		op: "billing",
		revision: revision.value,
		recurringGenerate: { reference: row.reference },
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to generate invoice.");
	await load();
	message.value =
		"Recurring invoice " +
		(result.value as any).receipt.reference +
		" created on khata for " +
		customerName(row.customer) +
		".";
}
async function toggleRecurring(row: any) {
	const stored = entries.value.find((r) => r.kind === "Recurring" && r.reference === row.reference);
	await save("Recurring", { ...stored, status: row.status === "Active" ? "Paused" : "Active" }, true);
	message.value =
		"Subscription " + row.reference + " " + (row.status === "Active" ? "paused" : "resumed") + ".";
}

// ---- E-commerce file sync --------------------------------------------
function downloadFile(filename: string, text: string, type = "text/csv;charset=utf-8") {
	const blob = new Blob([text], { type });
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	link.click();
	URL.revokeObjectURL(url);
}
async function importOnlineOrders(event: Event) {
	const input = event.target as HTMLInputElement;
	const file = input.files?.[0];
	input.value = "";
	if (!file) return;
	await act(async () => {
		if (file.size > 2000000) throw Error("Maximum file size is 2 MB.");
		const result = await props.host.standalone!({
			op: "billing",
			revision: revision.value,
			onlineImport: { csv: await file.text() },
		});
		if (result.error || !result.value) throw Error(result.error || "Unable to import orders.");
		await load();
		const done = (result.value as any).onlineImport;
		message.value =
			"Online orders imported: " +
			done.imported.length +
			(done.skipped.length ? " · skipped duplicates: " + done.skipped.join(", ") : "") +
			".";
	});
}

onMounted(() => act(load));
</script>
<template>
	<section class="sa-form">
		<fieldset :disabled="busy" class="sa-form">
			<div class="sa-card">
				<div class="sa-card-head">
					<div>
						<h2 class="sa-section-title">
							<v-icon :icon="icon || 'mdi-truck-delivery-outline'" />{{ title || "Operations" }}
						</h2>
						<p class="sa-help" style="margin-top: 6px">
							Gift cards, installments (qist), layaway, delivery, repair jobs, CRM, rentals,
							subscriptions and online-store file sync.
						</p>
					</div>
					<button class="sa-btn sa-btn--ghost" @click="act(load)">
						<v-icon icon="mdi-refresh" />Refresh
					</button>
				</div>
				<nav
					class="sa-settings-nav sa-ops-tabs"
					aria-label="Operations sections"
					style="margin-top: 12px"
				>
					<button
						v-for="name in tabs"
						:key="name"
						type="button"
						class="sa-settings-tab"
						:class="{ active: tab === name }"
						@click="tab = name"
					>
						{{ name }}
					</button>
				</nav>
				<p v-if="busy || message" role="status" class="sa-help" style="margin-top: 10px">
					{{ busy ? "Working…" : message }}
				</p>
				<div class="sa-search-inline" style="margin-top: 10px">
					<v-icon icon="mdi-magnify" />
					<input v-model="query" placeholder="Search list" type="search" aria-label="Search list" />
				</div>
			</div>

			<template v-if="revision >= 0 && tab === 'Gift Cards'">
				<form class="sa-card sa-form" @submit.prevent="act(issueGift)">
					<h3 class="sa-section-title"><v-icon icon="mdi-gift-outline" />Issue gift card</h3>
					<p class="sa-help">
						Money received now is a liability until the card is redeemed in Billing. Leave the
						code blank to generate one.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Code (optional)<input v-model="giftForm.code" placeholder="GC-…"
						/></label>
						<label class="sa-field"
							>Amount<input v-model="giftForm.amount" inputmode="decimal" required
						/></label>
						<label class="sa-field"
							>Method<select v-model="giftForm.method">
								<option>{{ settings.cash }}</option>
								<option v-if="settings.bank">{{ settings.bank }}</option>
							</select></label
						>
						<label class="sa-field"
							>Customer (optional)<select v-model="giftForm.customer">
								<option value="">—</option>
								<option v-for="c in customers" :key="c.code" :value="c.code">
									{{ c.name }} · {{ c.code }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Expiry (optional)<input v-model="giftForm.expiry" type="date"
						/></label>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn"><v-icon icon="mdi-gift-outline" />Issue gift card</button>
					</div>
					<label class="sa-field"
						>Check balance<input
							v-model="giftCheckCode"
							placeholder="Gift card code"
							autocomplete="off"
					/></label>
					<p v-if="giftCheckCode" class="sa-help">
						<template v-if="giftCheck">
							{{ giftCheck.code }} · {{ giftCheck.status }} · balance
							<strong>{{ money(giftCheck.balance) }}</strong>
						</template>
						<template v-else>Unknown gift card code.</template>
					</p>
				</form>
				<section class="sa-card">
					<div v-if="filtered(cards).length" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Action</th>
									<th>Code</th>
									<th>Customer</th>
									<th>Issued</th>
									<th>Redeemed</th>
									<th>Balance</th>
									<th>Expiry</th>
									<th>Status</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="card in filtered(cards)" :key="card.code">
									<td>
										<button
											class="sa-btn sa-btn--soft sa-btn--sm"
											@click="act(() => toggleGift(card))"
										>
											{{ card.status === "Blocked" ? "Unblock" : "Block" }}
										</button>
									</td>
									<td>{{ card.code }}</td>
									<td>{{ card.customer ? customerName(card.customer) : "—" }}</td>
									<td>{{ money(card.issued) }}</td>
									<td>{{ money(card.redeemed) }}</td>
									<td>
										<strong>{{ money(card.balance) }}</strong>
									</td>
									<td>{{ card.expiry || "—" }}</td>
									<td>{{ card.status }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p v-else class="sa-help">No gift cards yet.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'Installments'">
				<form class="sa-card sa-form" @submit.prevent="act(createPlan)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-calendar-clock-outline" />New installment plan
					</h3>
					<p class="sa-help">
						Split the udhaar balance of a credit sale into a weekly or monthly qist schedule.
						Overdue installments alert on the dashboard and in Parties.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Credit sale<select v-model="planForm.saleRef" required>
								<option value="">Select sale</option>
								<option v-for="r in creditSales" :key="r.reference" :value="r.reference">
									{{ r.reference }} · {{ r.customer }} · balance {{ money(r.balance) }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Installments<input
								v-model.number="planForm.count"
								type="number"
								min="2"
								max="60"
						/></label>
						<label class="sa-field"
							>Frequency<select v-model="planForm.frequency">
								<option>Monthly</option>
								<option>Weekly</option>
							</select></label
						>
						<label class="sa-field"
							>First due date<input v-model="planForm.firstDue" type="date" required
						/></label>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn">
							<v-icon icon="mdi-calendar-clock-outline" />Create plan
						</button>
					</div>
				</form>
				<section class="sa-card">
					<div v-if="filtered(plans).length" class="sa-rows">
						<div v-for="plan in filtered(plans)" :key="plan.reference" class="sa-row-item">
							<span>
								{{ plan.reference }} · {{ customerName(plan.customer) }} · {{ plan.saleRef }}
								<small>
									total {{ money(Number(plan.total)) }} · paid {{ money(plan.paid) }} ·
									remaining {{ money(plan.remaining)
									}}{{ plan.nextDue ? " · next due " + plan.nextDue : "" }}
									<template v-if="plan.overdueCount">
										·
										<strong class="sa-owing"
											>{{ plan.overdueCount }} overdue ({{
												money(plan.overdueAmount)
											}})</strong
										>
									</template>
								</small>
							</span>
							<strong>{{ plan.status }}</strong>
							<button
								class="sa-btn sa-btn--soft sa-btn--sm"
								@click="selectedPlan = selectedPlan === plan.reference ? '' : plan.reference"
							>
								Schedule
							</button>
							<template v-if="selectedPlan === plan.reference">
								<div class="sa-table-wrap" style="flex-basis: 100%">
									<table class="sa-table">
										<thead>
											<tr>
												<th>Due</th>
												<th>Amount</th>
												<th>Paid</th>
												<th>Remaining</th>
												<th></th>
											</tr>
										</thead>
										<tbody>
											<tr v-for="row in plan.schedule" :key="row.due">
												<td>{{ row.due }}</td>
												<td>{{ money(row.amount) }}</td>
												<td>{{ money(row.paid) }}</td>
												<td>{{ money(row.remaining) }}</td>
												<td>
													<strong v-if="row.overdue" class="sa-owing"
														>Overdue</strong
													>
												</td>
											</tr>
										</tbody>
									</table>
								</div>
								<form
									v-if="plan.status !== 'Completed' && plan.status !== 'Cancelled'"
									class="sa-grid"
									style="flex-basis: 100%"
									@submit.prevent="act(() => recordPlanPayment(plan))"
								>
									<label class="sa-field"
										>Payment amount<input
											v-model="planPayment.amount"
											inputmode="decimal"
											required
									/></label>
									<label class="sa-field"
										>Method<select v-model="planPayment.method">
											<option>{{ settings.cash }}</option>
											<option v-if="settings.bank">{{ settings.bank }}</option>
										</select></label
									>
									<label class="sa-field"
										>Date<input v-model="planPayment.date" type="date"
									/></label>
									<button class="sa-btn sa-btn--sm" style="align-self: end">
										Record payment
									</button>
								</form>
							</template>
						</div>
					</div>
					<p v-else class="sa-help">No installment plans yet.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'Layaway'">
				<section class="sa-card">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-package-variant-closed" />Layaway holds
					</h3>
					<p class="sa-help">
						Create a layaway from Billing (customer + cart → Layaway chip). The deposit is held as
						a liability and stock is reserved, not deducted, until completion.
					</p>
					<div v-if="filtered(holds).length" class="sa-rows">
						<div v-for="row in filtered(holds)" :key="row.reference" class="sa-row-item">
							<span>
								{{ row.reference }} · {{ customerName(row.customer) }} · {{ row.date }}
								<small>
									total {{ money(Number(row.total)) }} · deposit
									{{ money(Number(row.deposit)) }} · held {{ money(row.depositBalance) }} ·
									{{ row.lines.length }} item(s)
									<template v-if="row.resolution">· {{ row.resolution }}</template>
								</small>
							</span>
							<strong>{{ row.status }}</strong>
							<span v-if="row.status === 'Active'" class="sa-btn-row">
								<button
									class="sa-btn sa-btn--soft sa-btn--sm"
									@click="emit('completeLayaway', row)"
								>
									Complete in Billing
								</button>
								<button
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="act(() => cancelLayaway(row, 'Refund'))"
								>
									Cancel + refund
								</button>
								<button
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="act(() => cancelLayaway(row, 'Credit'))"
								>
									Cancel + credit
								</button>
							</span>
						</div>
					</div>
					<p v-else class="sa-help">No layaway holds yet.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'Delivery'">
				<form class="sa-card sa-form" @submit.prevent="act(createDelivery)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-truck-delivery-outline" />New delivery order
					</h3>
					<div class="sa-grid">
						<label class="sa-field"
							>Sale<select v-model="deliveryForm.saleRef" required>
								<option value="">Select sale</option>
								<option
									v-for="r in allSales.slice(0, 50)"
									:key="r.reference"
									:value="r.reference"
								>
									{{ r.reference }} · {{ r.customer }} · {{ money(r.total) }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Address<input v-model="deliveryForm.address" required maxlength="200"
						/></label>
						<label class="sa-field"
							>Rider<input v-model="deliveryForm.rider" maxlength="80"
						/></label>
						<label class="sa-field"
							>Charges<input v-model="deliveryForm.charges" inputmode="decimal"
						/></label>
						<label class="sa-field"
							>Charges method<select v-model="deliveryForm.method">
								<option>{{ settings.cash }}</option>
								<option v-if="settings.bank">{{ settings.bank }}</option>
							</select></label
						>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn">
							<v-icon icon="mdi-truck-delivery-outline" />Create delivery order
						</button>
					</div>
				</form>
				<section class="sa-card">
					<div v-if="filtered(orders).length" class="sa-rows">
						<div v-for="row in filtered(orders)" :key="row.reference" class="sa-row-item">
							<span>
								{{ row.reference }} · {{ row.saleRef }} · {{ row.customer }}
								<small>
									{{ row.address }}{{ row.rider ? " · rider " + row.rider : "" }} · charges
									{{ money(Number(row.charges)) }}
								</small>
							</span>
							<strong>{{ row.status }}</strong>
							<span class="sa-btn-row">
								<button
									v-if="row.status === 'Pending'"
									class="sa-btn sa-btn--soft sa-btn--sm"
									@click="act(() => setDeliveryStatus(row, 'Dispatched'))"
								>
									Dispatch
								</button>
								<button
									v-if="row.status === 'Pending' || row.status === 'Dispatched'"
									class="sa-btn sa-btn--soft sa-btn--sm"
									@click="act(() => setDeliveryStatus(row, 'Delivered'))"
								>
									Delivered
								</button>
								<button
									v-if="row.status === 'Pending' || row.status === 'Dispatched'"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="act(() => setDeliveryStatus(row, 'Cancelled'))"
								>
									Cancel
								</button>
							</span>
						</div>
					</div>
					<p v-else class="sa-help">No delivery orders yet.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'Jobs'">
				<form class="sa-card sa-form" @submit.prevent="act(createJob)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-wrench-outline" />New service / repair job
					</h3>
					<p class="sa-help">
						Job card for a device left for repair. Completing it creates the service invoice
						(cash, bank or khata credit) and locks the card.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Customer<select v-model="jobForm.customer" required>
								<option value="">Select customer</option>
								<option v-for="c in customers" :key="c.code" :value="c.code">
									{{ c.name }} · {{ c.code }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Device / item<input
								v-model="jobForm.device"
								required
								placeholder="e.g. Samsung A54"
						/></label>
						<label class="sa-field">Serial (optional)<input v-model="jobForm.serial" /></label>
						<label class="sa-field"
							>Issue<input v-model="jobForm.issue" required placeholder="e.g. Cracked screen"
						/></label>
						<label class="sa-field"
							>Estimate<input v-model="jobForm.estimate" inputmode="decimal"
						/></label>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn"><v-icon icon="mdi-wrench-outline" />Create job card</button>
					</div>
				</form>
				<section v-if="selectedJob" class="sa-card sa-job-slip">
					<h3 class="sa-section-title">
						{{ settings.company }} — Job slip {{ selectedJob.reference }}
					</h3>
					<p class="sa-help">
						{{ customerName(selectedJob.customer) }} · {{ selectedJob.date }} ·
						{{ selectedJob.status }}<br />
						Device: {{ selectedJob.device
						}}{{ selectedJob.serial ? " · Serial " + selectedJob.serial : "" }}<br />
						Issue: {{ selectedJob.issue }}<br />
						Estimate: {{ money(selectedJob.estimateAmount)
						}}{{ selectedJob.parts ? " · Parts: " + selectedJob.parts : "" }}
						<template v-if="selectedJob.saleRef"
							><br />Invoice: {{ selectedJob.saleRef }} · Charges:
							{{ money(selectedJob.chargesAmount) }}</template
						>
					</p>
				</section>
				<section class="sa-card">
					<div v-if="filtered(jobs).length" class="sa-rows">
						<div v-for="job in filtered(jobs)" :key="job.reference" class="sa-row-item">
							<span>
								{{ job.reference }} · {{ customerName(job.customer) }} · {{ job.device }}
								<small>
									{{ job.issue }}{{ job.serial ? " · " + job.serial : "" }} · estimate
									{{ money(job.estimateAmount) }}
									<template v-if="job.saleRef">
										· invoice {{ job.saleRef }} · charges
										{{ money(job.chargesAmount) }}</template
									>
								</small>
							</span>
							<strong>{{ job.status }}</strong>
							<span class="sa-btn-row">
								<button class="sa-btn sa-btn--ghost sa-btn--sm" @click="printJobSlip(job)">
									Job slip
								</button>
								<button
									v-if="job.status === 'Received'"
									class="sa-btn sa-btn--soft sa-btn--sm"
									@click="act(() => setJobStatus(job, 'In Progress'))"
								>
									Start
								</button>
								<button
									v-if="job.status === 'In Progress'"
									class="sa-btn sa-btn--soft sa-btn--sm"
									@click="act(() => setJobStatus(job, 'Ready'))"
								>
									Ready
								</button>
								<button
									v-if="job.open"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="act(() => setJobStatus(job, 'Cancelled'))"
								>
									Cancel
								</button>
							</span>
							<form
								v-if="job.open"
								class="sa-grid"
								style="flex-basis: 100%"
								@submit.prevent="act(() => completeJob(job))"
							>
								<label class="sa-field"
									>Charges<input
										:value="
											jobEdit[job.reference]?.charges ?? (job.charges || job.estimate)
										"
										inputmode="decimal"
										required
										@input="
											jobEdit[job.reference] = {
												charges: ($event.target as HTMLInputElement).value,
												parts: jobEdit[job.reference]?.parts ?? job.parts,
												method: jobEdit[job.reference]?.method || settings.cash,
											}
										"
								/></label>
								<label class="sa-field"
									>Parts note<input
										:value="jobEdit[job.reference]?.parts ?? job.parts"
										@input="
											jobEdit[job.reference] = {
												charges:
													jobEdit[job.reference]?.charges ??
													(job.charges || job.estimate),
												parts: ($event.target as HTMLInputElement).value,
												method: jobEdit[job.reference]?.method || settings.cash,
											}
										"
								/></label>
								<label class="sa-field"
									>Payment<select
										:value="jobEdit[job.reference]?.method || settings.cash"
										@change="
											jobEdit[job.reference] = {
												charges:
													jobEdit[job.reference]?.charges ??
													(job.charges || job.estimate),
												parts: jobEdit[job.reference]?.parts ?? job.parts,
												method: ($event.target as HTMLSelectElement).value,
											}
										"
									>
										<option>{{ settings.cash }}</option>
										<option v-if="settings.bank">{{ settings.bank }}</option>
										<option>Credit</option>
									</select></label
								>
								<button class="sa-btn sa-btn--sm" style="align-self: end">
									Complete + invoice
								</button>
							</form>
						</div>
					</div>
					<p v-else class="sa-help">No job cards yet.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'CRM'">
				<section class="sa-card">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-account-heart-outline" />Customer segments
					</h3>
					<p class="sa-help">
						Segments are derived from sales and khata balances. Birthday/anniversary dates live on
						the customer record (Parties → Customers). Store phone numbers with country code (e.g.
						92300…) so WhatsApp links resolve.
					</p>
					<div class="sa-btn-row" style="margin-top: 8px">
						<button
							v-for="(label, name) in segmentLabels"
							:key="name"
							class="sa-btn sa-btn--sm"
							:class="segmentName === name ? '' : 'sa-btn--soft'"
							@click="segmentName = name"
						>
							{{ label }} ({{ (segments as any)[name].length }})
						</button>
					</div>
					<p v-if="segments.occasions.length" class="sa-help" style="margin-top: 10px">
						<strong>Upcoming occasions:</strong>
						<template v-for="row in segments.occasions" :key="row.code + row.occasion">
							{{ row.name }} {{ String(row.occasion).toLowerCase() }} {{ row.next
							}}{{ row.inDays === 0 ? " (today)" : "" }} ·
						</template>
					</p>
				</section>
				<form class="sa-card sa-form" @submit.prevent="act(saveCampaign)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-message-text-outline" />Campaign template
					</h3>
					<p class="sa-help">
						Placeholders: {name}, {store}, {balance}. Sending is one tap per customer on WhatsApp
						— no bulk API, no spam risk to your number.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Template name<input
								v-model="campaignForm.name"
								required
								placeholder="e.g. Eid offer"
						/></label>
						<label class="sa-field"
							>Saved template<select v-model="selectedCampaign">
								<option value="">Use the text below</option>
								<option v-for="c in campaignRows" :key="c.code" :value="c.code">
									{{ c.name }}
								</option>
							</select></label
						>
					</div>
					<label class="sa-field"
						>Message<textarea v-model="campaignForm.message" rows="3" maxlength="1000"></textarea>
					</label>
					<div class="sa-btn-row"><button class="sa-btn sa-btn--soft">Save template</button></div>
				</form>
				<section class="sa-card">
					<h3 class="sa-section-title">{{ segmentLabels[segmentName] }} — WhatsApp list</h3>
					<div v-if="segmentRows.length" class="sa-rows">
						<div v-for="row in segmentRows" :key="row.code" class="sa-row-item">
							<span>
								{{ row.name }} · {{ row.code }}
								<small
									>spent {{ money(row.spent) }} · {{ row.orders }} order(s){{
										row.lastSale ? " · last " + row.lastSale : ""
									}}{{ row.balance ? " · balance " + money(row.balance) : "" }}</small
								>
							</span>
							<a
								v-if="waLink(row.phone, fillTemplate(campaignMessage, row, settings.company))"
								class="sa-btn sa-btn--soft sa-btn--sm"
								target="_blank"
								rel="noopener"
								:href="
									waLink(row.phone, fillTemplate(campaignMessage, row, settings.company))
								"
							>
								<v-icon icon="mdi-whatsapp" />WhatsApp
							</a>
							<span v-else class="sa-help">No phone</span>
						</div>
					</div>
					<p v-else class="sa-help">No customers in this segment yet.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'Rental'">
				<form class="sa-card sa-form" @submit.prevent="act(createRentalItem)">
					<h3 class="sa-section-title"><v-icon icon="mdi-key-outline" />Rental catalogue</h3>
					<div class="sa-grid">
						<label class="sa-field"
							>Item name<input
								v-model="rentalItemForm.name"
								required
								placeholder="e.g. Generator 5kVA"
						/></label>
						<label class="sa-field"
							>Daily rate<input v-model="rentalItemForm.dailyRate" inputmode="decimal" required
						/></label>
						<label class="sa-field"
							>Deposit<input v-model="rentalItemForm.deposit" inputmode="decimal" required
						/></label>
						<label class="sa-field"
							>Units owned<input v-model="rentalItemForm.quantity" inputmode="numeric" required
						/></label>
					</div>
					<div class="sa-btn-row"><button class="sa-btn sa-btn--soft">Add rental item</button></div>
					<div v-if="hireItems.length" class="sa-rows" style="margin-top: 10px">
						<div v-for="item in hireItems" :key="item.code" class="sa-row-item">
							<span
								>{{ item.name
								}}<small
									>{{ money(item.dailyRateAmount) }}/day · deposit
									{{ money(item.depositAmount) }}</small
								></span
							>
							<strong>{{ item.available }}/{{ item.owned }} available</strong>
						</div>
					</div>
				</form>
				<form class="sa-card sa-form" @submit.prevent="act(createRental)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-calendar-arrow-right-outline" />Check out rental
					</h3>
					<p class="sa-help">
						The deposit is held as a liability (Rental Deposits) and refunded or applied to
						charges at return. Late days bill at the daily rate.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Customer<select v-model="rentalForm.customer" required>
								<option value="">Select customer</option>
								<option v-for="c in customers" :key="c.code" :value="c.code">
									{{ c.name }} · {{ c.code }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Rental item<select v-model="rentalForm.rentalItem" required>
								<option value="">Select item</option>
								<option v-for="item in hireItems" :key="item.code" :value="item.code">
									{{ item.name }} ({{ item.available }} available)
								</option>
							</select></label
						>
						<label class="sa-field"
							>Quantity<input v-model="rentalForm.quantity" inputmode="numeric" required
						/></label>
						<label class="sa-field"
							>Start date<input v-model="rentalForm.startDate" type="date" required
						/></label>
						<label class="sa-field"
							>Due date<input v-model="rentalForm.dueDate" type="date" required
						/></label>
						<label class="sa-field"
							>Deposit received<input
								v-model="rentalForm.deposit"
								inputmode="decimal"
								placeholder="Catalogue deposit if blank"
						/></label>
						<label class="sa-field"
							>Deposit method<select v-model="rentalForm.depositMethod">
								<option>{{ settings.cash }}</option>
								<option v-if="settings.bank">{{ settings.bank }}</option>
							</select></label
						>
					</div>
					<div class="sa-btn-row"><button class="sa-btn">Check out</button></div>
				</form>
				<section class="sa-card">
					<div v-if="filtered(hireContracts).length" class="sa-rows">
						<div v-for="row in filtered(hireContracts)" :key="row.reference" class="sa-row-item">
							<span>
								{{ row.reference }} · {{ customerName(row.customer) }} · {{ row.itemName }}
								<small>
									{{ row.startDate }} → due {{ row.dueDate }} · deposit
									{{ money(row.depositAmount) }} · rent due {{ money(row.rentDue) }}
									<template v-if="row.derivedStatus === 'Overdue'">
										·
										<strong class="sa-owing"
											>{{ row.lateDays }} day(s) late, fee
											{{ money(row.lateFee) }}</strong
										></template
									>
									<template v-if="row.status === 'Returned'">
										· returned {{ row.returnDate }} · charges
										{{ money(Number(row.charges)) }} · refund
										{{ money(Number(row.refund)) }}</template
									>
								</small>
							</span>
							<strong>{{ row.derivedStatus }}</strong>
							<form
								v-if="row.status === 'Out'"
								class="sa-grid"
								style="flex-basis: 100%"
								@submit.prevent="act(() => returnRental(row))"
							>
								<label class="sa-field"
									>Return date<input
										:value="returnEdit[row.reference]?.returnDate || today()"
										type="date"
										@input="
											returnEdit[row.reference] = {
												returnDate: ($event.target as HTMLInputElement).value,
												charges:
													returnEdit[row.reference]?.charges ?? String(row.rentDue),
												method: returnEdit[row.reference]?.method || settings.cash,
											}
										"
								/></label>
								<label class="sa-field"
									>Total charges (rent + late + extras)<input
										:value="returnEdit[row.reference]?.charges ?? String(row.rentDue)"
										inputmode="decimal"
										@input="
											returnEdit[row.reference] = {
												returnDate: returnEdit[row.reference]?.returnDate || today(),
												charges: ($event.target as HTMLInputElement).value,
												method: returnEdit[row.reference]?.method || settings.cash,
											}
										"
								/></label>
								<label class="sa-field"
									>Extra due paid by<select
										:value="returnEdit[row.reference]?.method || settings.cash"
										@change="
											returnEdit[row.reference] = {
												returnDate: returnEdit[row.reference]?.returnDate || today(),
												charges:
													returnEdit[row.reference]?.charges ?? String(row.rentDue),
												method: ($event.target as HTMLSelectElement).value,
											}
										"
									>
										<option>{{ settings.cash }}</option>
										<option v-if="settings.bank">{{ settings.bank }}</option>
										<option>Credit</option>
									</select></label
								>
								<button class="sa-btn sa-btn--sm" style="align-self: end">
									Return + settle deposit
								</button>
							</form>
						</div>
					</div>
					<p v-else class="sa-help">No rentals yet.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'Recurring'">
				<form class="sa-card sa-form" @submit.prevent="act(createRecurring)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-autorenew" />New subscription / recurring invoice
					</h3>
					<p class="sa-help">
						Weekly or monthly billing for one customer: either a fixed amount with a description,
						or a stock item (priced from the price list, stock deducted). Generating posts a khata
						credit invoice and advances the next due date.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Customer<select v-model="recurringForm.customer" required>
								<option value="">Select customer</option>
								<option v-for="c in customers" :key="c.code" :value="c.code">
									{{ c.name }} · {{ c.code }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Description<input
								v-model="recurringForm.description"
								placeholder="e.g. Monthly water delivery"
						/></label>
						<label class="sa-field"
							>Amount (fixed)<input v-model="recurringForm.amount" inputmode="decimal"
						/></label>
						<label class="sa-field"
							>Or stock item<select v-model="recurringForm.item">
								<option value="">— fixed amount —</option>
								<option v-for="item in stockItems" :key="item.code" :value="item.code">
									{{ item.name }} · {{ item.code }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Quantity<input v-model="recurringForm.quantity" inputmode="decimal"
						/></label>
						<label class="sa-field"
							>Cycle<select v-model="recurringForm.cycle">
								<option>Monthly</option>
								<option>Weekly</option>
							</select></label
						>
						<label class="sa-field"
							>Next due<input v-model="recurringForm.nextDue" type="date" required
						/></label>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn"><v-icon icon="mdi-autorenew" />Save subscription</button>
					</div>
				</form>
				<section class="sa-card">
					<div v-if="filtered(subscriptions).length" class="sa-rows">
						<div v-for="row in filtered(subscriptions)" :key="row.reference" class="sa-row-item">
							<span>
								{{ row.reference }} · {{ customerName(row.customer) }} ·
								{{
									row.description ||
									row.lines.map((l: any) => l.item + " × " + l.quantity).join(", ")
								}}
								<small>
									{{ row.cycle }} · next due {{ row.nextDue
									}}{{ row.amountValue ? " · " + money(row.amountValue) : "" }}
									<template v-if="row.overdue">
										· <strong class="sa-owing">overdue</strong></template
									>
									<template v-else-if="row.due"> · <strong>due now</strong></template>
								</small>
							</span>
							<strong>{{ row.status }}</strong>
							<span class="sa-btn-row">
								<button
									v-if="row.due"
									class="sa-btn sa-btn--sm"
									@click="act(() => generateRecurring(row))"
								>
									Generate invoice
								</button>
								<button
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="act(() => toggleRecurring(row))"
								>
									{{ row.status === "Active" ? "Pause" : "Resume" }}
								</button>
							</span>
						</div>
					</div>
					<p v-else class="sa-help">No subscriptions yet.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'Online store'">
				<section class="sa-card">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-storefront-outline" />Online store (file sync)
					</h3>
					<p class="sa-help">
						File-based sync — no live API keys in the till. Export the product feed and upload it
						to your WooCommerce/Shopify store; export orders from the shop and import them here
						(stock deducted, paid to Bank, duplicate order IDs skipped); export stock levels back
						after selling. Prices come from the {{ settings.priceList }} price list.
					</p>
					<div class="sa-btn-row" style="margin-top: 10px">
						<button
							class="sa-btn sa-btn--soft"
							@click="
								downloadFile('woocommerce-products.csv', wooCommerceCsv(entries, settings))
							"
						>
							WooCommerce CSV
						</button>
						<button
							class="sa-btn sa-btn--soft"
							@click="downloadFile('shopify-products.csv', shopifyCsv(entries, settings))"
						>
							Shopify CSV
						</button>
						<button
							class="sa-btn sa-btn--soft"
							@click="
								downloadFile(
									'catalog.json',
									catalogJson(entries, settings),
									'application/json',
								)
							"
						>
							Catalog JSON
						</button>
						<button
							class="sa-btn sa-btn--soft"
							@click="downloadFile('stock-sync.csv', stockSyncCsv(entries, settings))"
						>
							Stock sync CSV
						</button>
					</div>
				</section>
				<section class="sa-card sa-form">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-file-import-outline" />Import online orders
					</h3>
					<p class="sa-help">
						CSV with headers
						<code class="sa-code">order_id,customer,phone,sku,quantity,price</code> — one row per
						line, order/customer/phone repeat. SKU must match an item code. Re-importing the same
						file is safe: known order IDs are skipped.
					</p>
					<label class="sa-field"
						>Orders CSV<input
							aria-label="Orders CSV"
							type="file"
							accept=".csv"
							@change="importOnlineOrders"
					/></label>
				</section>
			</template>
		</fieldset>
	</section>
</template>
<style scoped>
section,
fieldset {
	min-width: 0;
}
/* Job/rental rows carry an inline form; wrap instead of overflowing
   on narrow screens. */
.sa-row-item {
	flex-wrap: wrap;
}
.sa-row-item > span {
	min-width: 0;
}
.sa-row-item small {
	display: block;
}
.sa-row-item > form {
	min-width: 0;
}
@media print {
	.sa-card:not(.sa-job-slip) {
		display: none;
	}
}
</style>
