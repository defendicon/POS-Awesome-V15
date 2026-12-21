<script setup lang="ts">
import { ref, nextTick, onUnmounted } from "vue";
import type { TerminalHost } from "./terminalHost";
const props = defineProps<{ host: TerminalHost; label: string; disabled: boolean }>();
const emit = defineEmits<{ choose: [id: string]; lock: []; browse: [] }>();
type Customer = { name: string; customer_name?: string; mobile_no?: string };
const query = ref(""),
	opened = ref(false),
	field = ref<HTMLInputElement>(),
	results = ref<Customer[]>([]),
	cursor = ref(-1),
	message = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;
let version = 0;
function close() {
	++version;
	clearTimeout(timer);
	opened.value = false;
	query.value = "";
	results.value = [];
	cursor.value = -1;
}
onUnmounted(close);
function refresh() {
	const id = ++version;
	clearTimeout(timer);
	results.value = [];
	cursor.value = -1;
	message.value = "Searching…";
	timer = setTimeout(async () => {
		try {
			const r = await props.host.request("search", {
				resource: "customers",
				query: query.value,
				offset: 0,
			});
			if (id !== version) return;
			if (r.error || !r.value) throw Error(r.error || "Customer search unavailable.");
			results.value = (r.value as { results: Customer[] }).results;
			message.value = results.value.length ? "" : "No customers found";
		} catch (e) {
			if (id !== version) return;
			message.value = String(e);
			if (/expired|locked|access denied/i.test(message.value)) emit("lock");
		}
	}, 200);
}
function open() {
	opened.value = true;
	refresh();
	void nextTick(() => field.value?.focus());
}
function move(delta: number) {
	cursor.value = Math.max(0, Math.min(results.value.length - 1, cursor.value + delta));
	const buttons = field.value?.parentElement?.querySelectorAll("button[data-result]");
	buttons?.[cursor.value]?.scrollIntoView({ block: "nearest" });
}
function choose(row?: Customer) {
	if (!row || props.disabled) return;
	close();
	emit("choose", row.name);
}
function blur(event: FocusEvent) {
	if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) close();
}
</script>
<template>
	<div class="customer-search" @focusout="blur" @keydown.esc.prevent="close">
		<small>Customer Details</small>
		<button type="button" :disabled="disabled" @click="open">
			{{ label }} <v-icon icon="mdi-chevron-down" />
		</button>
		<div v-if="opened" class="picker">
			<input
				ref="field"
				v-model="query"
				aria-label="Find customer"
				maxlength="140"
				type="search"
				placeholder="Name, phone or customer ID"
				@input="refresh"
				@keydown.down.prevent="move(1)"
				@keydown.up.prevent="move(-1)"
				@keydown.enter.prevent="
					choose(results[cursor] ?? (results.length === 1 ? results[0] : undefined))
				"
			/>
			<small v-if="message" role="status">{{ message }}</small>
			<button
				v-for="(r, i) in results"
				:key="r.name"
				type="button"
				data-result
				:class="{ selected: i === cursor }"
				@click="choose(r)"
			>
				{{ r.customer_name || r.name }}<small>{{ r.name }} · {{ r.mobile_no }}</small>
			</button>
			<button
				type="button"
				@click="
					close();
					emit('browse');
				"
			>
				Browse customers
			</button>
		</div>
	</div>
</template>
<style scoped>
.customer-search {
	position: relative;
	min-width: 0;
}
.picker {
	position: absolute;
	top: 100%;
	left: 0;
	width: 100%;
	min-width: min(290px, 75vw);
	z-index: 10;
	max-height: 40vh;
	overflow: auto;
	padding: 8px;
	border-radius: 8px;
	background: #172724;
	color: #f2f7f5;
	box-shadow: 0 8px 24px #0005;
}
button,
input {
	width: 100%;
	text-align: left;
	padding: 8px;
	color: inherit;
	border-radius: 6px;
	overflow-wrap: anywhere;
}
button:hover,
.selected {
	background: #32968244;
}
small {
	display: block;
	opacity: 0.78;
}
input {
	border: 1px solid #77a99d;
	background: #192927;
	position: sticky;
	top: 0;
}
</style>
