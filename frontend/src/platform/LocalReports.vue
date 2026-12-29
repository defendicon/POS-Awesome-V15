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
	<div class="sa-form">
		<section class="sa-card">
			<div class="sa-card-head">
				<h3 class="sa-section-title"><v-icon icon="mdi-chart-box-outline" />Reports</h3>
				<span class="sa-chip">Local sales, refunds &amp; spending</span>
			</div>
			<div class="sa-grid">
				<label class="sa-field">From<input type="date" v-model="from" /></label>
				<label class="sa-field">Through<input type="date" v-model="to" /></label>
			</div>
			<p v-if="report.error" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ report.error }}
			</p>
		</section>

		<template v-if="report.data">
			<div class="sa-stats">
				<div class="sa-stat sa-stat-label" v-for="(value, label) in report.data.totals" :key="label">
					{{ label }} <strong>{{ format(value) }}</strong>
				</div>
			</div>

			<section class="sa-card">
				<h3 class="sa-section-title"><v-icon icon="mdi-wallet-outline" />Net by payment method</h3>
				<div class="sa-rows">
					<div class="sa-row-item" v-for="r in report.data.methods" :key="r.method">
						<span>{{ r.method }}</span
						><strong>{{ format(r.amount) }}</strong>
					</div>
					<p v-if="!report.data.methods.length" class="sa-help">No payments in this date range.</p>
				</div>
				<p class="sa-help">
					Net payments deduct refunds, paid purchases and expenses. Document amounts below include
					unpaid purchases.
				</p>
			</section>

			<section class="sa-card">
				<div class="sa-card-head">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-file-document-outline" />Documents · {{ report.data.rows.length }}
					</h3>
					<button
						v-if="limit < report.data.rows.length"
						class="sa-btn sa-btn--ghost sa-btn--sm"
						@click="limit += 100"
					>
						Show more
					</button>
				</div>
				<div class="sa-rows">
					<div class="sa-row-item" v-for="(r, i) in report.data.rows.slice(0, limit)" :key="i">
						<span> {{ r.date }} · {{ r.type }} · {{ r.reference }} · {{ r.party }} </span>
						<strong>{{ format(r.amount) }}</strong>
					</div>
					<div v-if="!report.data.rows.length" class="sa-empty">
						<v-icon icon="mdi-file-document-outline" />
						<p style="margin: 0">No documents in this date range.</p>
					</div>
				</div>
			</section>
		</template>
	</div>
</template>
<style scoped>
.sa-stat-label {
	font-size: 11.5px;
	font-weight: 700;
	letter-spacing: 0.09em;
	text-transform: uppercase;
	color: var(--sa-muted);
}
.sa-stat-label strong {
	color: var(--sa-text);
	text-transform: none;
	letter-spacing: -0.02em;
}
</style>
