<script setup lang="ts">
import { ref, onMounted, onUnmounted } from "vue";
import type { TerminalHost } from "./terminalHost";
const props = defineProps<{ host: TerminalHost; currency: string }>();
const emit = defineEmits<{ lock: [] }>();
const state = ref<any>(),
	busy = ref(false),
	message = ref(""),
	mode = ref(""),
	paid = ref<number | string>(""),
	confirm = ref("");
const connected = ref(false),
	sending = ref(false),
	syncText = ref(""),
	receipt = ref<any>();
let timer: ReturnType<typeof setInterval>;
async function connect() {
	if (busy.value) return;
	busy.value = true;
	try {
		const result = await props.host.request("connect");
		if (result.error || !result.value) throw Error(result.error || "Sign in again.");
		connected.value = true;
		syncText.value = "Automatic sync enabled";
	} catch (e) {
		syncText.value = String(e);
	} finally {
		busy.value = false;
	}
	if (connected.value) await sync(true);
}
async function sync(resume = false, id?: string) {
	if (
		!connected.value ||
		sending.value ||
		busy.value ||
		(!id && !state.value?.pending.some((row: any) => row.status !== "review"))
	)
		return;
	sending.value = true;
	try {
		const result = await props.host.request("sync", { resume, id });
		if (result.error) throw Error(result.error);
		const status = (result.value as any)?.state;
		if (status === "auth") connected.value = false;
		syncText.value =
			status === "auth"
				? "Sign in again to resume sync."
				: status === "waiting"
					? "Waiting for ERPNext. Retry is automatic."
					: "Automatic sync enabled";
		if (!busy.value && state.value) {
			const shown = state.value;
			const history = await request({ op: "history" });
			if (state.value === shown) Object.assign(shown, history);
		}
	} catch (e) {
		syncText.value = String(e);
	} finally {
		sending.value = false;
	}
}
function resume() {
	void sync(true);
}
async function printCopy() {
	try {
		if (props.host.printReceipt) await props.host.printReceipt(receipt.value);
		else window.print();
	} catch (e) {
		message.value = String(e);
		receipt.value = null;
	}
}
async function official(id: string) {
	const result = await props.host.request("official", { id });
	if (result.error) message.value = result.error;
}
async function preview(id: string) {
	try {
		receipt.value = await request({ op: "receipt", id });
	} catch (e) {
		message.value = String(e);
	}
}
async function request(data: any) {
	const result = await props.host.request("checkout", data);
	if (result.error || !result.value) throw Error(result.error || "Checkout unavailable.");
	return result.value as any;
}
async function send(action: any) {
	if (busy.value) return;
	if (state.value?.items && dirty() && !["read", "edit", "remove"].includes(action.op)) {
		message.value = "Apply outstanding line edits before continuing.";
		return;
	}
	busy.value = true;
	message.value = "";
	confirm.value = "";
	try {
		if (action.op !== "read") {
			const response = await request({ ...action, revision: state.value?.revision });
			if (response.backup) message.value = "Backup verified · " + response.backup.bytes + " bytes";
			if (response.saved) message.value = "Saved locally · " + response.saved;
		}
		state.value = await request({ op: "read" });
		if (state.value.items)
			state.value.lines.forEach((l: any, i: number) => {
				l.uom = state.value.items[i].uom;
				state.value.items[i].manual = l.discount;
			});
		mode.value = state.value.modes?.[0] || "";
		paid.value = "";
	} catch (e) {
		message.value =
			e instanceof Error ? e.message : "Reload to verify the pending invoice before retrying.";
		if (/expired|locked|access denied|fresh sync|clock/i.test(message.value)) emit("lock");
	} finally {
		busy.value = false;
		if (action.op === "pay") void sync();
	}
}
function dirty() {
	return state.value.lines.some(
		(l: any, i: number) =>
			l.qty !== state.value.items[i].qty ||
			l.uom !== state.value.items[i].uom ||
			l.discount !== state.value.items[i].manual,
	);
}
function pay() {
	const s = state.value;
	void send({
		op: "pay",
		id: s.id,
		date: s.date,
		generation: s.generation,
		total: s.total,
		mode: mode.value,
		paid: paid.value,
	});
}
onMounted(() => {
	void send({ op: "read" });
	window.addEventListener("online", resume);
	window.addEventListener("focus", resume);
	timer = setInterval(() => void sync(), 12000 + Math.random() * 3000);
});
onUnmounted(() => {
	clearInterval(timer);
	window.removeEventListener("online", resume);
	window.removeEventListener("focus", resume);
});
defineExpose({ send });
</script>
<template>
	<section class="cart">
		<header>
			<strong>Cash sale</strong
			><button :disabled="busy" @click="send({ op: 'read' })">Reload cart</button>
		</header>
		<p v-if="!connected">
			Enabling sync posts all pending sales for this cashier and opening to ERPNext, including earlier
			pilot sales. Cancel test sales first.
		</p>
		<button v-if="!connected" :disabled="busy" @click="connect">Sign in and enable automatic sync</button>
		<p role="status">{{ sending ? "Checking ERPNext..." : syncText }}</p>
		<p role="status" v-if="message">{{ message }}</p>
		<fieldset v-if="state" :disabled="busy">
			<p v-if="!state.enabled">
				Recovery mode. Prepare online with Windows billing activated before starting sales.
			</p>
			<p>Device-wide pending invoices {{ state.devicePending }} · Carts {{ state.deviceCarts }}</p>
			<button @click="send({ op: 'backup' })">Verify and back up</button>
			<p>
				Customer · {{ state.customer || "Select from Customers" }}
				<span v-if="state.list"> · {{ state.list }}</span>
			</p>
			<p v-if="state.blocked">{{ state.blocked }}</p>
			<p v-if="!state.lines.length">Choose a customer and add items below.</p>
			<div class="line" v-for="(line, i) in state.lines" :key="line.code">
				<strong>{{ line.code }} · {{ state.items?.[i]?.item_name }}</strong>
				<template v-if="state.items">
					<span
						>{{ state.items[i].rate }} × {{ state.items[i].qty }} = {{ state.items[i].amount }}
						{{ currency }}</span
					>
					<label>Qty<input type="number" min="1" v-model.number="line.qty" /></label>
					<label
						>UOM<select v-model="line.uom">
							<option v-for="u in state.items[i].units" :key="u" :value="u">{{ u }}</option>
						</select></label
					>
					<label
						>Discount %<input
							v-model.number="line.discount"
							:disabled="!state.items[i].editable"
							type="number"
							min="0"
							max="100"
							step="any"
					/></label>
					<span v-if="state.items[i].available != null"
						>Available · {{ state.items[i].available }} {{ state.items[i].stock_uom }}</span
					><span>Discount per unit · {{ state.items[i].discount_amount }}</span>
					<button @click="send({ op: 'edit', ...line })">Apply</button>
				</template>
				<button @click="send({ op: 'remove', code: line.code })">Remove</button>
			</div>
			<template v-if="state.items">
				<p>
					Net {{ state.net }} · Tax {{ state.tax }} ·
					<strong>Total {{ state.total }} {{ currency }}</strong>
				</p>
				<form @submit.prevent="pay">
					<label
						>Payment<select v-model="mode">
							<option v-for="m in state.modes" :key="m">{{ m }}</option>
						</select></label
					>
					<label
						>Exact cash<input v-model.number="paid" type="number" step="any" required min="0"
					/></label>
					<button :disabled="!state.enabled || paid !== state.total || dirty()">
						Save pending invoice
					</button>
				</form>
				<p v-if="dirty()">Apply line changes before payment.</p>
			</template>
			<details v-if="state.pending.length">
				<summary>Pending on this device · {{ state.pending.length }}</summary>
				<div v-for="row in state.pending" :key="row.id">
					<p>
						{{ row.date }} {{ row.time }} · {{ row.customer }} · {{ row.total }} {{ row.currency
						}}<br />{{ row.id }}
					</p>
					<strong>{{ row.status }}</strong>
					<button @click="preview(row.id)">Receipt</button>
					<button v-if="connected" :disabled="sending" @click="sync(false, row.id)">
						Check and retry
					</button>
					<p v-if="row.status === 'review'">
						Check ERPNext for a draft or validation error before retrying.
					</p>
					<template v-if="row.canCancel">
						<button v-if="confirm !== row.id" @click="confirm = row.id">
							Cancel unsent sale
						</button>
						<template v-else
							><button @click="send({ op: 'cancel', id: row.id })">Confirm cancellation</button
							><button @click="confirm = ''">Keep</button></template
						>
					</template>
				</div>
			</details>
			<details v-if="state.submitted.length">
				<summary>Submitted · {{ state.submitted.length }}</summary>
				<p>Refresh the catalog online to update stock after submission.</p>
				<div v-for="row in state.submitted" :key="row.id">
					<p>{{ row.erp }} · {{ row.customer }} · {{ row.total }} {{ row.currency }}</p>
					<button @click="preview(row.id)">Receipt copy</button>
					<button v-if="connected" @click="official(row.id)">Print ERPNext invoice</button>
				</div>
			</details>
		</fieldset>
		<Teleport to="body">
			<div v-if="receipt" class="sale-preview" role="dialog" aria-label="Receipt preview">
				<article>
					<header>
						<button @click="printCopy">Print receipt</button
						><button @click="receipt = null">Close preview</button>
					</header>
					<h3>{{ receipt.invoice.company }}</h3>
					<strong>{{
						receipt.erp ? "LOCAL COPY · " + receipt.erp : "OFFLINE COPY · PENDING SERVER SYNC"
					}}</strong>
					<p>
						{{ receipt.invoice.posa_client_request_id }}<br />{{ receipt.invoice.posting_date }}
						{{ receipt.invoice.posting_time }}<br />{{ receipt.invoice.pos_profile }} ·
						{{ receipt.invoice.posa_cashier }}
					</p>
					<p>{{ receipt.invoice.customer_name || receipt.invoice.customer }}</p>
					<p v-for="line in receipt.invoice.items" :key="line.item_code">
						{{ line.item_code }} · {{ line.item_name }}<br />{{ line.qty }} {{ line.uom }} ×
						{{ line.rate }} = {{ line.amount }}
						<span v-if="line.discount_amount"
							><br />Discount per unit {{ line.discount_amount }}</span
						>
					</p>
					<p>
						Net {{ receipt.invoice.net_total }} · Tax
						{{ receipt.invoice.total_taxes_and_charges }}
					</p>
					<strong>Total {{ receipt.invoice.grand_total }} {{ receipt.invoice.currency }}</strong>
					<p v-for="payment in receipt.invoice.payments" :key="payment.mode_of_payment">
						{{ payment.mode_of_payment }} paid {{ payment.amount }}
					</p>
				</article>
			</div>
		</Teleport>
	</section>
</template>
<style scoped>
.cart {
	padding: 16px;
	border: 1px solid #81929870;
	border-radius: 14px;
	margin-block: 16px;
}
header,
form,
.line {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 10px;
}
header {
	justify-content: space-between;
}
.line,
details {
	border-top: 1px solid #81929870;
	padding-block: 12px;
}
.line strong {
	flex-basis: 100%;
}
fieldset {
	border: 0;
	margin: 0;
	padding: 0;
	min-width: 0;
}
input,
select,
button {
	padding: 8px;
	border: 1px solid #81929870;
	border-radius: 7px;
	color: inherit;
	background: transparent;
	max-width: 100%;
}
input {
	width: 96px;
}
label {
	display: grid;
	gap: 4px;
}
button,
summary {
	cursor: pointer;
	font-weight: 600;
}
button:disabled {
	opacity: 0.5;
	cursor: default;
}
form button {
	background: #14695c;
	color: white;
}
</style>

<style>
.sale-preview {
	position: fixed;
	inset: 0;
	z-index: 99999;
	overflow: auto;
	background: #10203999;
	color: #101921;
	overflow-wrap: anywhere;
}
.sale-preview article {
	margin: 4vh auto;
	padding: 20px;
	max-width: 380px;
	background: white;
	font: 14px/1.5 system-ui;
}
.sale-preview p {
	margin: 10px 0;
}
@media print {
	body:has(.sale-preview) > *:not(.sale-preview) {
		display: none !important;
	}
	.sale-preview {
		position: static;
		overflow: visible;
		background: white;
	}
	.sale-preview article {
		padding: 0;
		margin: 0 auto;
		font-size: 10pt;
	}
	.sale-preview header {
		display: none;
	}
	.sale-preview p {
		break-inside: avoid;
	}
}
</style>
