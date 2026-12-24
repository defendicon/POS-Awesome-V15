<script setup lang="ts">
import { reactive, ref } from "vue";
import type { TerminalHost } from "./terminalHost";
const props = defineProps<{ host: TerminalHost; online: boolean; customer?: string; empty: boolean }>();
const emit = defineEmits<{ created: [] }>();
const groups = ref<string[]>([]),
	territories = ref<string[]>([]),
	busy = ref(false),
	message = ref(""),
	editing = ref(false);
const blank = () => ({
	customer_name: "",
	mobile_no: "",
	customer_group: "",
	territory: "",
	customer_type: "Individual",
});
const fields = reactive(blank());
async function run(operation: "options" | "create") {
	if (busy.value || !props.online || !props.empty) return;
	busy.value = true;
	message.value = "";
	try {
		const { value, error } = await props.host.request("customerDesk", {
			operation,
			fields: { ...fields },
		});
		if (error || !value) throw Error();
		const result = value as { name?: string; groups?: string[]; territories?: string[] };
		if (operation === "options") {
			groups.value = result.groups ?? [];
			territories.value = result.territories ?? [];
			if (!groups.value.length || !territories.value.length) throw Error();
			editing.value = true;
		} else {
			if (!result.name) throw Error();
			editing.value = false;
			Object.assign(fields, blank());
			message.value = "Created " + result.name + ". Search after catalog sync.";
			emit("created");
		}
	} catch {
		message.value =
			operation === "create"
				? "Creation unconfirmed. Check ERPNext for an existing customer before retrying."
				: "Check ERPNext permissions, customer groups and territories.";
	} finally {
		busy.value = false;
	}
}
</script>
<template>
	<section class="customer-tools">
		<button
			type="button"
			:disabled="busy || !online || !empty"
			title="Requires sync and an empty register cart"
			@click="editing ? (editing = false) : run('options')"
		>
			{{ editing ? "Cancel" : "New customer" }}
		</button>
		<form v-if="editing" @submit.prevent="run('create')">
			<input
				v-model.trim="fields.customer_name"
				placeholder="Customer name"
				aria-label="Customer name"
				maxlength="140"
				required
			/>
			<input
				v-model.trim="fields.mobile_no"
				type="tel"
				aria-label="Mobile number"
				placeholder="Mobile number"
				maxlength="40"
				required
			/>
			<select v-model="fields.customer_type" aria-label="Customer type">
				<option>Individual</option>
				<option>Company</option>
			</select>
			<select v-model="fields.customer_group" aria-label="Customer group" required>
				<option value="" disabled>Customer group</option>
				<option v-for="g in groups" :key="g">{{ g }}</option>
			</select>
			<select v-model="fields.territory" aria-label="Territory" required>
				<option value="" disabled>Territory</option>
				<option v-for="g in territories" :key="g">{{ g }}</option>
			</select>
			<button :disabled="busy || !online || !empty">Create in ERPNext</button>
		</form>
		<small role="status">{{ message }}</small>
	</section>
</template>
<style scoped>
.customer-tools {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 6px;
}
form {
	width: 100%;
	display: grid;
	gap: 6px;
	grid-template-columns: repeat(auto-fit, minmax(min(145px, 100%), 1fr));
}
input,
select {
	min-width: 0;
	width: 100%;
}
</style>
