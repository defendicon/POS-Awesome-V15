<script setup lang="ts">
import { ref } from "vue";
import type { TerminalHost } from "./terminalHost";
import LocalAccounting from "./LocalAccounting.vue";
import RegisterBook from "./RegisterBook.vue";

// Accounting module: financial statements (chart, day book, ledger,
// trial balance, P&L, balance sheet, cash & bank, audit log) plus the
// registers that feed them (expenses, custom accounts, manual journal
// vouchers, promotions).
defineProps<{
	admin: boolean;
	host: TerminalHost;
	settings: Record<string, any>;
	users: { id: string; name: string }[];
}>();
const tab = ref<"statements" | "registers">("statements");
</script>
<template>
	<section class="sa-form">
		<div class="sa-action-chips" role="tablist" aria-label="Accounting">
			<button
				type="button"
				class="sa-action-chip"
				:class="{ active: tab === 'statements' }"
				@click="tab = 'statements'"
			>
				<v-icon icon="mdi-book-open-page-variant-outline" />Statements
			</button>
			<button
				type="button"
				class="sa-action-chip"
				:class="{ active: tab === 'registers' }"
				@click="tab = 'registers'"
			>
				<v-icon icon="mdi-clipboard-list-outline" />Registers
			</button>
		</div>
		<LocalAccounting v-if="tab === 'statements'" :host="host" :settings="settings" :users="users" />
		<RegisterBook
			v-else
			:host="host"
			:settings="settings"
			title="Accounting registers"
			icon="mdi-clipboard-list-outline"
			:kinds="['Expenses', 'Accounts', 'Journals', 'Promotions']"
		/>
	</section>
</template>
<style scoped>
section {
	min-width: 0;
}
</style>
