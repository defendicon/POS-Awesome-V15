<script setup lang="ts">
import { ref, computed } from "vue";
import { summary } from "../offline/terminal/billing.mjs";
const props = defineProps<{ entries: Record<string, unknown>[]; precision: number }>();
const from = ref(""),
	to = ref(""),
	limit = ref(100);
const report = computed(() => {
	try {
		if (to.value && from.value > to.value) throw Error("Choose a valid date range.");
		return { data: summary(props.entries, props.precision, from.value, to.value) };
	} catch (e) {
		return { error: (e as Error).message };
	}
});
const format = (n: number) => n.toFixed(props.precision);
</script>
<template>
	<div class="reports">
		<label>From<input type="date" v-model="from" /></label>
		<label>Through<input type="date" v-model="to" /></label>
		<p v-if="report.error" role="alert">{{ report.error }}</p>
		<template v-if="report.data">
			<div v-for="(value, label) in report.data.totals" :key="label">
				{{ label }}<strong>{{ format(value) }}</strong>
			</div>
			<h3>Net by payment method</h3>
			<div v-for="r in report.data.methods" :key="r.method">
				{{ r.method }}<strong>{{ format(r.amount) }}</strong>
			</div>
			<p>
				Net payments deduct refunds, paid purchases and expenses. Document amounts below include
				unpaid purchases.
			</p>
			<h3>Documents · {{ report.data.rows.length }}</h3>
			<div v-for="(r, i) in report.data.rows.slice(0, limit)" :key="i">
				{{ r.date }} · {{ r.type }} · {{ r.reference }} · {{ r.party
				}}<strong>{{ format(r.amount) }}</strong>
			</div>
			<button v-if="limit < report.data.rows.length" @click="limit += 100">Show more</button>
		</template>
	</div>
</template>
<style scoped>
.reports {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr));
	gap: 10px;
}
.reports > div,
.reports input {
	border: 1px solid #789b95;
	border-radius: 10px;
	padding: 10px;
	overflow-wrap: anywhere;
	color: inherit;
}
.reports strong,
.reports input {
	display: block;
	font-size: 1.1rem;
	width: 100%;
}
.reports h3,
.reports p {
	grid-column: 1/-1;
}
</style>
