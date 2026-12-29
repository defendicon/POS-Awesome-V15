<script setup lang="ts">
import { computed } from "vue";
import { summary } from "../offline/terminal/billing.mjs";
import {
	dailySales,
	expensesByAccount,
	partyBalances,
	salesByItem,
	stockReport,
} from "../offline/terminal/reports.mjs";
import { expiryAlerts } from "../offline/terminal/inventoryCore.mjs";
import { overdueInstallments, pendingDeliveries } from "../offline/terminal/operations.mjs";
import { payrollDue, salesTargetProgress } from "../offline/terminal/backoffice.mjs";
import { dueRecurring, openJobs, overdueRentals, upcomingOccasions } from "../offline/terminal/verticals.mjs";

const props = defineProps<{ entries: any[]; settings: Record<string, any> }>();
const emit = defineEmits<{ navigate: [page: "billing" | "inventory" | "shift"] }>();

const precision = computed(() => {
	const value = Number(props.settings?.precision);
	return Number.isInteger(value) && value >= 0 && value <= 6 ? value : 2;
});

const today = computed(() => {
	try {
		return new Intl.DateTimeFormat("sv-SE", { timeZone: props.settings?.timezone }).format(new Date());
	} catch {
		return new Intl.DateTimeFormat("sv-SE").format(new Date());
	}
});

function shiftDays(iso: string, delta: number): string {
	const [year = 1970, month = 1, day = 1] = iso.split("-").map(Number);
	return new Date(Date.UTC(year, month - 1, day + delta)).toISOString().slice(0, 10);
}

function parseDay(iso: string): Date | null {
	const date = new Date(`${iso}T00:00:00Z`);
	return Number.isNaN(date.getTime()) ? null : date;
}

function dayLabel(iso: string): string {
	const date = parseDay(iso);
	return date
		? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(date)
		: iso;
}

function weekdayLabel(iso: string): string {
	const date = parseDay(iso);
	return date ? new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" }).format(date) : iso;
}

const todayLabel = computed(() => {
	const date = parseDay(today.value);
	return date
		? new Intl.DateTimeFormat("en-GB", {
				weekday: "long",
				day: "numeric",
				month: "long",
				year: "numeric",
				timeZone: "UTC",
			}).format(date)
		: today.value;
});

function money(value: unknown): string {
	const amount = Number(value) || 0;
	const symbol = String(props.settings?.currencySymbol || props.settings?.currency || "").trim();
	const [whole, fraction] = Math.abs(amount).toFixed(precision.value).split(".");
	const grouped = (whole ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
	const digits = fraction ? `${grouped}.${fraction}` : grouped;
	const sign = amount < 0 ? "−" : "";
	if (!symbol) return `${sign}${digits}`;
	return `${sign}${symbol}${symbol.length > 1 ? " " : ""}${digits}`;
}

function compact(value: unknown): string {
	const amount = Number(value) || 0;
	if (Math.abs(amount) >= 1000) return `${(amount / 1000).toFixed(1).replace(/\.0$/, "")}k`;
	return amount.toFixed(0);
}

function quantity(value: unknown): string {
	const amount = Number(value) || 0;
	return Number.isInteger(amount) ? String(amount) : amount.toFixed(3).replace(/\.?0+$/, "");
}

const data = computed(() => {
	try {
		const entries = props.entries || [];
		const places = precision.value;
		const day = today.value;
		const monthStart = `${day.slice(0, 8)}01`;
		const thirtyDaysAgo = shiftDays(day, -30);

		const todayTotals = summary(entries, places, day, day).totals;
		const balances = partyBalances(entries, places, day);
		const lowStock = stockReport(entries, places)
			.filter((row: any) => row.low)
			.sort((a: any, b: any) => Number(a.quantity) - Number(b.quantity));
		const monthExpenses = expensesByAccount(entries, places, monthStart, day).reduce(
			(total: number, row: any) => total + (Number(row.amount) || 0),
			0,
		);
		const week = dailySales(entries, places, 7, day);
		const maxNet = Math.max(0, ...week.map((row: any) => Number(row.net) || 0));
		const topItems = salesByItem(entries, places, thirtyDaysAgo, day).slice(0, 5);
		const recent = entries
			.map((entry: any, index: number) => ({ entry, index }))
			.filter(({ entry }: any) => entry?.kind === "Sale" || entry?.kind === "Return")
			.sort(
				(a: any, b: any) =>
					String(b.entry.date || "").localeCompare(String(a.entry.date || "")) || b.index - a.index,
			)
			.slice(0, 6)
			.map(({ entry }: any) => entry);
		const biggest = (rows: any[]) =>
			(rows || []).reduce(
				(best: any, row: any) =>
					Number(row?.balance) > 0 && (!best || Number(row.balance) > Number(best.balance))
						? row
						: best,
				null,
			);

		const dueCheques = entries
			.filter(
				(r: any) =>
					r.kind === "Cheques" &&
					["Pending", "Deposited"].includes(r.status) &&
					r.dueDate <= shiftDays(day, 7),
			)
			.sort((a: any, b: any) => String(a.dueDate).localeCompare(String(b.dueDate)))
			.slice(0, 5);
		return {
			error: "",
			salesTarget: salesTargetProgress(
				entries,
				day.slice(0, 7),
				props.settings?.monthlySalesTarget || 0,
				places,
			),
			payrollDue: payrollDue(entries, day, places),
			overdueRentals: overdueRentals(entries, places, day).slice(0, 5),
			overdueRentalCount: overdueRentals(entries, places, day).length,
			dueRecurring: dueRecurring(entries, places, day).slice(0, 5),
			dueRecurringCount: dueRecurring(entries, places, day).length,
			occasions: upcomingOccasions(entries, day, 7).slice(0, 5),
			readyJobs: openJobs(entries, places).filter((j: any) => j.status === "Ready").length,
			overduePlans: overdueInstallments(entries, places, day).slice(0, 5),
			overduePlanCount: overdueInstallments(entries, places, day).length,
			pendingOrders: pendingDeliveries(entries).slice(0, 5),
			pendingOrderCount: pendingDeliveries(entries).length,
			digitalWaiting: entries.filter(
				(r: any) => r.kind === "DigitalInvoices" && r.status !== "Submitted",
			).length,
			dueCheques,
			expiry: expiryAlerts(entries, day).slice(0, 5),
			expiryCount: expiryAlerts(entries, day).length,
			todaySales: todayTotals.Sales ?? 0,
			todayNet: todayTotals["Net sales incl. tax"] ?? 0,
			receivables: balances.totalReceivables ?? 0,
			payables: balances.totalPayables ?? 0,
			owingCustomers: (balances.customers || []).filter((row: any) => Number(row.balance) > 0).length,
			owedSuppliers: (balances.suppliers || []).filter((row: any) => Number(row.balance) > 0).length,
			lowStock,
			monthExpenses,
			monthStart,
			week: week.map((row: any) => ({
				...row,
				height: Number(row.net) > 0 && maxNet > 0 ? Math.max(4, (Number(row.net) / maxNet) * 100) : 0,
			})),
			weekHasSales: week.some((row: any) => Number(row.net) !== 0),
			topItems,
			recent,
			biggestCustomer: biggest(balances.customers),
			biggestSupplier: biggest(balances.suppliers),
		};
	} catch (e) {
		return { error: (e as Error).message || "The dashboard could not be calculated." };
	}
});

const hasAlerts = computed(
	() =>
		!!data.value.lowStock?.length ||
		!!data.value.biggestCustomer ||
		!!data.value.biggestSupplier ||
		!!data.value.dueCheques?.length ||
		!!data.value.overduePlans?.length ||
		!!data.value.pendingOrders?.length ||
		!!data.value.digitalWaiting ||
		!!data.value.payrollDue ||
		!!data.value.overdueRentals?.length ||
		!!data.value.dueRecurring?.length ||
		!!data.value.occasions?.length ||
		!!data.value.readyJobs ||
		!!data.value.expiry?.length,
);
</script>
<template>
	<div class="dash">
		<div class="dash-actions">
			<span class="sa-chip"><v-icon icon="mdi-calendar-outline" />{{ todayLabel }}</span>
			<div class="dash-action-btns">
				<button class="sa-btn sa-btn--lg" @click="emit('navigate', 'billing')">
					<v-icon icon="mdi-cash-register" />Start billing
				</button>
				<button class="sa-btn sa-btn--ghost sa-btn--lg" @click="emit('navigate', 'shift')">
					<v-icon icon="mdi-clock-outline" />Open shift
				</button>
				<button class="sa-btn sa-btn--ghost sa-btn--lg" @click="emit('navigate', 'inventory')">
					<v-icon icon="mdi-folder-outline" />Open inventory
				</button>
			</div>
		</div>

		<p v-if="data.error" class="sa-alert" role="alert">
			<v-icon icon="mdi-alert-circle-outline" />{{ data.error }}
		</p>

		<template v-else>
			<div class="sa-stats dash-kpis">
				<div class="sa-stat sa-stat--accent">
					<small>Today sales</small>
					<strong>{{ money(data.todaySales) }}</strong>
					<span class="dash-sub">{{ dayLabel(today) }} · gross incl. tax</span>
				</div>
				<div class="sa-stat">
					<small>Today net</small>
					<strong>{{ money(data.todayNet) }}</strong>
					<span class="dash-sub">after refunds</span>
				</div>
				<div class="sa-stat">
					<small>Receivables</small>
					<strong>{{ money(data.receivables) }}</strong>
					<span class="dash-sub">
						{{
							data.owingCustomers
								? `${data.owingCustomers} customer(s) owing`
								: "nothing owed to you"
						}}
					</span>
				</div>
				<div class="sa-stat">
					<small>Payables</small>
					<strong>{{ money(data.payables) }}</strong>
					<span class="dash-sub">
						{{
							data.owedSuppliers ? `${data.owedSuppliers} supplier(s) to pay` : "nothing to pay"
						}}
					</span>
				</div>
				<div class="sa-stat">
					<small>Low stock</small>
					<strong :class="{ 'dash-danger': data.lowStock?.length }">
						{{ data.lowStock?.length ?? 0 }}
					</strong>
					<span class="dash-sub">
						{{ data.lowStock?.length ? "item(s) to reorder" : "stock levels healthy" }}
					</span>
				</div>
				<div class="sa-stat">
					<small>Expenses this month</small>
					<strong>{{ money(data.monthExpenses) }}</strong>
					<span class="dash-sub">since {{ dayLabel(data.monthStart || today) }}</span>
				</div>
			</div>

			<section v-if="data.salesTarget && data.salesTarget.target > 0" class="sa-card">
				<div class="sa-card-head">
					<h3 class="sa-section-title"><v-icon icon="mdi-target" />Monthly sales target</h3>
					<span class="sa-chip">{{ data.salesTarget.percent }}%</span>
				</div>
				<p class="sa-help">
					Net sales {{ money(data.salesTarget.actual) }} of
					{{ money(data.salesTarget.target) }} this month ·
					{{ money(data.salesTarget.remaining) }} to go.
				</p>
				<div
					class="sa-progress"
					role="progressbar"
					:aria-valuenow="Math.min(100, data.salesTarget.percent)"
					aria-valuemin="0"
					aria-valuemax="100"
					aria-label="Monthly sales target progress"
				>
					<div
						class="sa-progress-bar"
						:style="{
							width: Math.min(100, Math.max(0, data.salesTarget.percent)) + '%',
						}"
					></div>
				</div>
			</section>

			<div class="dash-grid">
				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-chart-bar" />Last 7 days</h3>
						<span class="sa-chip">Net sales</span>
					</div>
					<div
						class="dash-chart"
						role="img"
						aria-label="Bar chart of net sales for the last 7 days"
					>
						<div
							v-for="row in data.week"
							:key="row.date"
							class="dash-bar-col"
							:title="`${dayLabel(row.date)} · Net ${money(row.net)} · Sales ${money(row.sales)}`"
						>
							<span
								class="dash-bar-value"
								:class="{ 'dash-bar-value--today': row.date === today }"
							>
								{{ Number(row.net) ? compact(row.net) : "" }}
							</span>
							<div class="dash-bar-track">
								<div
									class="dash-bar"
									:class="{
										'dash-bar--today': row.date === today,
										'dash-bar--negative': Number(row.net) < 0,
									}"
									:style="{ height: `${row.height}%` }"
								></div>
							</div>
							<span
								class="dash-bar-label"
								:class="{ 'dash-bar-label--today': row.date === today }"
							>
								{{ weekdayLabel(row.date) }}
							</span>
						</div>
					</div>
					<p v-if="!data.weekHasSales" class="sa-help">No sales in the last 7 days yet.</p>
				</section>

				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-bell-outline" />Needs attention</h3>
						<span v-if="data.lowStock?.length" class="sa-chip">
							{{ data.lowStock.length }} low stock
						</span>
						<span v-if="data.expiryCount" class="sa-chip">
							{{ data.expiryCount }} batch expiry
						</span>
						<span v-if="data.overduePlanCount" class="sa-chip">
							{{ data.overduePlanCount }} overdue qist
						</span>
						<span v-if="data.pendingOrderCount" class="sa-chip">
							{{ data.pendingOrderCount }} delivery pending
						</span>
						<span v-if="data.overdueRentalCount" class="sa-chip"
							>{{ data.overdueRentalCount }} rental overdue</span
						>
						<span v-if="data.dueRecurringCount" class="sa-chip"
							>{{ data.dueRecurringCount }} subscription due</span
						>
					</div>
					<div v-if="hasAlerts" class="sa-rows">
						<div
							v-for="row in data.lowStock?.slice(0, 5)"
							:key="row.item"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-main">
								<v-icon icon="mdi-package-variant-closed" class="dash-warn-icon" />
								<span class="dash-row-text">
									{{ row.name || row.item }}
									<small>
										reorder at {{ quantity(row.reorderLevel)
										}}{{ row.unit ? ` ${row.unit}` : "" }}
									</small>
								</span>
							</span>
							<strong :class="{ 'dash-danger': Number(row.quantity) <= 0 }">
								{{ quantity(row.quantity) }}{{ row.unit ? ` ${row.unit}` : "" }} left
							</strong>
						</div>
						<div
							v-for="cheque in data.dueCheques"
							:key="cheque.reference"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-main">
								<v-icon icon="mdi-bank-outline" class="dash-warn-icon" />
								<span class="dash-row-text">
									Cheque {{ cheque.chequeNumber }} · {{ cheque.party }}
									<small>{{ cheque.status }} · due {{ cheque.dueDate }}</small>
								</span>
							</span>
							<strong>{{ money(Number(cheque.amount)) }}</strong>
						</div>
						<div
							v-for="lot in data.expiry"
							:key="lot.item + lot.batch + lot.warehouse"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-main">
								<v-icon icon="mdi-calendar-alert-outline" class="dash-warn-icon" />
								<span class="dash-row-text">
									{{ lot.name || lot.item }} · batch {{ lot.batch }}
									<small>
										{{ lot.status === "Expired" ? "expired" : "expires" }}
										{{ lot.expiry }} ·
										{{ lot.warehouse }}
									</small>
								</span>
							</span>
							<strong :class="{ 'dash-danger': lot.status === 'Expired' }">
								{{ quantity(lot.quantity) }}{{ lot.unit ? ` ${lot.unit}` : "" }} left
							</strong>
						</div>
						<div
							v-for="plan in data.overduePlans"
							:key="plan.reference"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-main">
								<v-icon icon="mdi-calendar-clock-outline" class="dash-warn-icon" />
								<span class="dash-row-text">
									Installment {{ plan.reference }} · {{ plan.customer }}
									<small
										>{{ plan.overdueCount }} overdue · next due {{ plan.nextDue }}</small
									>
								</span>
							</span>
							<strong class="dash-danger">{{ money(plan.overdueAmount) }} overdue</strong>
						</div>
						<div
							v-for="order in data.pendingOrders"
							:key="order.reference"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-main">
								<v-icon icon="mdi-truck-delivery-outline" class="dash-warn-icon" />
								<span class="dash-row-text">
									Delivery {{ order.reference }} · {{ order.customer }}
									<small
										>{{ order.status
										}}{{ order.rider ? " · rider " + order.rider : "" }} ·
										{{ order.address }}</small
									>
								</span>
							</span>
							<strong>{{ order.saleRef }}</strong>
						</div>
						<div
							v-for="row in data.overdueRentals"
							:key="row.reference"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-main">
								<v-icon icon="mdi-key-outline" class="dash-warn-icon" />
								<span class="dash-row-text">
									Rental {{ row.reference }} · {{ row.itemName }} · {{ row.customer }}
									<small
										>due {{ row.dueDate }} · {{ row.lateDays }} day(s) late — Operations →
										Rental</small
									>
								</span>
							</span>
							<strong class="dash-danger">{{ money(row.lateFee) }} late fee</strong>
						</div>
						<div
							v-for="row in data.dueRecurring"
							:key="row.reference"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-main">
								<v-icon icon="mdi-autorenew" class="dash-warn-icon" />
								<span class="dash-row-text">
									Subscription {{ row.reference }} · {{ row.customer }}
									<small
										>{{ row.description || "Recurring invoice" }} · due
										{{ row.nextDue }} — generate in Operations → Recurring</small
									>
								</span>
							</span>
							<strong>{{ row.amountValue ? money(row.amountValue) : row.cycle }}</strong>
						</div>
						<div
							v-for="row in data.occasions"
							:key="row.code + row.occasion"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-main">
								<v-icon icon="mdi-cake-variant-outline" class="dash-muted-icon" />
								<span class="dash-row-text">
									{{ row.name }} — {{ String(row.occasion).toLowerCase() }}
									<small
										>{{ row.next
										}}{{
											row.inDays === 0 ? " · today" : " · in " + row.inDays + " day(s)"
										}}
										— wish them from Operations → CRM</small
									>
								</span>
							</span>
						</div>
						<div v-if="data.readyJobs" class="sa-row-item dash-row">
							<span class="dash-row-main">
								<v-icon icon="mdi-wrench-outline" class="dash-muted-icon" />
								<span class="dash-row-text">
									Repair jobs ready
									<small
										>{{ data.readyJobs }} job(s) ready for pickup — Operations →
										Jobs</small
									>
								</span>
							</span>
							<strong>{{ data.readyJobs }}</strong>
						</div>
						<div v-if="data.payrollDue" class="sa-row-item dash-row">
							<span class="dash-row-main">
								<v-icon icon="mdi-cash-multiple" class="dash-warn-icon" />
								<span class="dash-row-text">
									Payroll due · {{ data.payrollDue.month }}
									<small>
										{{ data.payrollDue.employees }} employee(s) not paid yet · run it in
										HR → Payroll
									</small>
								</span>
							</span>
							<strong>{{ money(data.payrollDue.estimate) }}</strong>
						</div>
						<div v-if="data.digitalWaiting" class="sa-row-item dash-row">
							<span class="dash-row-main">
								<v-icon icon="mdi-file-certificate-outline" class="dash-warn-icon" />
								<span class="dash-row-text">
									Digital invoices waiting
									<small>Submit from Settings → Digital invoicing</small>
								</span>
							</span>
							<strong>{{ data.digitalWaiting }}</strong>
						</div>
						<div v-if="data.biggestCustomer" class="sa-row-item dash-row">
							<span class="dash-row-main">
								<v-icon icon="mdi-account-arrow-left-outline" class="dash-muted-icon" />
								<span class="dash-row-text">
									{{ data.biggestCustomer.name || data.biggestCustomer.code }}
									<small>largest customer balance</small>
								</span>
							</span>
							<strong>{{ money(data.biggestCustomer.balance) }}</strong>
						</div>
						<div v-if="data.biggestSupplier" class="sa-row-item dash-row">
							<span class="dash-row-main">
								<v-icon icon="mdi-truck-outline" class="dash-muted-icon" />
								<span class="dash-row-text">
									{{ data.biggestSupplier.name || data.biggestSupplier.code }}
									<small>largest supplier balance</small>
								</span>
							</span>
							<strong>{{ money(data.biggestSupplier.balance) }}</strong>
						</div>
					</div>
					<div v-else class="sa-empty">
						<v-icon icon="mdi-check-circle-outline" />
						<p style="margin: 0">All clear — no low stock or outstanding balances.</p>
					</div>
				</section>

				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-trophy-outline" />Top items</h3>
						<span class="sa-chip">Last 30 days</span>
					</div>
					<div v-if="data.topItems?.length" class="sa-rows">
						<div
							v-for="(row, index) in data.topItems"
							:key="row.item"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-main">
								<span class="dash-rank">{{ index + 1 }}</span>
								<span class="dash-row-text">
									{{ row.name || row.item }}
									<small>{{ quantity(row.quantity) }} sold</small>
								</span>
							</span>
							<strong>{{ money(row.revenue) }}</strong>
						</div>
					</div>
					<div v-else class="sa-empty">
						<v-icon icon="mdi-package-variant-closed" />
						<p style="margin: 0">No items sold in the last 30 days.</p>
					</div>
				</section>

				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title">
							<v-icon icon="mdi-receipt-text-outline" />Recent sales
						</h3>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="emit('navigate', 'inventory')"
						>
							View all
						</button>
					</div>
					<div v-if="data.recent?.length" class="sa-rows">
						<div
							v-for="(entry, index) in data.recent"
							:key="`${entry.reference || entry.kind}-${index}`"
							class="sa-row-item dash-row"
						>
							<span class="dash-row-text">
								{{ entry.reference || entry.kind }}
								<small>
									{{ dayLabel(entry.date || "") }} · {{ entry.customer || "Walk-In" }}
									<template v-if="entry.kind === 'Return'"> · Return</template>
								</small>
							</span>
							<strong :class="{ 'dash-danger': entry.kind === 'Return' }">
								{{
									money(
										entry.kind === "Return"
											? -Math.abs(Number(entry.total) || 0)
											: entry.total,
									)
								}}
							</strong>
						</div>
					</div>
					<div v-else class="sa-empty">
						<v-icon icon="mdi-receipt-text-outline" />
						<p style="margin: 0">No sales yet. Start billing to see them here.</p>
					</div>
				</section>
			</div>
		</template>
	</div>
</template>
<style scoped>
.dash {
	display: grid;
	gap: 20px;
	min-width: 0;
}
.dash-actions {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
}
.dash-action-btns {
	display: flex;
	flex-wrap: wrap;
	gap: 10px;
}
.dash-kpis {
	grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
}
.dash-sub {
	font-size: 12.5px;
	color: var(--sa-muted);
}
.sa-stat--accent .dash-sub {
	color: inherit;
	opacity: 0.75;
}
.dash-danger {
	color: var(--sa-danger);
}
.dash-grid {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 20px;
	align-items: start;
}
@media (max-width: 860px) {
	.dash-grid {
		grid-template-columns: minmax(0, 1fr);
	}
}
.dash-chart {
	display: flex;
	gap: 8px;
	height: 168px;
	padding-top: 6px;
}
.dash-bar-col {
	flex: 1 1 0;
	min-width: 0;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 7px;
}
.dash-bar-value {
	font-size: 11px;
	font-weight: 600;
	color: var(--sa-muted);
	font-variant-numeric: tabular-nums;
	min-height: 14px;
	white-space: nowrap;
}
.dash-bar-value--today {
	color: var(--sa-primary);
}
.dash-bar-track {
	flex: 1;
	width: 100%;
	max-width: 44px;
	display: flex;
	align-items: flex-end;
	border-bottom: 1px solid var(--sa-border-soft);
}
.dash-bar {
	width: 100%;
	min-height: 3px;
	border-radius: 7px 7px 0 0;
	background: var(--sa-primary);
	opacity: 0.35;
	transition: height 0.35s ease;
}
.dash-bar--today {
	opacity: 1;
}
.dash-bar--negative {
	background: var(--sa-danger);
	opacity: 0.8;
}
.dash-bar-label {
	font-size: 11.5px;
	font-weight: 600;
	letter-spacing: 0.04em;
	text-transform: uppercase;
	color: var(--sa-muted);
}
.dash-bar-label--today {
	color: var(--sa-primary);
}
.dash-row {
	gap: 12px;
}
.dash-row-main {
	display: flex;
	align-items: center;
	gap: 11px;
	min-width: 0;
}
.dash-row-text {
	display: grid;
	gap: 1px;
	min-width: 0;
	overflow-wrap: anywhere;
}
.dash-row-text small {
	font-size: 12.5px;
	color: var(--sa-muted);
}
.dash-warn-icon {
	color: var(--sa-danger);
	flex: none;
}
.dash-muted-icon {
	color: var(--sa-muted);
	flex: none;
}
.dash-rank {
	flex: none;
	width: 26px;
	height: 26px;
	display: grid;
	place-items: center;
	border-radius: 50%;
	background: var(--sa-primary-soft);
	color: var(--sa-primary);
	font-size: 12.5px;
	font-weight: 700;
	font-variant-numeric: tabular-nums;
}
</style>
