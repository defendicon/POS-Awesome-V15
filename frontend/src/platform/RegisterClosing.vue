<script setup lang="ts">
import { onMounted, ref } from "vue";
import type { TerminalHost } from "./terminalHost";

type Preview = {
	opening: string;
	invoices: number;
	rows: { mode: string; currency: string; expected: number }[];
};
const props = defineProps<{ host: TerminalHost; register: string }>();
const emit = defineEmits<{ cancel: []; closed: [] }>();
const dialog = ref<HTMLDialogElement>();
const preview = ref<Preview>();
const counts = ref<(number | string)[]>([]);
const error = ref("");
const busy = ref(false);
async function request(submit = false) {
	if (busy.value) return;
	busy.value = true;
	error.value = "";
	try {
		const response = await props.host.request(submit ? "release" : "previewClose", {
			register: props.register,
			counts: [...counts.value],
		});
		if (response.error || !response.value)
			throw Error(response.error || "Check the device shift online.");
		if (submit) emit("closed");
		else {
			preview.value = response.value as Preview;
			counts.value = preview.value.rows.map(() => "");
		}
	} catch (e) {
		preview.value = undefined;
		error.value = String(e);
	} finally {
		busy.value = false;
	}
}
onMounted(() => {
	dialog.value?.showModal();
	void request();
});
</script>
<template>
	<dialog ref="dialog" aria-label="Close device shift" @cancel.prevent="!busy && emit('cancel')">
		<h2>Close device shift</h2>
		<p>Only this register will close. Web and other tills stay open.</p>
		<p v-if="error" role="alert">{{ error }}</p>
		<form v-if="preview" @submit.prevent="request(true)">
			<strong>{{ preview.opening }} · {{ preview.invoices }} invoices</strong>
			<label v-for="(row, i) in preview.rows" :key="i">
				<span
					>{{ row.mode }} · {{ row.currency }}<small>Expected {{ row.expected }}</small></span
				>
				<input
					v-model.number="counts[i]"
					:aria-label="'Counted ' + row.mode + ' ' + row.currency"
					type="number"
					required
					min="0"
					step="any"
					placeholder="Counted"
				/>
			</label>
			<button :disabled="busy" class="confirm">Submit closing and lock</button>
		</form>
		<p v-if="busy">Checking ERPNext…</p>
		<button v-if="error" :disabled="busy" @click="request()">Refresh totals</button>
		<button :disabled="busy" @click="emit('cancel')">Back</button>
	</dialog>
</template>
<style scoped>
dialog {
	margin: auto;
	width: min(440px, 94vw);
	max-height: 90dvh;
	overflow: auto;
	padding: 24px;
	border: 0;
	border-radius: 18px;
	background: #fff;
	color: #142d42;
	box-shadow: 0 22px 90px #06192333;
}
dialog::backdrop {
	background: #0b1d33aa;
}
dialog p,
dialog form {
	margin: 12px 0;
}
dialog form {
	display: grid;
	gap: 12px;
}
label {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
}
small {
	display: block;
	color: #486278;
}
dialog input,
dialog button {
	color: inherit;
	background: #edf3f7;
	padding: 10px;
	border-radius: 9px;
	font-weight: 600;
}
dialog input {
	width: 42%;
	border: 1px solid #bdccda;
}
dialog .confirm {
	background: #007564;
	color: white;
}
[role="alert"] {
	color: #933218;
}
</style>
