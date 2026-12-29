<script setup lang="ts">
import { computed } from "vue";
import { qrSvgPath } from "../offline/terminal/qr.mjs";

// Real QR code (byte mode, EC level M) rendered as SVG modules with
// a quiet zone, for the FBR/PRA digital invoice on the receipt slip.
const props = defineProps<{ text: string; caption?: string }>();
const qr = computed(() => {
	try {
		return qrSvgPath(props.text);
	} catch {
		return null;
	}
});
</script>
<template>
	<div v-if="qr" class="sa-qr">
		<svg
			:viewBox="`0 0 ${qr.size} ${qr.size}`"
			role="img"
			:aria-label="caption || 'Digital invoice QR code'"
			shape-rendering="crispEdges"
		>
			<rect :width="qr.size" :height="qr.size" fill="#fff" />
			<path :d="qr.path" fill="#111" />
		</svg>
		<small v-if="caption">{{ caption }}</small>
	</div>
</template>
