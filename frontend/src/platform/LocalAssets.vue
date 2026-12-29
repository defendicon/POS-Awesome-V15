<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { TerminalHost } from "./terminalHost";
import { assetRegister, depreciationRun, depreciationSchedule } from "../offline/terminal/backoffice.mjs";
import { chartOfAccounts } from "../offline/terminal/accounting.mjs";

// Fixed assets: register, monthly straight-line depreciation run,
// book-value report and disposal with gain/loss. Postings are
// derived in accounting.mjs; Depreciation and AssetDisposals are
// append-only records.
const props = defineProps<{ host: TerminalHost; settings: Record<string, any> }>();

const entries = ref<any[]>([]);
const revision = ref(-1);
const busy = ref(false);
const message = ref("");
const query = ref("");
const today = () =>
	new Intl.DateTimeFormat("sv-SE", { timeZone: props.settings.timezone }).format(new Date());
const money = (n: number) => Number(n || 0).toFixed(props.settings.precision);
const assets = computed(() => assetRegister(entries.value, props.settings.precision));
const filtered = computed(() =>
	assets.value.filter((r: any) =>
		JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? String(v) : v))
			.toLowerCase()
			.includes(query.value.toLowerCase()),
	),
);
const totals = computed(() => ({
	cost: assets.value.filter((a: any) => !a.disposed).reduce((sum: number, a: any) => sum + a.costAmount, 0),
	accumulated: assets.value
		.filter((a: any) => !a.disposed)
		.reduce((sum: number, a: any) => sum + a.accumulated, 0),
	bookValue: assets.value
		.filter((a: any) => !a.disposed)
		.reduce((sum: number, a: any) => sum + a.bookValue, 0),
}));
const accountChoices = computed(() =>
	chartOfAccounts(entries.value)
		.filter((a: any) => a.type === "Asset")
		.map((a: any) => a.name),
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
	if (result.error || !result.value) throw Error(result.error || "Unable to open Assets.");
	const book = result.value as any;
	entries.value = book.entries;
	revision.value = book.revision;
}
async function save(kind: string, rows: any[], update = false) {
	const result = await props.host.standalone!({
		op: "records",
		kind,
		revision: revision.value,
		rows: JSON.parse(JSON.stringify(rows)),
		update,
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to save.");
	const book = result.value as any;
	entries.value = book.entries;
	revision.value = book.revision;
}

// Register
const blankAsset = () => ({
	code: "",
	name: "",
	purchaseDate: today(),
	cost: "",
	salvage: "0",
	lifeMonths: "60",
	account: "Fixed Assets",
	method: props.settings.cash,
	status: "Active",
});
const assetForm = ref(blankAsset());
const editingAsset = ref(false);
async function saveAsset() {
	const row = { ...assetForm.value };
	if (!row.code.trim()) row.code = "AST-" + (revision.value + 1);
	await save("Assets", [row], editingAsset.value);
	message.value = "Asset " + row.name + " saved.";
	assetForm.value = blankAsset();
	editingAsset.value = false;
}
function editAsset(row: any) {
	assetForm.value = { ...blankAsset(), ...row };
	editingAsset.value = true;
}

// Depreciation run
const runMonth = ref(today().slice(0, 7));
const runRows = computed(() => depreciationRun(entries.value, runMonth.value, props.settings.precision));
const runTotal = computed(() => runRows.value.reduce((sum: number, r: any) => sum + r.amount, 0));
async function runDepreciation() {
	if (!runRows.value.length) throw Error("Nothing to depreciate for " + runMonth.value + ".");
	if (
		!window.confirm(
			"Post depreciation for " +
				runMonth.value +
				"? " +
				runRows.value.length +
				" asset(s), total " +
				money(runTotal.value) +
				" (Dr Depreciation Expense, Cr Accumulated Depreciation).",
		)
	)
		return;
	await save(
		"Depreciation",
		runRows.value.map((r: any) => ({
			reference: "DEP-" + runMonth.value + "-" + r.asset,
			date: today(),
			asset: r.asset,
			month: runMonth.value,
			amount: r.amountText,
		})),
	);
	message.value = "Depreciation posted for " + runMonth.value + ".";
}

// Schedule + disposal
const selected = ref<any>();
const schedule = computed(() =>
	selected.value ? depreciationSchedule(selected.value, props.settings.precision) : [],
);
const disposalForm = ref({ proceeds: "0", method: props.settings.cash, date: today(), remarks: "" });
async function disposeAsset() {
	if (!selected.value) throw Error("Select an asset first.");
	if (
		!window.confirm(
			"Dispose " +
				selected.value.name +
				" for " +
				money(Number(disposalForm.value.proceeds)) +
				"? Book value is " +
				money(selected.value.bookValue) +
				"; the difference posts as gain/loss. This cannot be undone.",
		)
	)
		return;
	await save("AssetDisposals", [
		{
			reference: "DISP-" + selected.value.code,
			date: disposalForm.value.date,
			asset: selected.value.code,
			proceeds: disposalForm.value.proceeds,
			method: disposalForm.value.method,
			remarks: disposalForm.value.remarks,
		},
	]);
	// Mirror the derived status on the register row.
	const row = entries.value.find((r) => r.kind === "Assets" && r.code === selected.value.code);
	if (row) await save("Assets", [{ ...row, status: "Disposed" }], true);
	message.value = "Asset " + selected.value.name + " disposed.";
	selected.value = undefined;
}

onMounted(() => act(load));
</script>
<template>
	<section class="sa-form">
		<fieldset :disabled="busy" class="sa-form">
			<div class="sa-card">
				<div class="sa-card-head">
					<div>
						<h3 class="sa-section-title">
							<v-icon icon="mdi-office-building-outline" />Fixed assets
						</h3>
						<p class="sa-help" style="margin-top: 6px">
							Register, monthly depreciation and book value. Method Payable buys on credit;
							Opening is for assets owned before this book started.
						</p>
					</div>
					<button class="sa-btn sa-btn--ghost" @click="act(load)">
						<v-icon icon="mdi-refresh" />Refresh
					</button>
				</div>
				<div class="sa-stats" style="margin-top: 12px">
					<div class="sa-stat">
						<small>Total cost (active)</small><strong>{{ money(totals.cost) }}</strong>
					</div>
					<div class="sa-stat">
						<small>Accumulated depreciation</small
						><strong>{{ money(totals.accumulated) }}</strong>
					</div>
					<div class="sa-stat">
						<small>Book value</small><strong>{{ money(totals.bookValue) }}</strong>
					</div>
				</div>
				<p v-if="busy || message" role="status" class="sa-help" style="margin-top: 10px">
					{{ busy ? "Working…" : message }}
				</p>
				<div class="sa-search-inline" style="margin-top: 10px">
					<v-icon icon="mdi-magnify" />
					<input v-model="query" placeholder="Search list" type="search" aria-label="Search list" />
				</div>
			</div>

			<template v-if="revision >= 0">
				<form class="sa-card sa-form" @submit.prevent="act(saveAsset)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-plus-circle-outline" />{{
							editingAsset ? "Edit asset" : "New asset"
						}}
					</h3>
					<div class="sa-grid">
						<label class="sa-field"
							>Code (optional)<input
								v-model="assetForm.code"
								:disabled="editingAsset"
								placeholder="AST-…"
						/></label>
						<label class="sa-field"
							>Name<input v-model="assetForm.name" required maxlength="80"
						/></label>
						<label class="sa-field"
							>Purchase date<input v-model="assetForm.purchaseDate" type="date" required
						/></label>
						<label class="sa-field"
							>Cost<input v-model="assetForm.cost" inputmode="decimal" required
						/></label>
						<label class="sa-field"
							>Salvage value<input v-model="assetForm.salvage" inputmode="decimal" required
						/></label>
						<label class="sa-field"
							>Life (months)<input
								v-model="assetForm.lifeMonths"
								type="number"
								min="1"
								max="600"
								required
						/></label>
						<label class="sa-field"
							>Account<select v-model="assetForm.account">
								<option v-for="name in accountChoices" :key="name">{{ name }}</option>
							</select></label
						>
						<label class="sa-field"
							>Paid by<select v-model="assetForm.method">
								<option>{{ settings.cash }}</option>
								<option v-if="settings.bank">{{ settings.bank }}</option>
								<option>Payable</option>
								<option>Opening</option>
							</select></label
						>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn"><v-icon icon="mdi-content-save-outline" />Save asset</button>
						<button
							v-if="editingAsset"
							type="button"
							class="sa-btn sa-btn--ghost"
							@click="
								assetForm = blankAsset();
								editingAsset = false;
							"
						>
							Cancel
						</button>
					</div>
				</form>

				<form class="sa-card sa-form" @submit.prevent="act(runDepreciation)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-trending-down" />Monthly depreciation run
					</h3>
					<p class="sa-help">
						Straight line from the purchase month: (cost − salvage) ÷ life months, exact to the
						paisa over the life. Already-charged assets are skipped.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Month<input v-model="runMonth" type="month" required
						/></label>
					</div>
					<div v-if="runRows.length" class="sa-rows">
						<div v-for="row in runRows" :key="row.asset" class="sa-row-item">
							<span>{{ row.name }} · {{ row.asset }}</span
							><strong>{{ money(row.amount) }}</strong>
						</div>
					</div>
					<p v-else class="sa-help">Nothing due for {{ runMonth }}.</p>
					<div class="sa-btn-row">
						<button class="sa-btn" :disabled="!runRows.length">
							<v-icon icon="mdi-trending-down" />Run depreciation · {{ money(runTotal) }}
						</button>
					</div>
				</form>

				<section class="sa-card">
					<h3 class="sa-section-title">Book value report</h3>
					<div v-if="filtered.length" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Action</th>
									<th>Asset</th>
									<th>Purchased</th>
									<th>Cost</th>
									<th>Accumulated</th>
									<th>Book value</th>
									<th>Life</th>
									<th>Status</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="row in filtered" :key="row.code">
									<td>
										<span class="sa-btn-row">
											<button
												v-if="!row.disposed"
												class="sa-btn sa-btn--soft sa-btn--sm"
												@click="editAsset(row)"
											>
												Edit
											</button>
											<button
												class="sa-btn sa-btn--ghost sa-btn--sm"
												@click="
													selected = selected?.code === row.code ? undefined : row
												"
											>
												Schedule
											</button>
										</span>
									</td>
									<td>{{ row.name }} · {{ row.code }}</td>
									<td>{{ row.purchaseDate }}</td>
									<td>{{ money(row.costAmount) }}</td>
									<td>{{ money(row.accumulated) }}</td>
									<td>
										<strong>{{ money(row.bookValue) }}</strong>
									</td>
									<td>{{ row.lifeMonths }} mo</td>
									<td>
										{{ row.status
										}}{{ row.disposed ? " · proceeds " + money(row.proceeds) : "" }}
									</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p v-else class="sa-help">No fixed assets yet. Add one above.</p>

					<template v-if="selected">
						<h3 class="sa-section-title" style="margin-top: 16px">
							Depreciation schedule · {{ selected.name }}
						</h3>
						<div class="sa-table-wrap">
							<table class="sa-table">
								<thead>
									<tr>
										<th>Month</th>
										<th>Charge</th>
										<th>Accumulated</th>
										<th>Book value</th>
									</tr>
								</thead>
								<tbody>
									<tr v-for="row in schedule" :key="row.month">
										<td>{{ row.month }}</td>
										<td>{{ money(row.amount) }}</td>
										<td>{{ money(row.accumulated) }}</td>
										<td>{{ money(row.bookValue) }}</td>
									</tr>
								</tbody>
							</table>
						</div>
						<form
							v-if="!selected.disposed"
							class="sa-form"
							style="margin-top: 16px"
							@submit.prevent="act(disposeAsset)"
						>
							<h3 class="sa-section-title">Dispose {{ selected.name }}</h3>
							<p class="sa-help">
								Proceeds plus accumulated depreciation clear the cost; any difference posts as
								Gain/Loss on Asset Disposal.
							</p>
							<div class="sa-grid">
								<label class="sa-field"
									>Sale proceeds<input
										v-model="disposalForm.proceeds"
										inputmode="decimal"
										required
								/></label>
								<label class="sa-field"
									>Method<select v-model="disposalForm.method">
										<option>{{ settings.cash }}</option>
										<option v-if="settings.bank">{{ settings.bank }}</option>
									</select></label
								>
								<label class="sa-field"
									>Date<input v-model="disposalForm.date" type="date" required
								/></label>
								<label class="sa-field"
									>Remarks<input v-model="disposalForm.remarks" maxlength="120"
								/></label>
							</div>
							<div class="sa-btn-row">
								<button class="sa-btn sa-btn--danger">Dispose asset</button>
							</div>
						</form>
					</template>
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
</style>
