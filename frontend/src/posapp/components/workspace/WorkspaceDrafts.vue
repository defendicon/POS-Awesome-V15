<template>
	<section :aria-label="translate('My saved drafts')">
		<v-btn variant="text" prepend-icon="mdi-file-document-outline" @click="toggle">
			{{ translate(open ? "Close drafts" : "My saved drafts") }}
		</v-btn>
		<template v-if="open">
			<v-progress-linear v-if="loading" indeterminate />
			<v-alert v-if="failed" type="error" variant="tonal">
				{{ translate("Saved drafts could not be loaded.") }}
				<v-btn variant="text" @click="load">{{ translate("Retry") }}</v-btn>
			</v-alert>
			<v-list v-else-if="drafts.length" density="compact" nav>
				<v-list-item v-for="draft in drafts" :key="`${draft.route}:${draft.name}`"
					:href="`/app/${draft.route}/${encodeURIComponent(draft.name)}`"
					:title="draft.name" :subtitle="`${translate(draft.doctype)} · ${draft.modified}`"
					append-icon="mdi-chevron-right" />
			</v-list>
			<p v-else-if="!loading">{{ translate("No saved drafts for this company.") }}</p>
		</template>
	</section>
</template>

<script setup lang="ts">
import { onUnmounted, ref } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Draft { name: string; route: string; doctype: string; modified: string }
const props = defineProps<{ company: string }>();
const open = ref(false);
const drafts = ref<Draft[]>([]);
const loading = ref(false);
const failed = ref(false);
let generation = 0;

function toggle() {
	open.value = !open.value;
	if (open.value) void load();
	else {
		generation++;
		loading.value = false;
		drafts.value = [];
	}
}
async function load() {
	if (loading.value) return;
	const request = ++generation;
	loading.value = true;
	failed.value = false;
	try {
		const result = await api.call<Draft[]>("posawesome.posawesome.api.workspace.list_workspace_drafts",
			{ company: props.company }, { type: "GET", freeze: false });
		if (request === generation) drafts.value = result;
	} catch {
		if (request === generation) failed.value = true;
	} finally {
		if (request === generation) loading.value = false;
	}
}
onUnmounted(() => { generation++; });
</script>
