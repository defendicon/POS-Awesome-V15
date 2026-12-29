<script setup lang="ts">
import { computed, ref, onMounted } from "vue";
import type { TerminalHost } from "./terminalHost";
import LocalReports from "./LocalReports.vue";
import { columns, inventory, optionalFields } from "../offline/terminal/records.mjs";
import { chartOfAccounts } from "../offline/terminal/accounting.mjs";
const props = defineProps<{ host: TerminalHost; settings: Record<string, any> }>();
type Row = Record<string, string>;
const views = {
	...columns,
	Reports: "",
	Inventory: "item name unit barcode quantity",
	Ledger: "date item unit type reference supplier change balance reason by",
};
const kind = ref<keyof typeof views>("Items"),
	fields = computed(() => views[kind.value].split(" "));
const report = computed(() => kind.value === "Inventory" || kind.value === "Ledger");
const lines = ref<Row[]>([]);
const limit = ref(100);
const purchaseRows = computed(() => [form.value, ...lines.value.map((line) => ({ ...form.value, ...line }))]);

const entries = ref<Row[]>([]),
	revision = ref(-1),
	form = ref<Row>({}),
	pending = ref<Row[]>([]),
	query = ref(""),
	message = ref(""),
	busy = ref(false),
	editing = ref(false);
const stock = computed(() => inventory(entries.value));
const source = computed<Row[]>(() => {
	const k = kind.value;
	if (k === "Ledger" || k === "Inventory") return stock.value[k] as Row[];
	return entries.value
		.filter((r) => r.kind === k)
		.map((r) =>
			k === "Purchases" && r.outstanding != null
				? { ...r, invoiceTotal: r.invoiceTotal ?? r.total! }
				: r,
		);
});
const history = computed(() =>
	source.value
		.filter((r) => Object.values(r).join(" ").toLowerCase().includes(query.value.toLowerCase()))
		.reverse(),
);
const headers = computed(() =>
	kind.value === "Purchases"
		? [...fields.value, "total", "invoiceTotal", "outstanding", "received"]
		: fields.value,
);
const transaction = computed(
	() =>
		report.value || ["Purchases", "Expenses", "Opening", "Adjustments", "Payments"].includes(kind.value),
);
const choices = computed<Record<string, string[]>>(() => ({
	direction: ["In", "Out"],
	partyType: ["Customer", "Supplier"],
	party: entries.value
		.filter((r) => r.kind === (form.value.partyType === "Supplier" ? "Suppliers" : "Customers"))
		.map((r) => r.code!),
	account: [
		...new Set([
			...entries.value.filter((r) => r.kind === "Expenses").map((r) => r.account!),
			...chartOfAccounts(entries.value)
				.filter((a: any) => a.type === "Expense")
				.map((a: any) => a.name),
		]),
	],
	type: ["Asset", "Liability", "Equity", "Income", "Expense"],
	debitAccount: chartOfAccounts(entries.value).map((a: any) => a.name),
	creditAccount: chartOfAccounts(entries.value).map((a: any) => a.name),
	brand: [...new Set(entries.value.filter((r) => r.brand).map((r) => r.brand!))],
	method: [props.settings.cash, props.settings.bank].filter(Boolean),
	supplier: entries.value.filter((r) => r.kind === "Suppliers").map((r) => r.code!),
	item: entries.value.filter((r) => r.kind === "Items").map((r) => r.code!),
	unit: entries.value
		.filter(
			(r) =>
				["Items", "Units"].includes(r.kind!) &&
				(r.code || r.item)!.toLowerCase() === form.value.item?.toLowerCase(),
		)
		.map((r) => r.unit!),
	list: [...new Set([props.settings.priceList, ...entries.value.filter((r) => r.list).map((r) => r.list)])],
}));
function clear() {
	const date = new Intl.DateTimeFormat("sv-SE", { timeZone: props.settings.timezone }).format(new Date());
	form.value = {
		method: props.settings.cash,
		date,
		list: props.settings.priceList,
		paid: "0",
		partyType: "Customer",
	};
	lines.value = [];
	limit.value = 100;
	pending.value = [];
	editing.value = false;
	message.value = "";
	query.value = "";
}
async function request(rows?: Row[], preview = false) {
	const result = await props.host.standalone!({
		op: "records",
		kind: kind.value,
		revision: revision.value,
		rows: rows && JSON.parse(JSON.stringify(rows)),
		preview,
		update: editing.value,
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to open records");
	if (preview) {
		pending.value = rows!;
		return;
	}
	const book = result.value as { entries: Row[]; revision: number };
	entries.value = book.entries;
	revision.value = book.revision;
	clear();
	if (rows) message.value = rows.length + " saved locally.";
}
async function act(fn: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		await fn();
	} catch (e) {
		message.value = e instanceof Error ? e.message : "Unable to read data";
	} finally {
		busy.value = false;
	}
}
async function upload(event: Event) {
	const input = event.target as HTMLInputElement,
		file = input.files?.[0];
	input.value = "";
	if (!file) return;
	await act(async () => {
		clear();
		if (file.size > 2000000) throw Error("Maximum file size is 2 MB.");
		const table: unknown[][] = /\.xlsx$/i.test(file.name)
			? await (await import("read-excel-file")).default(file)
			: (await import("csv-parse/browser/esm/sync")).parse(await file.text(), {
					bom: true,
					skip_empty_lines: true,
				});
		const head = table.shift()?.map((x) => String(x).trim().toLowerCase()) || [];
		const required = fields.value.filter((f) => !optionalFields.includes(f));
		if (!head.every((h) => fields.value.includes(h)) || !required.every((f) => head.includes(f)))
			throw Error("Use the column headings shown below.");
		await request(
			table.map((row) =>
				Object.fromEntries(
					head.map((h, i) => [
						h,
						row[i] instanceof Date ? row[i].toISOString().slice(0, 10) : String(row[i] ?? ""),
					]),
				),
			),
			true,
		);
	});
}
onMounted(() => act(() => request()));
</script>
<template>
	<section class="sa-form">
		<fieldset :disabled="busy" class="sa-form">
			<div class="sa-card">
				<div class="sa-card-head">
					<div>
						<h2 class="sa-section-title"><v-icon icon="mdi-clipboard-list-outline" />Records</h2>
						<p class="sa-help" style="margin-top: 6px">
							{{ settings.warehouse }} · {{ settings.currency }} · Local only
						</p>
					</div>
					<div class="sa-toolbar">
						<label class="sa-field" style="min-width: 190px"
							>Record type<select aria-label="Record type" v-model="kind" @change="clear">
								<option v-for="(_, k) in views" :key="k">{{ k }}</option>
							</select></label
						>
						<button class="sa-btn sa-btn--ghost" @click="act(() => request())">
							<v-icon icon="mdi-refresh" />Refresh
						</button>
					</div>
				</div>
				<p v-if="kind === 'Purchases'" class="sa-help">
					Enter payment once for the entire invoice. Total is per line. Received is in base units.
					For imports repeat the same payment, supplier, reference and date on each line.
				</p>
				<p v-if="kind === 'Payments'" class="sa-help">
					Khata payments: money received from a customer or paid to a supplier. Party is the
					customer/supplier code. Payments cannot be edited; record a correcting payment instead.
				</p>
				<p v-if="kind === 'Customers'" class="sa-help">
					Optional: address, creditLimit (blank = unlimited, 0 = no credit) and openingBalance
					(udhaar already owed when you start).
				</p>
				<p v-if="kind === 'Purchases'" class="sa-help">
					Optional tax is the input tax included in the line total; it is claimed in the tax report
					and excluded from stock cost. Leave blank if the supplier charged no tax.
				</p>
				<p v-if="kind === 'Accounts'" class="sa-help">
					Custom chart-of-accounts entries for the Accounting page. Seeded accounts (Cash in Hand,
					Bank, Sales, …) already exist; opening balance posts against Opening Balance Equity.
				</p>
				<p v-if="kind === 'Journals'" class="sa-help">
					Manual journal vouchers for drawings, capital, loans and corrections. Accounts must exist
					in the chart; vouchers cannot be edited.
				</p>
				<p v-if="kind === 'Items'" class="sa-help">
					Optional: reorderLevel for low-stock alerts and brand.
				</p>
				<p v-if="kind === 'Units'" class="sa-help">
					Factor is the number of base units in one alternate unit.
				</p>
				<p v-if="kind === 'Opening'" class="sa-help">
					One opening per item. Use a date before or on its first receipt.
				</p>
				<p v-if="kind === 'Adjustments'" class="sa-help">
					Choose In to increase or Out to decrease stock. Enter a positive quantity and a reason.
				</p>
				<p v-if="report" class="sa-help">
					Base units · all posted dates ·
					{{ kind === "Ledger" ? "Running balance per item, newest first" : "Current quantities" }}
				</p>
				<p
					v-if="busy || message"
					role="status"
					:class="message.includes('saved') ? 'sa-notice' : 'sa-help'"
				>
					{{ busy ? "Working…" : message }}
				</p>
			</div>

			<LocalReports
				v-if="revision >= 0 && kind === 'Reports'"
				:entries="entries"
				:precision="settings.precision"
			/>

			<template v-else-if="revision >= 0">
				<section v-if="pending.length" class="sa-card">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-file-import-outline" />{{ pending.length }} validated · first five
						rows
					</h3>
					<div class="sa-rows">
						<p class="sa-row-item" v-for="(row, i) in pending.slice(0, 5)" :key="i">
							{{ fields.map((f) => row[f]).join(" · ") }}
						</p>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn" @click="act(() => request(pending))">
							<v-icon icon="mdi-check" />Confirm import
						</button>
						<button class="sa-btn sa-btn--ghost" @click="clear">Cancel</button>
					</div>
				</section>

				<template v-else-if="!report">
					<form
						class="sa-card sa-form"
						@submit.prevent="act(() => request(kind === 'Purchases' ? purchaseRows : [form]))"
					>
						<h3 class="sa-section-title">
							<v-icon :icon="editing ? 'mdi-pencil-outline' : 'mdi-plus-circle-outline'" />{{
								editing ? "Edit " + kind : "New " + kind
							}}
						</h3>
						<div class="sa-grid">
							<label class="sa-field" v-for="field in fields" :key="field"
								>{{ field }}
								<select
									v-if="['method', 'direction', 'partyType', 'type'].includes(field)"
									v-model="form[field]"
								>
									<option v-for="m in choices[field]" :key="m">{{ m }}</option>
								</select>
								<template v-else
									><input
										v-model="form[field]"
										:type="field === 'date' ? 'date' : 'text'"
										:list="'choices-' + field"
										:disabled="
											editing &&
											['code', 'item', 'unit', 'list'].includes(field) &&
											!(field === 'list' && kind === 'Customers')
										" />
									<datalist :id="'choices-' + field">
										<option v-for="x in choices[field]" :key="x" :value="x" /></datalist
								></template>
							</label>
						</div>
						<template v-if="kind === 'Purchases'">
							<div v-for="(line, i) in lines" :key="i" class="extra">
								<strong>Line {{ i + 2 }}</strong>
								<label
									class="sa-field"
									v-for="f in ['item', 'unit', 'quantity', 'rate', 'tax']"
									:key="f"
									>{{ f }}
									<input
										v-model="line[f]"
										:list="f === 'item' ? 'choices-item' : undefined"
										required
								/></label>
								<button
									type="button"
									class="sa-btn sa-btn--danger sa-btn--sm"
									@click="lines.splice(i, 1)"
								>
									Remove line
								</button>
							</div>
							<div>
								<button
									type="button"
									class="sa-btn sa-btn--soft"
									@click="
										lines.push({ item: '', unit: '', quantity: '', rate: '', tax: '' })
									"
								>
									<v-icon icon="mdi-plus" />Add purchase line
								</button>
							</div>
						</template>
						<div class="sa-btn-row">
							<button class="sa-btn">
								<v-icon icon="mdi-content-save-outline" />{{
									editing ? "Update record" : "Save record"
								}}
							</button>
							<button type="button" class="sa-btn sa-btn--ghost" @click="clear">Clear</button>
						</div>
					</form>

					<details class="sa-details">
						<summary><v-icon icon="mdi-file-import-outline" />Import Excel or CSV</summary>
						<div class="sa-details-body">
							<p class="sa-help">First sheet · exact headers · text codes · YYYY-MM-DD dates</p>
							<code class="sa-code">{{ fields.join(",") }}</code>
							<label class="sa-field"
								>Import file<input
									aria-label="Import file"
									type="file"
									accept=".xlsx,.csv"
									@change="upload"
							/></label>
						</div>
					</details>
				</template>

				<section class="sa-card">
					<div class="sa-toolbar">
						<div class="sa-search-inline">
							<v-icon icon="mdi-magnify" />
							<input v-model="query" placeholder="Search records" type="search" />
						</div>
						<span class="sa-chip"
							>{{ history.length }} matches · {{ Math.min(history.length, limit) }} shown</span
						>
						<button
							v-if="history.length > limit"
							class="sa-btn sa-btn--ghost"
							@click="limit += 100"
						>
							Show more
						</button>
					</div>
					<div v-if="history.length" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th v-if="!transaction">Action</th>
									<th v-for="h in headers" :key="h">{{ h }}</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="(r, i) in history.slice(0, limit)" :key="i">
									<td v-if="!transaction">
										<button
											class="sa-btn sa-btn--soft"
											:disabled="!!pending.length"
											@click="
												form = { ...r };
												editing = true;
												message = '';
											"
										>
											Edit
										</button>
									</td>
									<td v-for="h in headers" :key="h">{{ r[h] }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<div v-else class="sa-empty">
						<v-icon icon="mdi-clipboard-list-outline" />
						<p style="margin: 0">Nothing here yet. Add a record above or import a file.</p>
					</div>
				</section>
			</template>

			<div v-else class="sa-card">
				<p class="sa-loading" role="status"><span class="sa-spinner" />Opening records…</p>
			</div>
		</fieldset>
	</section>
</template>
<style scoped>
.extra {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(140px, 100%), 1fr));
	gap: 12px;
	align-items: end;
	border-top: 1px dashed var(--sa-border);
	padding-top: 16px;
}
.extra > strong {
	align-self: center;
}
section,
fieldset {
	min-width: 0;
}
</style>
