<script setup lang="ts">
import { computed, ref, onMounted } from "vue";
import type { TerminalHost } from "./terminalHost";
import { columns } from "../offline/terminal/records.mjs";
const props = defineProps<{ host: TerminalHost; settings: Record<string, any> }>();
type Row = Record<string, string>;
const kind = ref<keyof typeof columns>("Items"),
	fields = computed(() => columns[kind.value].split(" "));
const entries = ref<Row[]>([]),
	revision = ref(-1),
	form = ref<Row>({}),
	pending = ref<Row[]>([]),
	query = ref(""),
	message = ref(""),
	busy = ref(false),
	editing = ref(false);
const history = computed(() =>
	entries.value
		.filter(
			(r) =>
				r.kind === kind.value &&
				Object.values(r).join(" ").toLowerCase().includes(query.value.toLowerCase()),
		)
		.reverse(),
);
const headers = computed(() =>
	kind.value === "Purchases" ? [...fields.value, "total", "outstanding", "received"] : fields.value,
);
const transaction = computed(() => ["Purchases", "Expenses"].includes(kind.value));
const choices = computed<Record<string, string[]>>(() => ({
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
					<option v-for="(_, k) in columns" :key="k">{{ k }}</option></select
				><button @click="act(() => request())">Refresh</button>
			</div>
			<p>{{ settings.warehouse }} · {{ settings.currency }} · Local only</p>
			<p v-if="kind === 'Purchases'">
				One item per supplier reference. Rate per selected unit. Received is in base units.
			</p>
			<p v-if="kind === 'Units'">Factor is the number of base units in one alternate unit.</p>
			<p role="status">{{ busy ? "Working…" : message }}</p>
			<template v-if="revision >= 0">
				<template v-if="pending.length">
					<strong>{{ pending.length }} validated · first five rows</strong>
					<p v-for="(row, i) in pending.slice(0, 5)" :key="i">
						{{ fields.map((f) => row[f]).join(" · ") }}
					</p>
					<button @click="act(() => request(pending))">Confirm import</button>
					<button @click="clear">Cancel</button>
				</template>
				<template v-else>
					<form @submit.prevent="act(() => request([form]))">
						<label v-for="field in fields" :key="field"
							>{{ field }}
							<select v-if="field === 'method'" v-model="form[field]">
								<option v-for="m in choices.method" :key="m">{{ m }}</option>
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
				<p>{{ history.length }} matches · latest 100 shown</p>
				<div class="scroll">
					<table>
						<thead>
							<tr>
								<th v-if="!transaction">Action</th>
								<th v-for="h in headers" :key="h">{{ h }}</th>
							</tr>
						</thead>
						<tbody>
							<tr v-for="(r, i) in history.slice(0, 100)" :key="i">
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
