<template>
	<v-navigation-drawer
		:model-value="docked || drawer"
		@update:model-value="updateDrawer"
		:permanent="docked"
		:temporary="!docked"
		:rail="rail"
		:rail-width="56"
		:width="224"
		:location="isRtl ? 'right' : 'left'"
		:disable-route-watcher="docked"
		disable-resize-watcher
		class="workspace-drawer"
	>
		<nav id="pos-workspace-navigation" class="drawer-shell" :aria-label="translate('Workspace modules')">
			<div class="drawer-header">
				<v-avatar size="28">
					<v-img :src="companyImg" alt="" />
				</v-avatar>
				<span v-if="!rail" class="drawer-company" :title="company">{{ company }}</span>
			</div>
			<v-list density="compact" nav class="drawer-links">
				<template v-for="(links, group) in groups" :key="group">
					<v-list-subheader v-if="!rail">{{ translate(group) }}</v-list-subheader>
					<v-list-item
						v-for="item in links"
						:key="item.to"
						:to="item.to"
						exact
						:prepend-icon="item.icon"
						:title="rail ? undefined : item.text"
						:aria-label="item.text"
						:aria-current="$route?.path === item.to ? 'page' : undefined"
						@click="updateDrawer(false)"
					/>
				</template>
			</v-list>
			<div v-if="footerAction" class="drawer-footer" data-test="drawer-footer-settings">
				<button
					type="button"
					class="drawer-action"
					data-test="drawer-footer-action"
					:aria-label="footerAction.text"
					:title="footerAction.text"
					@click="emit('open-settings')"
				>
					<v-icon :icon="footerAction.icon" />
					<span v-if="!rail">{{ footerAction.text }}</span>
				</button>
			</div>
		</nav>
	</v-navigation-drawer>
</template>

<script setup>
import { computed } from "vue";
import { useRtl } from "../../composables/core/useRtl";
import { translate } from "../../utils/translate";

defineOptions({ name: "NavbarDrawer" });

const props = defineProps({
	drawer: Boolean,
	docked: Boolean,
	collapsed: Boolean,
	company: String,
	companyImg: String,
	items: { type: Array, default: () => [] },
	footerAction: { type: Object, default: null },
});

const emit = defineEmits(["update:drawer", "open-settings"]);
const { isRtl } = useRtl();
const rail = computed(() => props.docked && props.collapsed);
const groups = computed(() => {
	const grouped = {};
	for (const item of props.items) {
		(grouped[item.group] ??= []).push(item);
	}
	return grouped;
});

function updateDrawer(open) {
	if (!props.docked) emit("update:drawer", open);
}
</script>

<style scoped>
.workspace-drawer {
	background: var(--pos-workspace-nav-bg);
	color: var(--pos-workspace-nav-fg);
}

.drawer-shell {
	min-height: 100%;
	display: flex;
	flex-direction: column;
}

.drawer-header {
	min-height: 48px;
	display: flex;
	align-items: center;
	gap: 10px;
	padding-inline: 14px;
	border-block-end: 1px solid var(--pos-workspace-nav-divider);
}

.drawer-company {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-weight: 600;
}

.drawer-links {
	background: transparent;
	color: inherit;
}

.drawer-links :deep(.v-list-subheader) {
	color: inherit;
	opacity: 0.75;
}

.drawer-links :deep(.v-list-item) {
	border-radius: 7px;
	min-height: 36px;
}

.drawer-links :deep(.v-list-item--active) {
	background: var(--pos-workspace-nav-active);
}

.drawer-footer {
	margin-block-start: auto;
	border-block-start: 1px solid var(--pos-workspace-nav-divider);
	padding: 6px;
}

.drawer-action {
	width: 100%;
	min-height: 38px;
	display: flex;
	align-items: center;
	gap: 10px;
	padding-inline: 10px;
	border-radius: 7px;
	text-align: start;
}

.drawer-action:hover {
	background: var(--pos-workspace-nav-active);
}

.drawer-shell :is(a, button):focus-visible {
	outline: 2px solid currentColor;
	outline-offset: -2px;
}

@media (prefers-reduced-motion: reduce) {
	.workspace-drawer {
		transition: none;
	}
}
</style>
