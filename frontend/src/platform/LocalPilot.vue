<script setup lang="ts">
import { defineAsyncComponent, ref, onMounted } from "vue";
import ItemCard from "../posapp/components/pos/items/ItemCard.vue";
import type { Startup } from "./runtime";

import type { StoragePort } from "../offline/storage/ports";
import TerminalPanel from "./TerminalPanel.vue";
import type { TerminalHost } from "./terminalHost";
const props = defineProps<{
	state: Startup;
	storage: StoragePort;
	terminal: TerminalHost;
	previous?: number;
}>();
const StandalonePanel = defineAsyncComponent(() => import("./StandalonePanel.vue"));
const mode = ref<"loading" | "local" | "erp">(props.terminal.standalone && !props.state.preview ? "loading" : "erp");
const modeError = ref("");
async function choose(op: "status" | "local" | "erp") {
	if (!props.terminal.standalone) return;
	mode.value = "loading";
	modeError.value = "";
	try {
		const result = await props.terminal.standalone({ op });
		if (!result.value || result.error) throw Error(result.error || "Missing workspace.");
		mode.value = (result.value as {local:boolean}).local ? "local" : "erp";
	} catch {
		mode.value = "erp";
		modeError.value = "Standalone data unavailable. Preserve the database and restart. ERPNext remains separate.";
	}
}
onMounted(() => { if (mode.value === "loading") void choose("status"); });
const saved = ref(props.previous);
const checking = ref(false);
const failed = ref(false);
async function checkStorage() {
	if (checking.value) return;
	checking.value = true;
	failed.value = false;
	try {
		const value = props.state.launches;
		await props.storage.commit({ put: [{ key: "pilot.check", value }] });
		const [row] = await props.storage.read(["pilot.check"]);
		if (row?.value !== value) throw Error("Readback failed");
		saved.value = value;
	} catch (error) {
		console.error("Storage verification failed", error);
		failed.value = true;
	} finally {
		checking.value = false;
	}
}
const item = props.state.preview;
const payment = ref(false);
const PaymentSummary = defineAsyncComponent(
	() => import("../posapp/components/pos/payments/PaymentSummary.vue"),
);
const amount = (value: number) => value.toFixed(2);
const currency = (code: string) => code;
</script>

<template>
	<v-app>
		<v-main>
			<section class="pilot" :data-launches="state.launches">
				<header><strong>POS Awesome</strong><span>{{ mode === "local" ? "Standalone" : "Offline pilot" }}</span></header>
				<article>
					<p v-if="modeError" role="alert">{{ modeError }}</p>
					<p v-if="mode === 'loading'" role="status">Opening workspace…</p>
					<StandalonePanel v-else-if="mode === 'local'" :host="terminal" @erp="choose('erp')" />
					<template v-else>
					<h1>{{ item ? "Item preview" : "Terminal setup" }}</h1>
					<TerminalPanel v-if="!item" :host="terminal" @standalone="choose('local')" />
					<v-btn class="my-4" variant="tonal" :loading="checking" @click="checkStorage"
						>Check storage</v-btn
					>
					<p v-if="failed" role="alert">Storage check failed. Keep the database and retry.</p>
					<p v-else-if="saved" role="status">Check saved on launch {{ saved }}</p>
					<template v-if="item">
						<p>Sample data only. Select the item to preview payment.</p>
						<ItemCard
							variant="retail"
							:item="item"
							:pos-profile="{ currency: item.currency }"
							:format-currency="amount"
							:format-number="amount"
							:rate-precision="() => 2"
							:currency-symbol="currency"
							:get-item-rate-info="() => null"
							:show-rate-info="false"
							@click="payment = true"
						/>
						<fieldset v-if="payment" disabled>
							<legend>Payment preview</legend>
							<PaymentSummary
								:invoice_doc="{ currency: item.currency, grand_total: item.rate }"
								:total_payments_display="amount(0)"
								:diff_payment_display="amount(item.rate)"
								diff_label="Remaining"
								:diff-payment="item.rate"
								:currency-symbol="currency"
								:format-currency="amount"
							/>
							<v-btn disabled>Submit sale</v-btn>
						</fieldset>
					</template>
					</template>
				</article>
				<footer>
					<span>SQLite connected</span><span>Local launch {{ state.launches }}</span>
				</footer>
			</section>
		</v-main>
	</v-app>
</template>

<style scoped>
.pilot:has(.register) {
	max-width: none;
	margin: 0;
	padding: 0;
}
.pilot:has(.register) > header,
.pilot:has(.register) > footer,
.pilot:has(.register) > article > :not(.register) {
	display: none;
}
.pilot:has(.register) > article {
	border: 0;
	margin: 0;
	padding: 0;
}

/* The standalone workspace is a full app shell with its own sidebar,
   so it takes the whole window like the ERPNext register does. */
.pilot:has(.sa-shell) {
	max-width: none;
	margin: 0;
	padding: 0;
}
.pilot:has(.sa-shell) > header,
.pilot:has(.sa-shell) > footer {
	display: none;
}
.pilot:has(.sa-shell) > article {
	border: 0;
	border-radius: 0;
	margin: 0;
	padding: 0;
	box-shadow: none;
}

.pilot {
	max-width: 860px;
	margin: clamp(18px, 4vh, 64px) auto;
	padding: 0 22px;
	font-family: Roboto, sans-serif;
}
header,
footer {
	display: flex;
	justify-content: space-between;
	align-items: center;
	gap: 10px;
}
header strong {
	font-size: 22px;
}
header span {
	background: #d0f3e7;
	color: #124e43;
	padding: 5px 12px;
	border-radius: 20px;
	font-size: 14px;
}
article {
	border: 1px solid #84929d55;
	border-radius: 18px;
	padding: clamp(18px, 5vw, 40px);
	margin: 24px 0;
}
h1 {
	font-size: 28px;
	letter-spacing: -0.6px;
	margin-bottom: 10px;
}
p,
footer {
	opacity: 0.8;
	line-height: 1.6;
}
footer {
	font-size: 14px;
}
fieldset {
	border: 0;
	margin-top: 28px;
	min-width: 0;
}
legend {
	font-weight: 700;
	margin-bottom: 18px;
}
.pilot :deep(.retail-card) {
	margin-top: 20px;
	border: 1px solid #409989;
	border-radius: 12px;
	padding: 18px;
	cursor: pointer;
}
.pilot :deep(.retail-card__tile) {
	display: none;
}
.pilot :deep(.retail-card__currency) {
	margin-right: 6px;
}
.pilot:not(:has(.register)) > article {
	background: rgb(var(--v-theme-surface));
	box-shadow: 0 20px 60px #12274112;
	border: 1px solid #83949b33;
}
.pilot:not(:has(.register)) header strong::before {
	content: "";
	display: inline-block;
	width: 14px;
	height: 14px;
	background: #07947e;
	border-radius: 4px;
	margin-right: 10px;
}
.pilot:not(:has(.register)) :deep(.terminal form) {
	padding: 18px;
	background: #658ba610;
	border-radius: 14px;
}
.pilot:not(:has(.register)) :deep(.terminal :is(input, select, button)):not([type="checkbox"]) {
	min-height: 44px;
	border-radius: 9px;
}
</style>
