<template>
	<div class="sticky-header">
		<v-row class="items">
			<v-col
				class="pb-0"
				:cols="posProfile.posa_input_qty ? 8 : 12"
				:sm="posProfile.posa_input_qty ? 9 : 12"
			>
				<div
					class="search-field-shell"
					:class="{ 'search-field-shell--retail': isRetail }"
					@keydown.capture="handleSearchKeydownCapture"
				>
					<v-text-field
						density="compact"
						clearable
						autofocus
						variant="solo"
						color="primary"
						class="pos-themed-input"
						:label="
							isRetail
								? undefined
								: searchCombobox
									? __('Search saleable items')
									: frappe._('Search, scan or browse item')
						"
						:placeholder="isRetail ? __('Search, scan or browse items') : undefined"
						hide-details
						data-pos-keyboard-target="item-search"
						data-testid="pos-item-search"
						v-search-combobox="{
							enabled: searchCombobox,
							expanded: searchExpanded,
							controls: searchControls,
							activeDescendant: searchActiveDescendant,
							label: __('Search saleable items'),
						}"
						:model-value="searchInput"
						@update:model-value="
							(val) => {
								$emit('update:searchInput', val);
								$emit('search-input', val);
							}
						"
						@keydown="handleSearchKeydown"
						@click:clear="$emit('clear-search')"
						@click:prepend-inner="$emit('focus')"
						@paste="$emit('search-paste', $event)"
						prepend-inner-icon="mdi-magnify"
						@focus="$emit('focus')"
						ref="debounce_search"
					>
						<template v-if="isRetail" v-slot:append-inner>
							<kbd class="retail-key-hint" :title="__('Focus item search')">{{ boundKey('F2') }}</kbd>
						</template>
						<template v-else v-slot:append-inner>
							<v-btn
								v-if="posProfile.posa_enable_camera_scanning"
								icon="mdi-camera"
								size="small"
								color="primary"
								variant="text"
								:disabled="scannerLocked"
								@click="$emit('start-camera')"
								:aria-label="
									scannerLocked
										? __(
												'Camera scanner is locked until the current error is acknowledged',
											)
										: __('Scan with camera')
								"
								:title="
									scannerLocked
										? __('Acknowledge the error to resume scanning')
										: __('Scan with Camera')
								"
							>
							</v-btn>
							<v-btn
								icon="mdi-tune-vertical"
								size="small"
								color="primary"
								variant="text"
								@click.stop="toolsOpen = !toolsOpen"
								:aria-expanded="toolsOpen"
								:aria-label="toolsOpen ? __('Hide search tools') : __('Show search tools')"
							>
							</v-btn>
						</template>
					</v-text-field>
					<template v-if="isRetail">
						<button
							v-if="posProfile.posa_enable_camera_scanning"
							type="button"
							class="retail-square-btn"
							:disabled="scannerLocked"
							:aria-label="
								scannerLocked
									? __('Camera scanner is locked until the current error is acknowledged')
									: __('Scan with camera')
							"
							:title="scannerLocked ? __('Acknowledge the error to resume scanning') : __('Scan with Camera')"
							@click="$emit('start-camera')"
						>
							<v-icon icon="mdi-barcode-scan" size="22" />
						</button>
						<button
							type="button"
							class="retail-square-btn"
							:class="{ 'retail-square-btn--active': toolsOpen }"
							:aria-label="toolsOpen ? __('Hide search tools') : __('Show search tools')"
							:title="toolsOpen ? __('Hide search tools') : __('Show search tools')"
							@click.stop="toolsOpen = !toolsOpen"
						>
							<v-icon icon="mdi-tune-variant" size="22" />
						</button>
					</template>

				</div>
			</v-col>
			<v-col cols="4" sm="3" class="pb-0" v-if="posProfile.posa_input_qty">
				<v-text-field
					density="compact"
					variant="solo"
					color="primary"
					class="pos-themed-input"
					:label="frappe._('QTY')"
					hide-details
					data-pos-keyboard-target="item-qty"
					:model-value="qtyInput"
					@update:model-value="$emit('update:qtyInput', $event)"
					type="text"
					inputmode="decimal"
					@keydown.enter="$emit('enter')"
					@keydown.esc="blurTarget"
					@focus="$emit('clear-qty')"
					@click="$emit('clear-qty')"
					@blur="$emit('blur-qty')"
				></v-text-field>
			</v-col>
		</v-row>
		<v-expand-transition>
			<div v-if="toolsOpen" class="tools-panel">
				<div class="tools-panel__actions">
					<v-btn density="compact" variant="text" prepend-icon="mdi-tune-variant" @click="workspaceCustomization.open('selector')">{{ __("Customize table") }}</v-btn>
					<v-btn
						v-if="context === 'purchase' || context === 'pos'"
						density="compact"
						variant="text"
						color="primary"
						prepend-icon="mdi-plus"
						data-test="open-new-item"
						@click="emit('open-new-item')"
						class="settings-btn"
					>
						{{ __("New Item") }}
					</v-btn>
					<v-btn
						density="compact"
						variant="text"
						color="primary"
						prepend-icon="mdi-cog-outline"
						@click="$emit('toggle-settings')"
						class="settings-btn"
					>
						{{ __("Settings") }}
					</v-btn>
					<v-btn
						density="compact"
						variant="text"
						color="primary"
						prepend-icon="mdi-refresh"
						@click="$emit('reload-items')"
						class="settings-btn"
					>
						{{ __("Reload Items") }}
					</v-btn>
				</div>
				<div class="tools-panel__meta">
					<span
						v-if="enableBackgroundSync"
						class="text-caption text-medium-emphasis last-sync-label"
					>
						{{ __("Last sync:") }} {{ lastSyncTime }}
					</span>
				</div>
			</div>
		</v-expand-transition>
	</div>
</template>

<script setup>
import { boundKey } from "../../../utils/registerShortcuts";
import { workspaceCustomization } from "../../../composables/core/workspaceCustomization";
import { computed, ref } from "vue";

const syncSearchCombobox = (root, state) => {
	const input = root?.matches?.("input") ? root : root?.querySelector?.("input");
	if (!input) return;
	const attributes = [
		"role",
		"aria-label",
		"aria-autocomplete",
		"aria-expanded",
		"aria-controls",
		"aria-activedescendant",
	];
	if (!state?.enabled) {
		attributes.forEach((attribute) => input.removeAttribute(attribute));
		return;
	}
	input.setAttribute("role", "combobox");
	input.setAttribute("aria-label", state.label || "Search saleable items");
	input.setAttribute("aria-autocomplete", "list");
	input.setAttribute("aria-expanded", String(Boolean(state.expanded)));
	if (state.controls) input.setAttribute("aria-controls", state.controls);
	else input.removeAttribute("aria-controls");
	if (state.activeDescendant) {
		input.setAttribute("aria-activedescendant", state.activeDescendant);
	} else {
		input.removeAttribute("aria-activedescendant");
	}
};

const vSearchCombobox = {
	mounted: (element, binding) => syncSearchCombobox(element, binding.value),
	updated: (element, binding) => syncSearchCombobox(element, binding.value),
};

const props = defineProps({
	searchInput: { type: String, default: "" },
	qtyInput: { type: [String, Number], default: 1 },
	posProfile: { type: Object, required: true },
	scannerLocked: { type: Boolean, default: false },
	enableBackgroundSync: { type: Boolean, default: false },
	lastSyncTime: { type: String, default: "" },
	context: { type: String, default: "pos" },
	searchCombobox: { type: Boolean, default: false },
	searchExpanded: { type: Boolean, default: false },
	searchControls: { type: String, default: "" },
	searchActiveDescendant: { type: String, default: "" },
	/** "retail" renders the Retail toolbar layout; behaviour is unchanged. */
	variant: { type: String, default: "classic" },
});

const isRetail = computed(() => props.variant === "retail");

const emit = defineEmits([
	"update:searchInput",
	"update:qtyInput",
	"esc",
	"enter",
	"search-keydown",
	"clear-search",
	"search-input",
	"search-paste",
	"focus",
	"clear-qty",
	"blur-qty",
	"start-camera",
	"open-new-item",
	"toggle-settings",
	"reload-items",
]);

const debounce_search = ref(null);
const toolsOpen = ref(false);
const blurTarget = (event) => {
	event?.target?.blur?.();
};

const handleSearchEscape = (event) => {
	if (props.searchInput) {
		emit("esc");
		return;
	}
	blurTarget(event);
};

const handleSearchKeydown = (event) => {
	if (event?.__posaSearchKeyHandled) {
		return;
	}
	if (event?.key === "Escape") {
		handleSearchEscape(event);
		return;
	}
	if (event?.key === "Enter") {
		emit("enter", event);
		return;
	}
	emit("search-keydown", event);
};

const handleSearchKeydownCapture = (event) => {
	if (event?.key !== "ArrowDown" && event?.key !== "ArrowUp") {
		return;
	}
	event.__posaSearchKeyHandled = true;
	emit("search-keydown", event);
};

defineExpose({
	debounce_search,
});
</script>

<style scoped>
.sticky-header {
	position: sticky;
	top: 0;
	z-index: 5;
	background: var(--pos-surface);
	padding: 12px 12px 0 12px;
	border-bottom: 1px solid var(--pos-border);
	margin-bottom: 0;
}

.items {
	margin: 0;
}

.search-field-shell {
	display: flex;
	flex-direction: column;
	gap: 6px;
}

.tools-panel {
	margin-top: 8px;
	padding: 10px 12px;
	border-radius: 16px;
	background: var(--pos-surface-muted);
	border: 1px solid var(--pos-border);
}

.tools-panel__actions {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 6px;
}

.tools-panel__meta {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	padding-top: 6px;
}

.settings-btn {
	text-transform: none !important;
	letter-spacing: normal !important;
	font-weight: 500 !important;
	background-color: transparent !important;
	min-height: 40px !important;
}

.last-sync-label {
	white-space: nowrap;
	font-size: 0.75rem;
}

.dynamic-margin-xs {
	margin-top: 4px;
}

:deep(.sticky-header .v-field) {
	border-radius: 16px;
}

.search-field-shell :deep(.v-label),
.search-field-shell :deep(.v-field-label) {
	color: var(--pos-primary-variant) !important;
	opacity: 1;
}

@media (max-width: 768px) {
	.sticky-header {
		top: 0;
		z-index: 13;
		padding: 12px 12px 2px;
	}

	.tools-panel {
		padding: 8px 10px;
	}

	.tools-panel__meta {
		justify-content: flex-start;
	}

}
</style>
