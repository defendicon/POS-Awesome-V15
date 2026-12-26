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
	<div>
		<h2>Register shift · {{ settings.cash }} · {{ settings.currency }}</h2>
		<p role="alert" v-if="error">{{ error }}</p>
		<button @click="run()" :disabled="busy">Refresh drawer</button>
		<template v-if="state">
			<p v-if="state.active">
				{{ state.active.reference }} opened by {{ state.active.operator }} · Opening
				{{ money(state.active.opening) }} · Net {{ money(state.net) }} · Expected
				{{ money(state.expected) }}
			</p>
			<p v-else>No shift open. Open before billing to include transactions in a cash count.</p>
			<form @submit.prevent="run(state.active ? 'Close' : 'Open')">
				<label
					>{{ state.active ? "Counted cash" : "Opening cash"
					}}<input required inputmode="decimal" v-model="amount"
				/></label>
				<label>Shift notes<input maxlength="200" v-model="notes" /></label>
				<button :disabled="busy">{{ state.active ? "Close shift" : "Open shift" }}</button>
			</form>
			<h3>Closed shifts</h3>
			<details v-for="r in state.history" :key="r.reference">
				<summary>
					{{ r.date }} · {{ r.shift }} · Counted {{ money(r.counted) }} · Difference
					{{ money(r.difference) }}
				</summary>
				<p>
					{{ r.operator }} · {{ r.method }} · Opening {{ money(r.opening) }} · Net
					{{ money(r.net) }} · Expected {{ money(r.expected) }} · {{ r.notes }}
				</p>
			</details>
		</template>
	</div>
</template>
<style scoped>
form,
label {
	display: grid;
	gap: 8px;
}
button,
input {
	color: white;
	background: #143932;
	border: 1px solid #73958d;
	border-radius: 8px;
	padding: 10px;
	font: inherit;
}
button {
	background: #096a5d;
	cursor: pointer;
}
details {
	padding: 10px 0;
	overflow-wrap: anywhere;
}
</style>
