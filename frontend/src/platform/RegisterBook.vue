<script setup lang="ts">
import { computed, ref, onMounted } from "vue";
import type { TerminalHost } from "./terminalHost";
import LocalReports from "./LocalReports.vue";
import { columns, inventory } from "../offline/terminal/records.mjs";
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
const purchaseRows = computed(() => [
	form.value,
	...lines.value.map((line) => ({ ...form.value, ...line })),
]);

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
	() => report.value || ["Purchases", "Expenses", "Opening", "Adjustments"].includes(kind.value),
);
const choices = computed<Record<string, string[]>>(() => ({
	direction: ["In", "Out"],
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
	list: [
		...new Set([props.settings.priceList, ...entries.value.filter((r) => r.list).map((r) => r.list)]),
	],
}));
function clear() {
	const date = new Intl.DateTimeFormat("sv-SE", { timeZone: props.settings.timezone }).format(
		new Date(),
	);
	form.value = { method: props.settings.cash, date, list: props.settings.priceList, paid: "0" };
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
		if (head.length !== fields.value.length || !fields.value.every((f) => head.includes(f)))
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
	<section>
		<fieldset :disabled="busy">
			<div class="tools">
				<select aria-label="Record type" v-model="kind" @change="clear">
					<option v-for="(_, k) in views" :key="k">{{ k }}</option></select
				><button @click="act(() => request())">Refresh</button>
			</div>
			<p>{{ settings.warehouse }} · {{ settings.currency }} · Local only</p>
			<p v-if="kind === 'Purchases'">
				Enter payment once for the entire invoice. Total is per line. Received is in base units.
				For imports repeat the same payment, supplier, reference and date on each line.
			</p>
			<p v-if="kind === 'Units'">Factor is the number of base units in one alternate unit.</p>
			<p v-if="kind === 'Opening'">
				One opening per item. Use a date before or on its first receipt.
			</p>
			<p v-if="kind === 'Adjustments'">
				Choose In to increase or Out to decrease stock. Enter a positive quantity and a reason.
			</p>
			<p v-if="report">
				Base units · all posted dates ·
				{{ kind === "Ledger" ? "Running balance per item, newest first" : "Current quantities" }}
			</p>
			<p role="status">{{ busy ? "Working…" : message }}</p>
			<LocalReports
				v-if="revision >= 0 && kind === 'Reports'"
				:entries="entries"
				:precision="settings.precision"
			/>
			<template v-else-if="revision >= 0">
				<template v-if="pending.length">
					<strong>{{ pending.length }} validated · first five rows</strong>
					<p v-for="(row, i) in pending.slice(0, 5)" :key="i">
						{{ fields.map((f) => row[f]).join(" · ") }}
					</p>
					<button @click="act(() => request(pending))">Confirm import</button>
					<button @click="clear">Cancel</button>
				</template>
				<template v-else-if="!report">
					<form
						@submit.prevent="act(() => request(kind === 'Purchases' ? purchaseRows : [form]))"
					>
						<label v-for="field in fields" :key="field"
							>{{ field }}
							<select
								v-if="field === 'method' || field === 'direction'"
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
						<template v-if="kind === 'Purchases'">
							<div v-for="(line, i) in lines" :key="i" class="extra">
								<strong>Line {{ i + 2 }}</strong>
								<label v-for="f in ['item', 'unit', 'quantity', 'rate']" :key="f"
									>{{ f }}
									<input
										v-model="line[f]"
										:list="f === 'item' ? 'choices-item' : undefined"
										required
								/></label>
								<button type="button" @click="lines.splice(i, 1)">Remove line</button>
							</div>
							<button
								type="button"
								@click="lines.push({ item: '', unit: '', quantity: '', rate: '' })"
							>
								Add purchase line
							</button>
						</template>
						<button>{{ editing ? "Update record" : "Save record" }}</button
						><button type="button" @click="clear">Clear</button>
					</form>
					<details>
						<summary>Import Excel or CSV</summary>
						<p>First sheet · exact headers · text codes · YYYY-MM-DD dates</p>
						<code>{{ fields.join(",") }}</code
						><input
							aria-label="Import file"
							type="file"
							accept=".xlsx,.csv"
							@change="upload"
						/>
					</details>
				</template>
				<input v-model="query" placeholder="Search records" />
				<p>{{ history.length }} matches · {{ Math.min(history.length, limit) }} shown</p>
				<button v-if="history.length > limit" @click="limit += 100">Show more</button>
				<div class="scroll">
					<table>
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
			</template>
		</fieldset>
	</section>
</template>
<style scoped>
.extra {
	grid-column: 1/-1;
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(110px, 100%), 1fr));
	gap: 8px;
	align-items: end;
	border-top: 1px solid #8998;
	padding-top: 12px;
}
section,
fieldset,
form,
label {
	min-width: 0;
	overflow-wrap: anywhere;
}
fieldset {
	border: none;
	padding: 0;
	margin: 0;
}
form,
.tools {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr));
	gap: 12px;
}
input,
select,
button {
	display: block;
	width: 100%;
	padding: 10px;
	border: 1px solid #809c99;
	border-radius: 8px;
	background: #152726;
	color: #fff;
	font: inherit;
}
button {
	background: #107563;
	cursor: pointer;
}
button:disabled {
	opacity: 0.5;
}
label,
th {
	text-transform: capitalize;
}
details {
	margin: 18px 0;
}
summary {
	cursor: pointer;
	color: #32b99d;
}
.scroll {
	overflow: auto;
	max-height: 360px;
}
table {
	width: 100%;
	white-space: nowrap;
	text-align: left;
}
td,
th {
	padding: 8px;
	border-bottom: 1px solid #8998;
}
</style>
