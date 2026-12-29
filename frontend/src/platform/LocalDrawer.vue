<script setup lang="ts">
import { ref, onMounted } from "vue";
import type { TerminalHost } from "./terminalHost";
const props = defineProps<{ host: TerminalHost; settings: Record<string, any> }>();
const state = ref<any>(),
	amount = ref(""),
	notes = ref(""),
	error = ref(""),
	busy = ref(false);
const money = (n: number) => n.toFixed(props.settings.precision);
async function run(action?: string) {
	if (busy.value) return;
	busy.value = true;
	error.value = "";
	try {
		const result = await props.host.standalone!({
			op: "drawer",
			action,
			revision: state.value?.revision,
			amount: amount.value,
			notes: notes.value,
		});
		if (!result.value || result.error) throw Error(result.error || "Check drawer status.");
		state.value = result.value;
		amount.value = notes.value = "";
	} catch (e) {
		error.value = (e as Error).message;
	} finally {
		busy.value = false;
	}
}
onMounted(() => run());
</script>
<template>
	<div class="sa-form">
		<section class="sa-card">
			<div class="sa-card-head">
				<div>
					<h2 class="sa-section-title"><v-icon icon="mdi-cash-register" />Register shift</h2>
					<p class="sa-help" style="margin-top: 6px">
						{{ settings.cash }} · {{ settings.currency }}
					</p>
				</div>
				<div class="sa-btn-row">
					<span v-if="state?.active" class="sa-chip sa-chip--ok">
						<v-icon icon="mdi-check-circle-outline" />Shift open
					</span>
					<span v-else-if="state" class="sa-chip sa-chip--offline">
						<v-icon icon="mdi-clock-outline" />No shift open
					</span>
					<button class="sa-btn sa-btn--ghost" @click="run()" :disabled="busy">
						<v-icon icon="mdi-refresh" />Refresh drawer
					</button>
				</div>
			</div>

			<p role="alert" class="sa-alert" v-if="error">
				<v-icon icon="mdi-alert-circle-outline" />{{ error }}
			</p>

			<template v-if="state">
				<div v-if="state.active" class="sa-stats">
					<div class="sa-stat">
						<small>Opened by</small>
						<strong style="font-size: 18px">{{ state.active.operator }}</strong>
						<span class="sa-help">{{ state.active.reference }}</span>
					</div>
					<div class="sa-stat">
						<small>Opening</small>
						<strong>{{ money(state.active.opening) }}</strong>
					</div>
					<div class="sa-stat">
						<small>Net</small>
						<strong>{{ money(state.net) }}</strong>
					</div>
					<div class="sa-stat sa-stat--accent">
						<small>In drawer now</small>
						<strong>Expected {{ money(state.expected) }}</strong>
					</div>
				</div>
				<div v-else class="sa-empty">
					<v-icon icon="mdi-clock-outline" />
					<p style="margin: 0">
						No shift open. Open before billing to include transactions in a cash count.
					</p>
				</div>

				<form class="sa-form" @submit.prevent="run(state.active ? 'Close' : 'Open')">
					<div class="sa-grid">
						<label class="sa-field"
							>{{ state.active ? "Counted cash" : "Opening cash"
							}}<input
								required
								inputmode="decimal"
								v-model="amount"
								placeholder="0.00"
								style="font-size: 19px; font-weight: 700"
						/></label>
						<label class="sa-field"
							>Shift notes<input maxlength="200" v-model="notes" placeholder="Optional"
						/></label>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn sa-btn--lg" :disabled="busy">
							<v-icon :icon="state.active ? 'mdi-lock-outline' : 'mdi-lock-open-variant'" />{{
								state.active ? "Close shift" : "Open shift"
							}}
						</button>
					</div>
				</form>
			</template>
			<p v-else class="sa-loading" role="status"><span class="sa-spinner" />Checking drawer…</p>
		</section>

		<section v-if="state?.history?.length" class="sa-card">
			<h3 class="sa-section-title"><v-icon icon="mdi-history" />Closed shifts</h3>
			<div class="sa-form" style="gap: 10px">
				<details v-for="r in state.history" :key="r.reference" class="sa-details">
					<summary>
						<v-icon icon="mdi-receipt-text-outline" />{{ r.date }} · {{ r.shift }} · Counted
						{{ money(r.counted) }} · Difference {{ money(r.difference) }}
					</summary>
					<div class="sa-details-body">
						<p class="sa-help">
							{{ r.operator }} · {{ r.method }} · Opening {{ money(r.opening) }} · Net
							{{ money(r.net) }} · Expected {{ money(r.expected) }} · {{ r.notes }}
						</p>
					</div>
				</details>
			</div>
		</section>
	</div>
</template>
<style scoped>
/* Presentation lives in standalone.css; nothing component-specific needed. */
</style>
