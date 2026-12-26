<script setup lang="ts">
import { computed, ref, shallowRef, onMounted } from "vue";
import type { TerminalHost } from "./terminalHost";
import { catalogue, quote, receiptText } from "../offline/terminal/billing.mjs";
const props = defineProps<{ admin: boolean; host: TerminalHost; settings: Record<string, any> }>();
type Line = { item: string; unit: string; quantity: string };
const blank = () => ({
	customer: "",
	lines: [] as Line[],
	discount: "0",
	percent: false,
	tax: "0",
	cash: "",
	bank: "0",
});
const sale = ref(blank()),
	book = shallowRef<any>(),
	receipt = ref<any>(),
	busy = ref(false),
	error = ref(""),
	search = ref(""),
	printer = ref(""),
	printers = ref<string[]>([]);
const customerQuery = ref("");
const customerPage = ref(0);
const receiptPage = ref(0);
const pageSize = 50;
const customers = computed(() =>
	book.value.entries.filter((r: any) => r.kind === "Customers" && !r.erpDisabled),
);
const filtered = computed(() => {
	const term = customerQuery.value.trim().toLowerCase();
	return term
		? customers.value.filter((c: any) =>
				[c.name, c.code, c.phone].some((x) => x?.toLowerCase().includes(term)),
			)
		: customers.value;
});
const customerChoices = computed(() => {
	const start = customerPage.value * pageSize;
	const rows = filtered.value.slice(start, start + pageSize);
	const selected = sale.value.customer;
	if (selected && !rows.some((r: any) => r.code === selected)) {
		const current = customers.value.find((c: any) => c.code === selected);
		if (current) rows.unshift(current);
	}
	return rows;
});
const recent = computed(() => {
	const end = book.value.history.length - receiptPage.value * pageSize;
	return book.value.history.slice(Math.max(0, end - pageSize), end).reverse();
});
const catalog = computed(() =>
	catalogue(book.value.entries, props.settings, sale.value.customer, book.value.balances),
);
const matches = computed(() => {
	const query = search.value.trim().toLowerCase();
	const hits: typeof catalog.value.options = [];
	for (const row of catalog.value.options) {
		if (!query || [row.item, row.name, row.barcode].some((value) => value?.toLowerCase().includes(query)))
			hits.push(row);
		if (hits.length === 30) break;
	}
	return hits;
});
const totals = computed(() => {
	try {
		return { value: quote(catalog.value, props.settings, sale.value) };
	} catch (e) {
		return { error: (e as Error).message };
	}
});
const money = (n: number) => n.toFixed(props.settings.precision);
function add(r: { item: string; unit: string }) {
	sale.value.lines.unshift({ item: r.item, unit: r.unit, quantity: "1" });
	search.value = "";
}
function scan() {
	const exact = catalog.value.byBarcode.get(search.value.trim());
	if (exact) add(exact);
	else if (matches.value.length === 1) add(matches.value[0]!);
}
async function run(fn: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	error.value = "";
	try {
		await fn();
	} catch (e) {
		error.value = (e as Error).message;
	} finally {
		busy.value = false;
	}
}
async function load(post = false) {
	await run(async () => {
		const result = await props.host.standalone!({
			op: "billing",
			revision: book.value?.revision,
			sale: post ? JSON.parse(JSON.stringify(sale.value)) : undefined,
		});
		if (!result.value || result.error)
			throw Error(result.error || "Check saved receipts before retrying.");
		if (post) {
			receipt.value = (result.value as any).receipt;
			book.value.revision = (result.value as any).revision;
		} else {
			book.value = result.value;
			receipt.value = null;
		}
		sale.value = blank();
		customerQuery.value = "";
		customerPage.value = receiptPage.value = 0;
		search.value = "";
	});
}
const quantities = ref<string[]>([]),
	reason = ref(""),
	preview = ref<any>();
function resetRefund() {
	quantities.value = [];
	reason.value = "";
	preview.value = null;
}
async function processRefund(confirm = false) {
	await run(async () => {
		const result = await props.host.standalone!({
			op: "billing",
			revision: book.value.revision,
			preview: !confirm,
			refund: {
				original: receipt.value.reference,
				quantities: receipt.value.lines.map((_: unknown, i: number) => quantities.value[i] || "0"),
				reason: reason.value,
			},
		});
		if (result.error || !result.value) throw Error(result.error || "Unable to return items.");
		const copy = (result.value as any).receipt;
		if (confirm) {
			receipt.value = copy;
			resetRefund();
		} else preview.value = copy;
	});
}
async function print() {
	const copy = JSON.parse(JSON.stringify(receipt.value));
	if (printer.value && props.host.printOn) await props.host.printOn(printer.value, receiptText(copy));
	else if (props.host.printReceipt) await props.host.printReceipt(copy);
	else window.print();
}
onMounted(() => load());
</script>
<template>
	<fieldset :disabled="busy" class="billing">
		<p role="alert" v-if="error">{{ error }}</p>
		<template v-if="receipt">
			<pre>{{ receiptText(receipt) }}</pre>
			<button @click="run(print)">Print receipt</button>
			<button
				v-if="host.receiptPrinters"
				@click="
					run(async () => {
						printers = await host.receiptPrinters!();
					})
				"
			>
				Find QZ printers
			</button>
			<select v-if="printers.length" v-model="printer" aria-label="Printer">
				<option value="">System printer</option>
				<option v-for="p in printers" :key="p">{{ p }}</option>
			</select>
			<details v-if="admin && receipt.kind === 'Sale'">
				<summary>Return items</summary>
				<template v-if="!preview">
					<label v-for="(line, i) in receipt.lines" :key="i"
						>{{ line.name }} · {{ line.quantity }} {{ line.unit }} sold
						<input
							v-model="quantities[i]"
							aria-label="Return quantity"
							inputmode="decimal"
							placeholder="0"
					/></label>
					<label>Return reason<input v-model="reason" maxlength="120" /></label>
					<button @click="processRefund()">Review refund</button>
				</template>
				<template v-else
					><p style="white-space: pre-wrap">{{ receiptText(preview) }}</p>
					<button @click="processRefund(true)">Confirm refund and restock</button>
					<button @click="preview = null">Edit refund</button></template
				>
			</details>
			<button
				@click="
					resetRefund();
					load();
				"
			>
				New sale
			</button>
		</template>
		<template v-else-if="book">
			<details>
				<summary>Receipts · {{ book.history.length }}</summary>
				<button v-for="r in recent" :key="r.reference" @click="receipt = r">
					{{ r.reference }} · {{ r.date }} · {{ r.customer }} · {{ money(r.total) }}
				</button>
				<div v-if="book.history.length > pageSize" class="grid">
					<button :disabled="receiptPage === 0" @click="receiptPage--">Newer receipts</button>
					<button
						:disabled="(receiptPage + 1) * pageSize >= book.history.length"
						@click="receiptPage++"
					>
						Older receipts
					</button>
				</div>
			</details>
			<input
				v-if="customers.length > pageSize"
				type="search"
				aria-label="Search customers"
				placeholder="Customer name, code or phone"
				v-model="customerQuery"
				:disabled="!!sale.lines.length"
				@input="customerPage = 0"
			/>
			<label
				>Customer<select v-model="sale.customer" :disabled="!!sale.lines.length">
					<option value="">{{ settings.customer }}</option>
					<option v-for="c in customerChoices" :key="c.code" :value="c.code">
						{{ c.name }} · {{ c.code }}
					</option>
				</select></label
			>
			<div v-if="customers.length > pageSize && !sale.lines.length" class="grid">
				<button :disabled="!customerPage" @click="customerPage--">Previous customers</button>
				<span>{{ filtered.length }} matches · Selected {{ catalog.customer }}</span>
				<button :disabled="(customerPage + 1) * pageSize >= filtered.length" @click="customerPage++">
					Next customers
				</button>
			</div>
			<p>{{ catalog.list }} · {{ settings.warehouse }} · {{ settings.currency }}</p>
			<input
				type="search"
				v-model="search"
				placeholder="Item, name or barcode"
				@keydown.enter.prevent="scan"
			/>
			<div class="results">
				<button v-for="r in matches" :key="JSON.stringify([r.item, r.unit])" @click="add(r)">
					{{ r.item }} · {{ r.name }} · {{ r.rate }} / {{ r.unit }} · Stock {{ r.available }}
					{{ r.base }}
				</button>
			</div>
			<p v-if="!matches.length">No matching prices. Check Records → Prices.</p>
			<div v-for="(l, i) in sale.lines" :key="i" class="line">
				<span>{{ l.item }} · {{ l.unit }}</span>
				<input aria-label="Quantity" inputmode="decimal" v-model="l.quantity" />
				<span>{{ totals.value ? money(totals.value.lines[i].amount) : "—" }}</span
				><button @click="sale.lines.splice(i, 1)">Remove</button>
			</div>
			<div class="grid">
				<label>Discount<input inputmode="decimal" v-model="sale.discount" /></label>
				<label
					>Discount type<select v-model="sale.percent">
						<option :value="false">Amount</option>
						<option :value="true">Percentage</option>
					</select></label
				>
				<label>Tax % after discount<input inputmode="decimal" v-model="sale.tax" /></label>
				<label v-if="settings.bank"
					>{{ settings.bank }}<input inputmode="decimal" v-model="sale.bank"
				/></label>
				<label
					>{{ settings.cash }} received<input
						inputmode="decimal"
						v-model="sale.cash"
						:placeholder="totals.value ? money(totals.value.due) : 'Exact'"
				/></label>
			</div>
			<p v-if="totals.value">
				Subtotal {{ money(totals.value.gross) }} · Discount {{ money(totals.value.discount) }} · Tax
				{{ money(totals.value.tax) }} · Change {{ money(totals.value.change) }}
			</p>
			<p v-else>{{ totals.error }}</p>
			<button :disabled="!totals.value || totals.value.change < 0" @click="load(true)">
				Pay {{ totals.value ? money(totals.value.total) : "" }} {{ settings.currency }}
			</button>
		</template>
		<button v-if="!receipt" @click="load()">Clear and reload</button>
	</fieldset>
</template>
<style scoped>
.billing {
	min-width: 0;
	border: 0;
	padding: 0;
	display: grid;
	gap: 10px;
	grid-template-columns: minmax(0, 1fr);
}
button,
input,
select {
	width: 100%;
	min-width: 0;
	color: white;
	background: #183431;
	border: 1px solid #79918f;
	border-radius: 8px;
	padding: 10px;
	font: inherit;
}
button {
	cursor: pointer;
	background: #096a5d;
}
button:disabled {
	opacity: 0.45;
}
.results {
	max-height: 160px;
	overflow: auto;
}
.results button {
	text-align: left;
	background: #203834;
}
.line,
.grid {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(120px, 100%), 1fr));
	gap: 8px;
	align-items: center;
	overflow-wrap: anywhere;
}
label {
	min-width: 0;
}
pre {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
	background: white;
	color: black;
	padding: 16px;
}
@media print {
	:global(body:has(.billing pre) *) {
		visibility: hidden;
	}
	.billing pre {
		visibility: visible !important;
		position: absolute;
		top: 0;
		left: 0;
		width: 100%;
		padding: 0;
	}
}
</style>
