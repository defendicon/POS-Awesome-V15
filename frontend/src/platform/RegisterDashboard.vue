<script setup lang="ts">
import { computed } from "vue";
import type { Prepared } from "./terminalHost";
type Entry = {
	id: string;
	customer: string;
	date: string;
	time: string;
	status: string;
	currency: string;
	total: number;
	erp?: string;
	returnAgainst?: string;
	exchange?: unknown;
};
type Register = {
	submitted: Entry[];
	pending: Entry[];
	drafts: unknown[];
	tenders: { currency: string; mode: string; submitted: number; pending: number }[];
};
const props = defineProps<{ info: Prepared; register: Register }>();
defineEmits<{ billing: []; drafts: []; history: [submitted: boolean] }>();
const recent = computed(() =>
	[...props.register.pending, ...props.register.submitted]
		.sort((a, b) => (b.date + " " + b.time).localeCompare(a.date + " " + a.time))
		.slice(0, 8),
);
const stats = computed(() => [
	{
		label: "Submitted",
		count: props.register.submitted.length,
		icon: "mdi-check-circle-outline",
		action: "submitted",
	},
	{
		label: "Awaiting sync",
		count: props.register.pending.length,
		icon: "mdi-sync",
		action: "pending",
	},
	{
		label: "Saved drafts",
		count: props.register.drafts.length,
		icon: "mdi-file-document-outline",
		action: "drafts",
	},
	{
		label: "Catalog items",
		count: props.info.counts.items,
		icon: "mdi-package-variant-closed",
		action: "billing",
	},
]);
const amount = (n: number) =>
	n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
</script>
<template>
	<section class="overview" aria-label="Dashboard">
		<header>
			<div>
				<small>{{ info.warehouse }} · {{ info.opening }}</small>
				<h1>Register overview</h1>
				<p>{{ info.cashier }} · This device and opening</p>
			</div>
			<button @click="$emit('billing')"><v-icon icon="mdi-point-of-sale" /> Go to billing</button>
		</header>
		<div class="stats">
			<button
				v-for="stat in stats"
				:key="stat.action + stat.label"
				:disabled="!stat.count && stat.action !== 'billing'"
				@click="
					stat.action === 'billing'
						? $emit('billing')
						: stat.action === 'drafts'
							? $emit('drafts')
							: $emit('history', stat.action === 'submitted')
				"
			>
				<v-icon :icon="stat.icon" /><span>{{ stat.label }}</span
				><b>{{ stat.count?.toLocaleString() ?? 0 }}</b>
			</button>
		</div>
		<div class="panes">
			<article>
				<h2>Recent activity</h2>
				<p class="empty" v-if="!recent.length">No local invoices for this opening yet.</p>
				<button
					class="entry"
					v-for="row in recent"
					:key="row.id"
					@click="$emit('history', row.status === 'submitted')"
				>
					<div>
						<strong>{{ row.customer }}</strong
						><small
							>{{
								row.exchange
									? "Exchange"
									: row.returnAgainst
										? "Return"
										: row.erp || "Invoice"
							}}
							· {{ row.date }} {{ row.time?.slice(0, 5) }}</small
						>
					</div>
					<span :class="{ done: row.status === 'submitted' }">{{ row.status }}</span>
					<b>{{ row.currency }} {{ amount(row.total) }}</b>
				</button>
			</article>
			<aside>
				<article>
					<h2>Payments by method</h2>
					<p v-if="!register.tenders.length" class="empty">No payments recorded yet.</p>
					<div v-for="r in register.tenders" :key="r.mode + r.currency" class="method">
						<strong>{{ r.mode }} · {{ r.currency }}</strong>
						<div>
							Submitted <b>{{ amount(r.submitted) }}</b>
						</div>
						<div>
							Pending <b>{{ amount(r.pending) }}</b>
						</div>
					</div>
					<small>Verify closing totals in ERPNext.</small>
				</article>
				<article>
					<h2>Saved catalog</h2>
					<small
						>{{ info.stale ? "Refresh required" : "Last saved" }} ·
						{{ new Date(info.prepared).toLocaleString() }}</small
					>
					<div
						class="metric"
						v-for="key in ['items', 'customers', 'prices', 'stock']"
						:key="key"
					>
						{{ key }} <b>{{ info.counts[key]?.toLocaleString() }}</b>
					</div>
				</article>
			</aside>
		</div>
	</section>
</template>
<style scoped>
.overview {
	flex: 1;
	overflow: auto;
	padding: clamp(4px, 1.5vw, 26px);
	min-height: 0;
}
header,
.metric,
.method div {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	flex-wrap: wrap;
}
header {
	padding: 24px;
	background: linear-gradient(115deg, #102943, #135655);
	color: white;
	border-radius: 18px;
	margin-bottom: 18px;
}
h1 {
	font-size: clamp(24px, 2vw, 34px);
	letter-spacing: -0.7px;
	margin: 4px 0;
}
header small,
header p {
	color: #d4e8ed;
}
button {
	cursor: pointer;
	font: inherit;
	text-align: start;
	color: inherit;
}
header button {
	background: white;
	color: #135449;
	font-weight: 700;
	padding: 12px 18px;
}
.stats,
.panes {
	display: grid;
	grid-template-columns: repeat(4, minmax(0, 1fr));
	gap: 14px;
	margin-bottom: 16px;
}
.stats button,
article {
	border: 1px solid var(--line);
	background: rgb(var(--v-theme-surface));
	padding: 18px;
	border-radius: 16px;
	min-width: 0;
	overflow-wrap: anywhere;
}
.stats button {
	display: grid;
	grid-template-columns: auto 1fr;
	gap: 4px 14px;
	align-items: center;
}
.stats .v-icon {
	color: #119c86;
	background: #119c8617;
	grid-row: span 2;
	border-radius: 13px;
	width: 46px;
	height: 46px;
	font-size: 24px;
}
.stats button:nth-child(2) .v-icon {
	color: #c0781a;
	background: #e2a32d20;
}
.stats b {
	font-size: 24px;
}
.panes {
	grid-template-columns: 1.7fr 1fr;
	align-items: start;
}
aside {
	display: grid;
	gap: 14px;
}
h2 {
	font-size: 17px;
	margin-bottom: 14px;
}
.entry {
	width: 100%;
	display: grid;
	grid-template-columns: minmax(0, 1fr) auto auto;
	gap: 12px;
	align-items: center;
	padding: 14px 4px;
	border-top: 1px solid var(--line);
}
.entry span {
	background: #ffbb4320;
	color: inherit;
	padding: 5px 8px;
	border-radius: 9px;
	font-size: 12px;
	text-transform: capitalize;
}
.entry .done {
	background: #0ba78520;
}
small,
.empty {
	display: block;
	color: var(--muted);
	font-size: 13px;
}
.empty {
	padding: 30px 0;
	text-align: center;
}
.metric,
.method {
	margin-top: 12px;
	padding: 10px 0;
	border-top: 1px solid var(--line);
	text-transform: capitalize;
}
.method div {
	margin-top: 6px;
}
@media (max-width: 1100px) {
	.stats {
		grid-template-columns: 1fr 1fr;
	}
}
@media (max-width: 800px) {
	.panes {
		grid-template-columns: 1fr;
	}
	.stats button {
		display: flex;
		flex-direction: column;
		padding: 10px;
	}
	.entry {
		grid-template-columns: 1fr auto;
	}
	.entry b {
		grid-column: 1/-1;
	}
}
</style>
