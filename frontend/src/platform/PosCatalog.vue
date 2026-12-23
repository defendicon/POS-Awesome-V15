<script setup lang="ts">
import { ref, onMounted, onUnmounted, nextTick } from "vue";
import type { TerminalHost, Prepared } from "./terminalHost";
import ItemsSelectorTable from "../posapp/components/pos/items/ItemsSelectorTable.vue";
import ItemCard from "../posapp/components/pos/items/ItemCard.vue";
const props = defineProps<{
	host: TerminalHost;
	sidebar?: boolean;
	info: Prepared;
	enabled?: boolean;
	priceList?: string;
	live?: boolean;
	busy?: boolean;
}>();
const emit = defineEmits<{
	section: [resource: Resource];
	lock: [];
	select: [action: Record<string, unknown>];
	pricing: [list: string, name: string];
}>();
const sections = { items: "Items", customers: "Customers", prices: "Prices", stock: "Stock" };
type Resource = keyof typeof sections;
const fields: Record<Resource, [string, string][]> = {
	items: [
		["item_code", "Code"],
		["item_name", "Item"],
		["stock_uom", "UOM"],
	],
	customers: [
		["name", "ID"],
		["customer_name", "Customer"],
		["default_price_list", "Price list"],
	],
	prices: [
		["item_code", "Item"],
		["price_list", "Price list"],
		["price_list_rate", "Rate"],
		["currency", "Currency"],
		["uom", "UOM"],
		["customer", "Customer"],
		["valid_from", "From"],
		["valid_upto", "To"],
	],
	stock: [
		["item_code", "Item"],
		["warehouse", "Warehouse"],
		["actual_qty", "Quantity"],
	],
};

const active = ref<Resource>("items"),
	query = ref(""),
	offset = ref(0),
	more = ref(false),
	cards = ref(false),
	qty = ref(1);
const group = ref(""),
	groups = ref<string[]>([]);
const tracked = ref<Record<string, any>>(),
	batch = ref(""),
	serials = ref("");
const records = ref<Record<string, any>[]>([]),
	error = ref(""),
	loading = ref(false);
const headers = [
	{ key: "item_name", title: "Name" },
	{ key: "item_code", title: "Code" },
	{ key: "rate", title: "Rate" },
	{ key: "actual_qty", title: "Stock" },
	{ key: "stock_uom", title: "UOM" },
];
const number = (v: number) => String(v);
const format = {
	formatCurrency: number,
	formatNumber: number,
	ratePrecision: () => 2,
	currencySymbol: (v: string) => v,
	getItemRateInfo: () => null,
	showRateInfo: false,
};
const liveRows = ref<Record<string, any>[]>([]),
	liveNotice = ref(""),
	liveBusy = ref(false);
async function lookup() {
	const current = liveTicket;
	liveBusy.value = true;
	liveNotice.value = "Checking ERPNext…";
	liveRows.value = [];
	try {
		const { value, error: failure } = await props.host.request("lookup", {
			resource: active.value,
			query: query.value,
		});
		if (current !== liveTicket) return;
		if (failure || !Array.isArray(value)) throw Error(failure);
		liveRows.value = value;
		liveNotice.value = value.length
			? "ERPNext preview · Refresh now to update checkout"
			: "No ERPNext matches";
	} catch (error) {
		if (/ownership changed|Terminal locked|Authorization changed/.test(String(error))) emit("lock");
		if (current === liveTicket)
			liveNotice.value = "ERPNext unavailable. Saved results remain below.";
	} finally {
		liveBusy.value = false;
	}
}
let liveTicket = 0;
function clearLive() {
	liveTicket++;
	liveRows.value = [];
	liveNotice.value = "";
}
let ticket = 0;
const field = ref<HTMLInputElement>();
let timer: ReturnType<typeof setTimeout> | undefined;
function typeSearch() {
	clearLive();
	clearTimeout(timer);
	++ticket;
	tracked.value = undefined;
	records.value = [];
	loading.value = true;
	timer = setTimeout(() => void search(), 100);
}
onUnmounted(() => {
	clearLive();
	clearTimeout(timer);
	++ticket;
});
async function search(page = 0, enter = false) {
	clearTimeout(timer);
	tracked.value = undefined;
	const id = ++ticket;
	loading.value = true;
	error.value = "";
	records.value = [];
	offset.value = page;
	more.value = false;
	try {
		const { value, error: failure } = await props.host.request("search", {
			resource: active.value,
			query: query.value,
			offset: page,
			preview: props.info.billing,
			group: group.value,
		});
		if (id !== ticket) return;
		if (failure || !value) throw Error(failure || "Catalog unavailable.");
		const data = value as {
			results: Record<string, any>[];
			more: boolean;
			list?: string;
			customerName?: string;
			groups?: string[];
		};
		records.value = data.results;
		if (enter && props.enabled && !props.busy && query.value.trim()) {
			const exact = data.results.filter((r) => r.exact);
			const hit =
				!data.more && exact.length === 1
					? exact[0]
					: !data.more && data.results.length === 1
						? data.results[0]
						: null;
			if (hit) {
				loading.value = false;
				if (active.value === "items") {
					add(hit);
					field.value?.select();
				} else if (active.value === "customers")
					emit("select", { op: "customer", customer: hit.name });
			}
		}
		if (data.groups) groups.value = data.groups;
		more.value = data.more;
		if (data.list) emit("pricing", data.list, data.customerName || "");
	} catch (e) {
		if (id !== ticket) return;
		error.value = String(e);
		if (/expired|locked|access denied|fresh sync|clock/i.test(error.value)) emit("lock");
	} finally {
		if (id === ticket) loading.value = false;
	}
}
function show(resource: Resource) {
	clearLive();
	active.value = resource;
	emit("section", resource);
	void nextTick(() => field.value?.focus());
	query.value = "";
	group.value = "";
	void search();
}
function add(row: Record<string, any>) {
	if (!props.enabled || props.busy || loading.value) return;
	if (!Number.isFinite(qty.value) || qty.value <= 0) {
		error.value = "Use a positive quantity.";
		return;
	}
	if (row.tracking && tracked.value !== row) {
		tracked.value = row;
		batch.value = "";
		serials.value = "";
		error.value = "";
		return;
	}
	error.value = "";
	emit("select", {
		op: "add",
		code: row.item_code,
		qty: qty.value,
		...(row.tracking ? { batch: batch.value, serials: serials.value } : {}),
	});
	tracked.value = undefined;
	qty.value = 1;
}
onMounted(() => {
	cards.value = props.info.billing && window.innerWidth < 540;
	void search();
});
function invoiceSearch(value: string, submit = false) {
	clearLive();
	active.value = "items";
	emit("section", "items");
	group.value = "";
	query.value = value;
	if (submit) void search(0, true);
	else typeSearch();
}
defineExpose({ invoiceSearch, show, refresh: () => search(offset.value) });
</script>
<template>
	<section class="catalog">
		<nav v-if="!sidebar">
			<button
				v-for="(title, id) in sections"
				:key="id"
				:aria-pressed="active === id"
				@click="show(id)"
			>
				{{ title }} <span>{{ info.counts[id]?.toLocaleString() }}</span>
			</button>
		</nav>
		<form class="catalog-search" @submit.prevent="search()">
			<v-icon icon="mdi-magnify" />
			<input
				ref="field"
				v-model="query"
				@input="typeSearch"
				@keydown.enter.prevent="search(0, true)"
				@keydown.esc="show(active)"
				:aria-label="'Search ' + sections[active].toLowerCase()"
				:placeholder="
					active === 'items'
						? 'Search, scan or browse item'
						: 'Search ' + sections[active].toLowerCase()
				"
				maxlength="140"
				type="search"
			/>
			<label v-if="active === 'items' && enabled"
				>QTY <input v-model.number="qty" type="number" min="0.000001" step="any" max="999999"
			/></label>
			<button type="submit">Search</button>
			<button
				v-if="live && ['items', 'customers'].includes(active) && query.trim()"
				type="button"
				:disabled="liveBusy"
				@click="lookup"
			>
				Check ERPNext
			</button>
		</form>
		<section v-if="live && liveNotice" class="live-results" aria-live="polite">
			<button @click="clearLive">Close</button> {{ liveNotice }}
			<p v-for="r in liveRows" :key="r.item_code || r.name">
				{{ r.item_code || r.name }} · {{ r.item_name || r.customer_name }} ·
				{{ r.customer_group || (r.actual_qty ?? "—") }} {{ r.stock_uom }}
			</p>
		</section>
		<form v-if="tracked && enabled" @submit.prevent="add(tracked)" class="tracking">
			<strong>{{ tracked.item_name }}</strong>
			<label v-if="tracked.tracking.hasBatch"
				>Batch<select v-model="batch" required>
					<option value="">Select batch</option>
					<option v-for="b in tracked.tracking.batches" :key="b.name" :value="b.name">
						{{ b.name }} · {{ b.available }}
					</option>
				</select></label
			>
			<label v-if="tracked.tracking.hasSerial"
				>Serials<textarea v-model="serials" required placeholder="One serial per line" />
			</label>
			<button :disabled="busy">Add selection</button
			><button type="button" @click="tracked = undefined">Cancel</button>
		</form>
		<p v-if="error" role="alert">{{ error }}</p>
		<div class="results">
			<p v-if="loading" role="status">Searching…</p>
			<p v-else-if="!records.length">No records found.</p>
			<template v-else-if="active === 'items' && info.billing">
				<div v-if="cards" class="cards">
					<div v-for="r in records" :key="r.item_code" :inert="!enabled || busy">
						<ItemCard
							v-bind="format"
							variant="retail"
							:item="r"
							:pos-profile="info"
							:format-currency="() => r.rate ?? (r.listRate ? 'List ' + r.listRate : '—')"
							@click="add(r)"
						/>
						<small>{{ r.item_code }} · {{ r.stock_uom }}</small>
					</div>
				</div>
				<ItemsSelectorTable
					v-else
					v-bind="format"
					:headers="headers"
					:displayed-items="records"
					:pos-profile="info"
					:preference-user="info.cashier"
					:is-negative="(v: number) => v < 0"
					@row-click="(_event: any, data: any) => add(data.item)"
				>
					<template #row-control="{ item }: any"
						><button :disabled="!enabled || busy" @click.stop="add(item)">
							Add
						</button></template
					>
					<template #rate="{ item }: any"
						><span :title="item.blocked">{{
							item.rate ?? (item.listRate ? "List " + item.listRate : "—")
						}}</span></template
					>
					<template #stock="{ item }: any"
						><span
							class="quantity"
							:class="{ low: item.actual_qty != null && item.actual_qty <= 0 }"
							>{{ item.actual_qty ?? "—" }}</span
						></template
					>
				</ItemsSelectorTable>
			</template>
			<table v-else>
				<thead>
					<tr>
						<th v-if="enabled && active === 'customers'">Cart</th>
						<th v-for="[key, title] in fields[active]" :key="key">{{ title }}</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="(row, i) in records" :key="i">
						<td v-if="enabled && active === 'customers'">
							<button
								:disabled="busy"
								@click="emit('select', { op: 'customer', customer: row.name })"
							>
								Select
							</button>
						</td>
						<td v-for="[key] in fields[active]" :key="key">{{ row[key] ?? "—" }}</td>
					</tr>
				</tbody>
			</table>
		</div>
		<div v-if="active === 'items' && info.billing" class="catalog-settings">
			<label v-if="groups.length"
				>Items Group<select v-model="group" aria-label="Items Group" @change="search()">
					<option value="">All groups</option>
					<option v-for="g in groups" :key="g">{{ g }}</option>
				</select></label
			>
			<label
				>Price List<strong>{{ priceList || info.priceList }}</strong></label
			>
		</div>
		<nav>
			<template v-if="active === 'items' && info.billing"
				><button :aria-pressed="!cards" @click="cards = false">List</button
				><button :aria-pressed="cards" @click="cards = true">Card</button></template
			>

			<span style="flex: 1"></span
			><button :disabled="!offset || loading" @click="search(offset - 30)">Previous</button>
			<span>{{ records.length ? offset + 1 : 0 }}–{{ offset + records.length }}</span>
			<button :disabled="!more || loading" @click="search(offset + 30)">Next</button>
		</nav>
	</section>
</template>
<style scoped>
.catalog {
	display: flex;
	flex-direction: column;
	min-width: 0;
	gap: 12px;
	height: 100%;
	min-height: 320px;
}
.live-results {
	max-height: 145px;
	overflow: auto;
	padding: 8px;
	background: #15938b16;
	border-radius: 8px;
}
.live-results p {
	padding: 5px;
	border-top: 1px solid #85939544;
}
.tracking {
	max-height: 150px;
	overflow: auto;
}
.tracking textarea {
	border: 1px solid #8998a5;
	padding: 6px;
	color: inherit;
	max-width: 100%;
}
.results {
	flex: 1;
	min-height: 0;
	overflow: auto;
}
.results :deep(.v-data-table),
.results :deep(.v-table__wrapper) {
	height: 100% !important;
	max-height: 100% !important;
}
.results :deep(.v-table td),
.results :deep(.v-table th) {
	padding: 6px;
	font-size: 13px;
}
nav,
form,
label {
	display: flex;
	align-items: center;
	gap: 6px;
	flex-wrap: wrap;
	font-size: 13px;
}
select {
	max-width: 135px;
	appearance: auto;
	color: inherit;
}
input,
button {
	border: 1px solid #83949b66;
	border-radius: 8px;
	padding: 9px;
	color: inherit;
	font: inherit;
}
button {
	cursor: pointer;
	font-weight: 600;
}
button[aria-pressed="true"],
form button,
.results button {
	background: #14695c;
	color: white;
}
button:disabled {
	opacity: 0.45;
	cursor: default;
}
input[type="search"] {
	flex: 1;
	min-width: 120px;
}
input[type="number"] {
	width: 70px;
}
table {
	width: 100%;
	border-collapse: collapse;
	font-size: 14px;
	text-align: start;
}
th,
td {
	padding: 10px;
	text-align: start;
	border-bottom: 1px solid #85939555;
}
.cards {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(145px, 1fr));
	gap: 10px;
}
.cards > div {
	padding: 10px;
	border: 1px solid #81929860;
	border-radius: 12px;
}
.cards :deep(.retail-card) {
	margin: 0;
	border: 0;
	padding: 4px;
}
.cards :deep(.retail-card__meta) {
	display: flex;
	flex-wrap: wrap;
	justify-content: space-between;
	color: rgb(var(--v-theme-primary));
}
@media (max-width: 540px) {
	.results :deep(.v-table td),
	.results :deep(.v-table th) {
		font-size: 12px;
		padding: 3px;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	nav,
	form {
		gap: 4px;
	}
	button {
		padding: 7px;
	}
}
.catalog-search,
.catalog-settings label {
	border-radius: 11px;
	background: #8192981a;
	padding: 8px 12px;
}
.catalog-settings {
	display: grid;
	gap: 6px;
}
.catalog-settings label {
	display: grid;
	gap: 2px;
	font-size: 12px;
}
.catalog-settings select,
.catalog-settings strong {
	max-width: 100%;
	font-size: 14px;
}
.catalog-search input {
	background: #8192981a;
	border-color: transparent;
}
.results {
	border: 1px solid #81929844;
	border-radius: 12px;
}
.results :deep(.v-table th) {
	background: #81929824;
	font-weight: 700;
}
@media (max-height: 800px), (max-width: 800px) {
	.catalog-settings {
		grid-template-columns: 1fr 1fr;
	}
	.catalog {
		gap: 6px;
	}
	.catalog-settings label {
		padding: 4px 8px;
	}
}
.catalog nav:first-child {
	display: grid;
	grid-template-columns: repeat(4, minmax(0, 1fr));
	padding: 4px;
	background: var(--wash, #81929820);
	border-radius: 11px;
	gap: 3px;
}
.catalog nav:first-child button {
	border: 0;
	padding: 11px 2px;
	min-height: 42px;
	line-height: 1.25;
	font-size: 13px;
}
.catalog button[aria-pressed="true"],
.catalog-search button {
	background: var(--brand, #007765);
	color: white;
}
.catalog-search {
	border-radius: 12px;
	border: 1px solid var(--line, #83949b55);
	padding: 6px 8px;
	background: var(--wash, transparent);
}
.catalog-search input {
	border: 0;
	font-size: 14px;
	padding: 7px;
}
.catalog-search input[type="number"] {
	border-left: 1px solid var(--line);
	width: 60px;
	border-radius: 0;
}
.results :deep(.v-table) {
	background: transparent;
	color: inherit;
}
.results :deep(.v-table th),
th {
	background: var(--wash) !important;
	color: var(--muted) !important;
	font-size: 12px;
	font-weight: 600;
	letter-spacing: 0.2px;
}
.results :deep(.v-table td) {
	border-color: var(--line);
	font-variant-numeric: tabular-nums;
}
.results :deep(tr:hover) {
	background: #109a8910;
}
.results button {
	padding: 6px 10px;
	color: inherit;
	background: #119f8919;
	border-color: #119f8940;
}
.catalog-settings {
	border-top: 1px solid var(--line);
	padding-top: 9px;
	display: flex;
	gap: 14px;
	flex-wrap: wrap;
	justify-content: space-between;
}
.catalog-settings label {
	color: var(--muted);
}
.catalog-settings select {
	padding: 7px;
	background: var(--wash);
	border-radius: 6px;
}
@media (max-width: 460px) {
	.catalog nav:first-child button {
		font-size: 12px;
		padding: 4px 0;
	}
	.catalog nav:first-child button span {
		display: block;
		font-size: 11px;
	}
	.results :deep(.v-table table) {
		min-width: 370px;
	}
}
.quantity {
	background: #11a17b19;
	padding: 4px 6px;
	border-radius: 7px;
	font-weight: 600;
}
.quantity.low {
	background: #f366641c;
	color: var(--danger);
}
.catalog {
	container-type: inline-size;
}
@container (max-width:445px) {
	.catalog-search {
		gap: 4px;
		padding: 4px;
	}
	.catalog-search input[type="search"] {
		min-width: 90px;
	}
	.catalog-search input[type="number"] {
		width: 44px;
	}
	.catalog-search button {
		padding: 7px;
	}
	.catalog nav:first-child button {
		font-size: 12px;
		overflow-wrap: anywhere;
	}
	.results :deep(.v-table td),
	.results :deep(.v-table th) {
		padding: 4px;
		font-size: 12px;
		overflow-wrap: normal;
		word-break: normal;
	}
	.results :deep(.v-table td) {
		overflow-wrap: break-word;
		max-width: 140px;
	}
	.results button {
		white-space: nowrap;
		padding: 6px;
	}
	.catalog-settings {
		gap: 6px;
	}
	nav button {
		padding: 6px;
	}
}
</style>
