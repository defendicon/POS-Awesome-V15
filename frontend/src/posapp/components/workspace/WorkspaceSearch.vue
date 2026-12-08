<template>
	<v-btn variant="text" prepend-icon="mdi-magnify" @click="open = true">{{ translate("Search") }}</v-btn>
	<v-dialog v-model="open" max-width="640">
		<v-card :title="translate('Workspace search')">
			<v-card-text>
				<v-text-field v-model="query" :label="translate('Search commands or records')" density="compact"
					autofocus maxlength="100" @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)"
					@keydown.enter.prevent="choose(active)" />
				<v-select :model-value="shortcut" :items="shortcutOptions" :label="translate('Search shortcut')"
					density="compact" @update:model-value="updateShortcut" />
				<v-progress-linear v-if="loading" indeterminate />
				<p v-if="failed" role="status">{{ translate("Records could not be searched.") }}</p>
				<v-list v-if="results.length" density="compact" :aria-label="translate('Search results')">
					<v-list-item v-for="(result, index) in results" :key="result.key" :title="result.title"
						:subtitle="result.subtitle" :active="index === active" @click="choose(index)" />
				</v-list>
				<p v-else-if="!loading && !failed">{{ translate("No matches.") }}</p>
			</v-card-text>
		</v-card>
	</v-dialog>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";
import type { WorkspaceShortcut } from "../../utils/workspacePreferences";

interface RecordResult { name: string; title: string; doctype: string; route: string }
interface Command { key: string; title: string }
type Result = { key: string; title: string; subtitle?: string; url?: string };
const props = defineProps<{ company: string | null; commands: Command[]; shortcut: WorkspaceShortcut }>();
const emit = defineEmits<{ command: [key: string]; shortcut: [value: WorkspaceShortcut] }>();
const records = ref<RecordResult[]>([]);
const query = ref("");
const shortcutOptions = [
	{ value: "alt-k", title: "Alt+K" }, { value: "alt-shift-k", title: "Alt+Shift+K" },
	{ value: "off", title: translate("Off") },
];
function updateShortcut(value: WorkspaceShortcut) { emit("shortcut", value); }
const open = ref(false);
const active = ref(0);
const loading = ref(false);
const failed = ref(false);
let generation = 0;

const results = computed<Result[]>(() => {
	const term = query.value.trim().toLowerCase();
	return [
		...props.commands.filter((command) => translate(command.title).toLowerCase().includes(term))
			.map((command) => ({ key: command.key, title: translate(command.title) })),
		...records.value.map((record) => ({
			key: `${record.route}:${record.name}`,
			title: record.title || record.name,
			subtitle: `${translate(record.doctype)} · ${record.name}`,
			url: `/app/${record.route}/${encodeURIComponent(record.name)}`,
		})),
	];
});

function move(delta: number) {
	const count = results.value.length;
	if (count) active.value = (active.value + delta + count) % count;
}
function choose(index: number) {
	const result = results.value[index];
	if (!result) return;
	open.value = false;
	if (result.url) window.location.assign(result.url);
	else emit("command", result.key);
}
function keyboard(event: KeyboardEvent) {
	const element = event.target instanceof HTMLElement ? event.target : null;
	if (props.shortcut === "off" || event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey
		|| event.shiftKey !== (props.shortcut === "alt-shift-k")
		|| !event.altKey || event.key.toLowerCase() !== "k"
		|| element?.closest("input, textarea, select, [contenteditable], [role='textbox']")
		|| open.value || document.querySelector("[role='dialog'][aria-modal='true'], .modal.show")) return;
	event.preventDefault();
	open.value = true;
}

watch([query, open, () => props.company], (_values, _old, cleanup) => {
	const request = ++generation;
	records.value = [];
	active.value = 0;
	failed.value = false;
	loading.value = false;
	const term = query.value.trim();
	const company = props.company;
	if (!open.value || !company || term.length < 2 || !navigator.onLine) return;
	const timer = window.setTimeout(async () => {
		loading.value = true;
		try {
			const result = await api.call<{ records: RecordResult[] }>("posawesome.posawesome.api.workspace_search.search_records",
				{ company, query: term }, { type: "GET", freeze: false });
			if (request === generation) records.value = result.records;
		} catch {
			if (request === generation) failed.value = true;
		} finally {
			if (request === generation) loading.value = false;
		}
	}, 220);
	cleanup(() => window.clearTimeout(timer));
});

onMounted(() => window.addEventListener("keydown", keyboard));
onUnmounted(() => {
	generation++;
	window.removeEventListener("keydown", keyboard);
});
</script>
