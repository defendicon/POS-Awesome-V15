<template>
	<v-card class="my-3" variant="outlined">
		<v-card-title>{{ title }}</v-card-title>
		<v-card-actions class="flex-wrap ga-2">
			<v-btn
				v-for="metric in metrics"
				:key="metric.label"
				:href="deskListUrl(metric)"
				variant="tonal"
				color="primary"
			>
				{{ metric.label }} · {{ formatQuantity(metric.count) }}
				<template v-if="metric.amount != null"> · {{ formatMoney(metric.amount, currency) }}</template>
			</v-btn>
		</v-card-actions>
	</v-card>
</template>

<script setup lang="ts">
import type { WorkspaceDocumentMetric } from "../../../services/dashboardService";
import { deskListUrl } from "../../../utils/deskListUrl";

defineProps<{
	title: string;
	metrics: WorkspaceDocumentMetric[];
	currency?: string;
	formatMoney: (amount: number, currency?: string) => string;
	formatQuantity: (quantity: number) => string;
}>();
</script>
