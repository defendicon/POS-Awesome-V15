<script setup lang="ts">
import { ref, onUnmounted } from "vue";
import type { TerminalHost } from "./terminalHost";
const props = defineProps<{ host: TerminalHost; label: string; disabled: boolean }>();
const emit = defineEmits<{ choose: [id: string]; lock: []; browse: [] }>();
type Customer = { name: string; customer_name?: string; mobile_no?: string; exact?: boolean };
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
function refresh(submit = false) {
	opened.value = true;
	const id = ++version;
	clearTimeout(timer);
	results.value = [];
	cursor.value = -1;
	message.value = "Searching…";
	const search = async () => {
		try {
			const r = await props.host.request("search", {
				resource: "customers",
				query: query.value,
				offset: 0,
			});
			if (id !== version) return;
			if (r.error || !r.value) throw Error(r.error || "Customer search unavailable.");
			const data = r.value as { results: Customer[]; more: boolean };
			results.value = data.results;
			if (submit && !data.more && query.value.trim()) {
				const exact = data.results.filter((row) => row.exact);
				const hit =
					exact.length === 1
						? exact[0]
						: data.results.length === 1
							? data.results[0]
							: undefined;
				if (hit) return choose(hit);
			}
			message.value = results.value.length ? "" : "No customers found";
		} catch (e) {
			if (id !== version) return;
			message.value = String(e);
			if (/expired|locked|access denied/i.test(message.value)) emit("lock");
		}
	};
	if (submit) void search();
	else timer = setTimeout(search, 100);
}
function move(delta: number) {
	cursor.value = Math.max(0, Math.min(results.value.length - 1, cursor.value + delta));
	const buttons = field.value?.closest(".customer-search")?.querySelectorAll("button[data-result]");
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
		<small>Customer · {{ label }}</small>
		<div class="lookup">
			<v-icon icon="mdi-magnify" />
			<input
				ref="field"
				v-model="query"
				aria-label="Find customer"
				maxlength="140"
				type="search"
				:disabled="disabled"
				placeholder="Name, phone or ID"
				@focus="refresh()"
				@click="!opened && refresh()"
				@input="refresh()"
				@keydown.down.prevent="move(1)"
				@keydown.up.prevent="move(-1)"
				@keydown.enter.stop.prevent="cursor >= 0 ? choose(results[cursor]) : refresh(true)"
			/>
			<button type="button" :disabled="disabled" @mousedown.prevent @click="refresh(true)">
				Search
			</button>
		</div>
		<div v-if="opened && !disabled" class="picker">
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
	background: rgb(var(--v-theme-surface));
	color: inherit;
	border: 1px solid var(--line);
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
.lookup {
	display: flex;
	align-items: center;
	gap: 5px;
	margin-top: 6px;
	background: var(--wash, #192927);
	border: 1px solid var(--line, #77a99d);
	border-radius: 9px;
	padding: 4px 4px 4px 8px;
}
.lookup:focus-within {
	border-color: #36bba6;
}
.lookup input {
	min-width: 0;
	flex: 1;
	padding: 6px 0;
	outline: none;
	background: transparent;
}
.lookup button {
	width: auto;
	background: #087761;
	color: white;
	font-weight: 600;
}
</style>
