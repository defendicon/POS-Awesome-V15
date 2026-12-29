<script setup lang="ts">
import { ref, computed } from "vue";
import { summary } from "../offline/terminal/billing.mjs";
import {
	profitAndLoss,
	stockReport,
	partyBalances,
	salesByItem,
	branchSales,
	taxSummary,
	expensesByAccount,
	toCsv,
} from "../offline/terminal/reports.mjs";
import { journalEntries } from "../offline/terminal/accounting.mjs";
import { budgetVsActual, salesTargetProgress } from "../offline/terminal/backoffice.mjs";
const props = defineProps<{
	entries: Record<string, unknown>[];
	precision: number;
	settings?: Record<string, any>;
}>();
const from = ref(""),
	to = ref(""),
	limit = ref(100);
const tabs = [
	"Summary",
	"Profit & Loss",
	"Stock",
	"Party balances",
	"Sales by item",
	"Branches",
	"Budget vs Actual",
	"Tax",
	"Expenses",
];
const tab = ref("Summary");
const report = computed(() => {
	try {
		if (to.value && from.value > to.value) throw Error("Choose a valid date range.");
		return { data: summary(props.entries, props.precision, from.value, to.value) };
	} catch (e) {
		return { error: (e as Error).message };
	}
});
const format = (n: number) => n.toFixed(props.precision);
const qty = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 6 });
const today = (() => {
	const now = new Date(),
		pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
})();
// Ranged reports share the From/Through inputs with the Summary view.
function attempt<T>(ranged: boolean, run: () => T): { data?: T; error?: string } {
	try {
		if (ranged && to.value && from.value > to.value) throw Error("Choose a valid date range.");
		return { data: run() };
	} catch (e) {
		return { error: (e as Error).message };
	}
}
const pl = computed(() =>
	attempt(true, () => profitAndLoss(props.entries, props.precision, from.value, to.value)),
);
const plRows = computed(() => {
	const d = pl.value.data;
	if (!d) return [];
	return [
		{ label: "Sales (excl. tax)", amount: d.sales, strong: false },
		{ label: "Less: refunds (excl. tax)", amount: -d.refunds, strong: false },
		{ label: "Net sales", amount: d.netSales, strong: true },
		{ label: "Less: cost of goods sold", amount: -d.cogs, strong: false },
		{ label: "Gross profit", amount: d.grossProfit, strong: true },
		...d.expensesByAccount.map((r: { account: string; amount: number }) => ({
			label: "Expense · " + (r.account || "—"),
			amount: -r.amount,
			strong: false,
		})),
		{ label: "Total expenses", amount: -d.totalExpenses, strong: false },
		{ label: "Net profit", amount: d.netProfit, strong: true },
	];
});
const stock = computed(() => attempt(false, () => stockReport(props.entries, props.precision)));
const stockValue = computed(() =>
	(stock.value.data || []).reduce((sum: number, r: { value: number }) => sum + r.value, 0),
);
const parties = computed(() => attempt(false, () => partyBalances(props.entries, props.precision, today)));
const byItem = computed(() =>
	attempt(true, () => salesByItem(props.entries, props.precision, from.value, to.value)),
);
const branches = computed(() =>
	attempt(true, () => branchSales(props.entries, props.precision, from.value, to.value)),
);
const tax = computed(() =>
	attempt(true, () => taxSummary(props.entries, props.precision, from.value, to.value)),
);
const expenses = computed(() =>
	attempt(true, () => expensesByAccount(props.entries, props.precision, from.value, to.value)),
);
const budgetMonth = ref(today.slice(0, 7));
const budget = computed(() =>
	attempt(false, () =>
		budgetVsActual(
			props.entries,
			journalEntries(props.entries, props.precision, {
				cashMethod: props.settings?.cash,
				bankMethod: props.settings?.bank,
			}),
			budgetMonth.value,
			props.precision,
		),
	),
);
const salesTarget = computed(() =>
	salesTargetProgress(
		props.entries,
		budgetMonth.value,
		props.settings?.monthlySalesTarget || 0,
		props.precision,
	),
);
const expensesTotal = computed(() =>
	(expenses.value.data || []).reduce((sum: number, r: { amount: number }) => sum + r.amount, 0),
);
function downloadCsv(
	filename: string,
	rows: Record<string, unknown>[],
	columns: { key: string; label: string }[],
) {
	const blob = new Blob([toCsv(rows, columns)], {
		type: "text/csv;charset=utf-8",
	});
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	link.click();
	URL.revokeObjectURL(url);
}
const ageingColumns = [
	{ key: "current", label: "Current" },
	{ key: "d31_60", label: "31-60" },
	{ key: "d61_90", label: "61-90" },
	{ key: "over90", label: "90+" },
];
const partyCsvRows = (rows: Record<string, any>[]) => rows.map((r) => ({ ...r, ...r.ageing }));
// WhatsApp khata reminder: wa.me link with a Roman Urdu template.
// Local numbers starting with 0 are treated as Pakistani (+92).
function whatsappLink(row: Record<string, any>) {
	const customer = props.entries.find((r: any) => r.kind === "Customers" && r.code === row.code) as any;
	let phone = String(customer?.phone || "").replace(/\D/g, "");
	if (!phone) return "";
	if (phone.startsWith("0")) phone = "92" + phone.slice(1);
	const store = props.settings?.company || "hamari dukaan";
	const text =
		`Assalam o Alaikum ${row.name}, ${store} ki taraf se yaad dehani hai ke aap ke khate mein ` +
		`${format(row.balance)} ${props.settings?.currency || ""} baqaya hain. ` +
		`Meharbani karke jald adaigi kar dein. Shukriya!`;
	return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}
</script>
<template>
	<div class="sa-form">
		<section class="sa-card">
			<div class="sa-card-head">
				<h3 class="sa-section-title"><v-icon icon="mdi-chart-box-outline" />Reports</h3>
				<span class="sa-chip">Local sales, refunds &amp; spending</span>
			</div>
			<div class="sa-action-chips sa-report-tabs" role="tablist" aria-label="Report">
				<button
					v-for="name in tabs"
					:key="name"
					type="button"
					role="tab"
					:aria-selected="tab === name"
					class="sa-action-chip"
					:class="{ 'sa-action-chip--active': tab === name }"
					@click="tab = name"
				>
					{{ name }}
				</button>
			</div>
			<div class="sa-grid">
				<label class="sa-field">From<input type="date" v-model="from" /></label>
				<label class="sa-field">Through<input type="date" v-model="to" /></label>
			</div>
			<p v-if="tab === 'Stock' || tab === 'Party balances'" class="sa-help">
				{{ tab }} always shows the current position; the date range does not apply.
			</p>
			<p v-if="report.error && tab === 'Summary'" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ report.error }}
			</p>
		</section>

		<template v-if="tab === 'Summary' && report.data">
			<div class="sa-stats">
				<div class="sa-stat sa-stat-label" v-for="(value, label) in report.data.totals" :key="label">
					{{ label }} <strong>{{ format(value) }}</strong>
				</div>
			</div>

			<section class="sa-card">
				<h3 class="sa-section-title"><v-icon icon="mdi-wallet-outline" />Net by payment method</h3>
				<div class="sa-rows">
					<div class="sa-row-item" v-for="r in report.data.methods" :key="r.method">
						<span>{{ r.method }}</span
						><strong>{{ format(r.amount) }}</strong>
					</div>
					<p v-if="!report.data.methods.length" class="sa-help">No payments in this date range.</p>
				</div>
				<p class="sa-help">
					Net payments deduct refunds, paid purchases and expenses. Document amounts below include
					unpaid purchases.
				</p>
			</section>

			<section class="sa-card">
				<div class="sa-card-head">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-file-document-outline" />Documents · {{ report.data.rows.length }}
					</h3>
					<button
						v-if="limit < report.data.rows.length"
						class="sa-btn sa-btn--ghost sa-btn--sm"
						@click="limit += 100"
					>
						Show more
					</button>
				</div>
				<div class="sa-rows">
					<div class="sa-row-item" v-for="(r, i) in report.data.rows.slice(0, limit)" :key="i">
						<span> {{ r.date }} · {{ r.type }} · {{ r.reference }} · {{ r.party }} </span>
						<strong>{{ format(r.amount) }}</strong>
					</div>
					<div v-if="!report.data.rows.length" class="sa-empty">
						<v-icon icon="mdi-file-document-outline" />
						<p style="margin: 0">No documents in this date range.</p>
					</div>
				</div>
			</section>
		</template>

		<template v-else-if="tab === 'Profit & Loss'">
			<p v-if="pl.error" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ pl.error }}
			</p>
			<template v-else-if="pl.data">
				<div class="sa-stats">
					<div class="sa-stat sa-stat-label">
						Net sales <strong>{{ format(pl.data.netSales) }}</strong>
					</div>
					<div class="sa-stat sa-stat-label">
						Gross profit <strong>{{ format(pl.data.grossProfit) }}</strong>
					</div>
					<div class="sa-stat sa-stat-label">
						Expenses <strong>{{ format(pl.data.totalExpenses) }}</strong>
					</div>
					<div class="sa-stat sa-stat-label">
						Net profit <strong>{{ format(pl.data.netProfit) }}</strong>
					</div>
				</div>
				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-trending-up" />Profit &amp; Loss</h3>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv('profit-and-loss.csv', plRows, [
									{ key: 'label', label: 'Line' },
									{ key: 'amount', label: 'Amount' },
								])
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<div class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Line</th>
									<th class="sa-num">Amount</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="r in plRows" :key="r.label" :class="{ 'sa-strong': r.strong }">
									<td>{{ r.label }}</td>
									<td class="sa-num">{{ format(r.amount) }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p class="sa-help">
						Revenue excludes tax. Cost of goods sold values each item at its weighted-average
						purchase cost across all purchases.
					</p>
				</section>
			</template>
		</template>

		<template v-else-if="tab === 'Stock'">
			<p v-if="stock.error" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ stock.error }}
			</p>
			<section v-else-if="stock.data" class="sa-card">
				<div class="sa-card-head">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-package-variant-closed" />Stock · {{ stock.data.length }} items
					</h3>
					<span class="sa-chip">Value {{ format(stockValue) }}</span>
					<button
						class="sa-btn sa-btn--ghost sa-btn--sm"
						@click="
							downloadCsv('stock.csv', stock.data, [
								{ key: 'item', label: 'Item' },
								{ key: 'name', label: 'Name' },
								{ key: 'unit', label: 'Unit' },
								{ key: 'barcode', label: 'Barcode' },
								{ key: 'quantity', label: 'Quantity' },
								{ key: 'avgCost', label: 'Avg cost' },
								{ key: 'value', label: 'Value' },
								{ key: 'reorderLevel', label: 'Reorder level' },
								{ key: 'low', label: 'Low' },
							])
						"
					>
						<v-icon icon="mdi-download-outline" />Download CSV
					</button>
				</div>
				<div v-if="!stock.data.length" class="sa-empty">
					<v-icon icon="mdi-package-variant-closed" />
					<p style="margin: 0">No items in the catalogue yet.</p>
				</div>
				<div v-else class="sa-table-wrap">
					<table class="sa-table">
						<thead>
							<tr>
								<th>Item</th>
								<th>Unit</th>
								<th>Barcode</th>
								<th class="sa-num">Qty</th>
								<th class="sa-num">Avg cost</th>
								<th class="sa-num">Value</th>
								<th class="sa-num">Reorder</th>
								<th>Status</th>
							</tr>
						</thead>
						<tbody>
							<tr v-for="r in stock.data" :key="r.item" :class="{ 'sa-row-low': r.low }">
								<td>
									<strong>{{ r.name }}</strong> <span class="sa-muted">{{ r.item }}</span>
								</td>
								<td>{{ r.unit }}</td>
								<td>{{ r.barcode || "—" }}</td>
								<td class="sa-num">{{ qty(r.quantity) }}</td>
								<td class="sa-num">{{ format(r.avgCost) }}</td>
								<td class="sa-num">{{ format(r.value) }}</td>
								<td class="sa-num">
									{{ r.reorderLevel == null ? "—" : qty(r.reorderLevel) }}
								</td>
								<td>
									<span v-if="r.low" class="sa-chip sa-chip--low">Low stock</span>
									<span v-else class="sa-chip">In stock</span>
								</td>
							</tr>
						</tbody>
					</table>
				</div>
				<p class="sa-help">
					Value uses the weighted-average purchase cost. Items without a reorder level flag low at 5
					or below.
				</p>
			</section>
		</template>

		<template v-else-if="tab === 'Party balances'">
			<p v-if="parties.error" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ parties.error }}
			</p>
			<template v-else-if="parties.data">
				<div class="sa-stats">
					<div class="sa-stat sa-stat-label">
						Total receivables <strong>{{ format(parties.data.totalReceivables) }}</strong>
					</div>
					<div class="sa-stat sa-stat-label">
						Total payables <strong>{{ format(parties.data.totalPayables) }}</strong>
					</div>
				</div>

				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title">
							<v-icon icon="mdi-account-group-outline" />Customers ·
							{{ parties.data.customers.length }}
						</h3>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv('customer-balances.csv', partyCsvRows(parties.data.customers), [
									{ key: 'code', label: 'Code' },
									{ key: 'name', label: 'Name' },
									{ key: 'opening', label: 'Opening' },
									{ key: 'creditSales', label: 'Credit sales' },
									{ key: 'payments', label: 'Payments' },
									{ key: 'balance', label: 'Balance' },
									...ageingColumns,
								])
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<div v-if="!parties.data.customers.length" class="sa-empty">
						<v-icon icon="mdi-account-group-outline" />
						<p style="margin: 0">No customer balances or credit activity yet.</p>
					</div>
					<div v-else class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Customer</th>
									<th class="sa-num">Opening</th>
									<th class="sa-num">Credit sales</th>
									<th class="sa-num">Payments</th>
									<th class="sa-num">Balance</th>
									<th class="sa-num">Current</th>
									<th class="sa-num">31–60</th>
									<th class="sa-num">61–90</th>
									<th class="sa-num">90+</th>
									<th>Reminder</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="r in parties.data.customers" :key="r.code">
									<td>
										<strong>{{ r.name }}</strong>
										<span class="sa-muted">{{ r.code }}</span>
									</td>
									<td class="sa-num">{{ format(r.opening) }}</td>
									<td class="sa-num">{{ format(r.creditSales) }}</td>
									<td class="sa-num">{{ format(r.payments) }}</td>
									<td class="sa-num">
										<strong>{{ format(r.balance) }}</strong>
									</td>
									<td class="sa-num">{{ format(r.ageing.current) }}</td>
									<td class="sa-num">{{ format(r.ageing.d31_60) }}</td>
									<td class="sa-num">{{ format(r.ageing.d61_90) }}</td>
									<td class="sa-num">{{ format(r.ageing.over90) }}</td>
									<td>
										<a
											v-if="r.balance > 0 && whatsappLink(r)"
											class="sa-btn sa-btn--soft sa-btn--sm"
											:href="whatsappLink(r)"
											target="_blank"
											rel="noopener"
										>
											<v-icon icon="mdi-whatsapp" />WhatsApp reminder
										</a>
									</td>
								</tr>
							</tbody>
						</table>
					</div>
				</section>

				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title">
							<v-icon icon="mdi-truck-outline" />Suppliers · {{ parties.data.suppliers.length }}
						</h3>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv('supplier-balances.csv', partyCsvRows(parties.data.suppliers), [
									{ key: 'code', label: 'Code' },
									{ key: 'name', label: 'Name' },
									{ key: 'opening', label: 'Opening' },
									{ key: 'purchases', label: 'Purchases' },
									{ key: 'paid', label: 'Paid at purchase' },
									{ key: 'payments', label: 'Payments' },
									{ key: 'balance', label: 'Balance' },
									...ageingColumns,
								])
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<div v-if="!parties.data.suppliers.length" class="sa-empty">
						<v-icon icon="mdi-truck-outline" />
						<p style="margin: 0">No supplier balances or purchases yet.</p>
					</div>
					<div v-else class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Supplier</th>
									<th class="sa-num">Opening</th>
									<th class="sa-num">Purchases</th>
									<th class="sa-num">Paid at purchase</th>
									<th class="sa-num">Payments</th>
									<th class="sa-num">Balance</th>
									<th class="sa-num">Current</th>
									<th class="sa-num">31–60</th>
									<th class="sa-num">61–90</th>
									<th class="sa-num">90+</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="r in parties.data.suppliers" :key="r.code">
									<td>
										<strong>{{ r.name }}</strong>
										<span class="sa-muted">{{ r.code }}</span>
									</td>
									<td class="sa-num">{{ format(r.opening) }}</td>
									<td class="sa-num">{{ format(r.purchases) }}</td>
									<td class="sa-num">{{ format(r.paid) }}</td>
									<td class="sa-num">{{ format(r.payments) }}</td>
									<td class="sa-num">
										<strong>{{ format(r.balance) }}</strong>
									</td>
									<td class="sa-num">{{ format(r.ageing.current) }}</td>
									<td class="sa-num">{{ format(r.ageing.d31_60) }}</td>
									<td class="sa-num">{{ format(r.ageing.d61_90) }}</td>
									<td class="sa-num">{{ format(r.ageing.over90) }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p class="sa-help">
						Ageing allocates payments to the oldest unpaid documents first; unpaid opening
						balances sit in 90+. A negative balance is an advance.
					</p>
				</section>
			</template>
		</template>

		<template v-else-if="tab === 'Sales by item'">
			<p v-if="byItem.error" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ byItem.error }}
			</p>
			<section v-else-if="byItem.data" class="sa-card">
				<div class="sa-card-head">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-format-list-numbered" />Sales by item · {{ byItem.data.length }}
					</h3>
					<button
						class="sa-btn sa-btn--ghost sa-btn--sm"
						@click="
							downloadCsv('sales-by-item.csv', byItem.data, [
								{ key: 'item', label: 'Item' },
								{ key: 'name', label: 'Name' },
								{ key: 'quantity', label: 'Quantity' },
								{ key: 'revenue', label: 'Revenue' },
							])
						"
					>
						<v-icon icon="mdi-download-outline" />Download CSV
					</button>
				</div>
				<div v-if="!byItem.data.length" class="sa-empty">
					<v-icon icon="mdi-format-list-numbered" />
					<p style="margin: 0">No sales in this date range.</p>
				</div>
				<div v-else class="sa-table-wrap">
					<table class="sa-table">
						<thead>
							<tr>
								<th>Item</th>
								<th class="sa-num">Qty sold</th>
								<th class="sa-num">Revenue</th>
							</tr>
						</thead>
						<tbody>
							<tr v-for="r in byItem.data" :key="r.item">
								<td>
									<strong>{{ r.name }}</strong> <span class="sa-muted">{{ r.item }}</span>
								</td>
								<td class="sa-num">{{ qty(r.quantity) }}</td>
								<td class="sa-num">{{ format(r.revenue) }}</td>
							</tr>
						</tbody>
					</table>
				</div>
				<p class="sa-help">
					Quantities are base units, net of returns. Revenue is before discount and tax.
				</p>
			</section>
		</template>

		<template v-else-if="tab === 'Branches'">
			<p v-if="branches.error" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ branches.error }}
			</p>
			<section v-else-if="branches.data" class="sa-card">
				<div class="sa-card-head">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-source-branch" />Branch-wise sales · {{ branches.data.length }}
					</h3>
					<button
						class="sa-btn sa-btn--ghost sa-btn--sm"
						@click="
							downloadCsv('branch-sales.csv', branches.data, [
								{ key: 'branch', label: 'Branch' },
								{ key: 'count', label: 'Sales' },
								{ key: 'sales', label: 'Sales total' },
								{ key: 'returns', label: 'Returns' },
								{ key: 'netSales', label: 'Net sales' },
								{ key: 'tax', label: 'Tax' },
								{ key: 'credit', label: 'Credit (udhaar)' },
								{ key: 'purchases', label: 'Purchases' },
							])
						"
					>
						<v-icon icon="mdi-download-outline" />Download CSV
					</button>
				</div>
				<div v-if="!branches.data.length" class="sa-empty">
					<v-icon icon="mdi-source-branch" />
					<p style="margin: 0">No branch-tagged sales or purchases in this date range.</p>
				</div>
				<div v-else class="sa-table-wrap">
					<table class="sa-table">
						<thead>
							<tr>
								<th>Branch</th>
								<th class="sa-num">Sales</th>
								<th class="sa-num">Net sales</th>
								<th class="sa-num">Tax</th>
								<th class="sa-num">Credit</th>
								<th class="sa-num">Purchases</th>
							</tr>
						</thead>
						<tbody>
							<tr v-for="r in branches.data" :key="r.branch">
								<td>
									<strong>{{ r.branch || "No branch" }}</strong>
								</td>
								<td class="sa-num">{{ r.count }}</td>
								<td class="sa-num">{{ format(r.netSales) }}</td>
								<td class="sa-num">{{ format(r.tax) }}</td>
								<td class="sa-num">{{ format(r.credit) }}</td>
								<td class="sa-num">{{ format(r.purchases) }}</td>
							</tr>
						</tbody>
					</table>
				</div>
				<p class="sa-help">
					Branches are reporting tags on one device book (Settings default branch, or chosen in
					Billing). Rows add up to the consolidated Summary totals.
				</p>
			</section>
		</template>

		<template v-else-if="tab === 'Budget vs Actual'">
			<section class="sa-card">
				<div class="sa-card-head">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-target" />Budget vs Actual · {{ budgetMonth }}
					</h3>
					<button
						class="sa-btn sa-btn--ghost sa-btn--sm"
						@click="
							downloadCsv('budget-vs-actual.csv', budget.data || [], [
								{ key: 'account', label: 'Account' },
								{ key: 'budget', label: 'Budget' },
								{ key: 'actual', label: 'Actual' },
								{ key: 'variance', label: 'Variance' },
								{ key: 'percentUsed', label: '% used' },
							])
						"
					>
						<v-icon icon="mdi-download-outline" />Download CSV
					</button>
				</div>
				<div class="sa-grid">
					<label class="sa-field">Month<input type="month" v-model="budgetMonth" /></label>
				</div>
				<p class="sa-help">
					Expense budgets are set in Accounting → Registers → Budgets; actuals come from the derived
					journal (expenses, payroll, depreciation and manual journals count).
				</p>
				<template v-if="salesTarget.target > 0">
					<div class="sa-row-item" style="margin-top: 12px">
						<span>
							Monthly sales target
							<small
								>net sales incl. tax {{ format(salesTarget.actual) }} of
								{{ format(salesTarget.target) }} · {{ salesTarget.percent }}% ·
								{{ format(salesTarget.remaining) }} to go</small
							>
						</span>
						<strong>{{ salesTarget.percent }}%</strong>
					</div>
					<div
						class="sa-progress"
						role="progressbar"
						:aria-valuenow="Math.min(100, salesTarget.percent)"
						aria-valuemin="0"
						aria-valuemax="100"
						aria-label="Monthly sales target progress"
					>
						<div
							class="sa-progress-bar"
							:style="{ width: Math.min(100, Math.max(0, salesTarget.percent)) + '%' }"
						></div>
					</div>
				</template>
				<p v-else class="sa-help">
					Set a monthly sales target in Settings → Billing rules to track progress here and on the
					dashboard.
				</p>
				<p v-if="budget.error" class="sa-alert" role="alert">
					<v-icon icon="mdi-alert-circle-outline" />{{ budget.error }}
				</p>
				<div v-else-if="budget.data && !budget.data.length" class="sa-empty">
					<v-icon icon="mdi-target" />
					<p style="margin: 0">
						No budgets for {{ budgetMonth }}. Add them in Accounting → Registers → Budgets.
					</p>
				</div>
				<div v-else-if="budget.data" class="sa-table-wrap">
					<table class="sa-table">
						<thead>
							<tr>
								<th>Account</th>
								<th class="sa-num">Budget</th>
								<th class="sa-num">Actual</th>
								<th class="sa-num">Variance</th>
								<th class="sa-num">% used</th>
							</tr>
						</thead>
						<tbody>
							<tr v-for="r in budget.data" :key="r.account">
								<td>{{ r.account }}</td>
								<td class="sa-num">{{ format(r.budget) }}</td>
								<td class="sa-num">{{ format(r.actual) }}</td>
								<td class="sa-num">
									<strong :class="{ 'sa-owing': r.over }">{{ format(r.variance) }}</strong>
								</td>
								<td class="sa-num">{{ r.percentUsed }}%</td>
							</tr>
						</tbody>
					</table>
				</div>
			</section>
		</template>

		<template v-else-if="tab === 'Tax'">
			<p v-if="tax.error" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ tax.error }}
			</p>
			<template v-else-if="tax.data">
				<div class="sa-stats">
					<div class="sa-stat sa-stat-label">
						Output tax <strong>{{ format(tax.data.outputTax) }}</strong>
					</div>
					<div class="sa-stat sa-stat-label">
						Input tax
						<strong>{{
							tax.data.inputTax == null ? "Not recorded" : format(tax.data.inputTax)
						}}</strong>
					</div>
					<div class="sa-stat sa-stat-label">
						Net tax <strong>{{ format(tax.data.netTax) }}</strong>
					</div>
				</div>
				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-percent-outline" />Tax summary</h3>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv(
									'tax-summary.csv',
									[
										{ line: 'Output tax', amount: tax.data.outputTax },
										{ line: 'Input tax', amount: tax.data.inputTax },
										{ line: 'Net tax', amount: tax.data.netTax },
									],
									[
										{ key: 'line', label: 'Line' },
										{ key: 'amount', label: 'Amount' },
									],
								)
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<p class="sa-help">{{ tax.data.note }}</p>
				</section>
			</template>
		</template>

		<template v-else-if="tab === 'Expenses'">
			<p v-if="expenses.error" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ expenses.error }}
			</p>
			<section v-else-if="expenses.data" class="sa-card">
				<div class="sa-card-head">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-receipt-text-outline" />Expenses by account
					</h3>
					<span class="sa-chip">Total {{ format(expensesTotal) }}</span>
					<button
						class="sa-btn sa-btn--ghost sa-btn--sm"
						@click="
							downloadCsv('expenses-by-account.csv', expenses.data, [
								{ key: 'account', label: 'Account' },
								{ key: 'amount', label: 'Amount' },
								{ key: 'count', label: 'Entries' },
							])
						"
					>
						<v-icon icon="mdi-download-outline" />Download CSV
					</button>
				</div>
				<div v-if="!expenses.data.length" class="sa-empty">
					<v-icon icon="mdi-receipt-text-outline" />
					<p style="margin: 0">No expenses in this date range.</p>
				</div>
				<div v-else class="sa-table-wrap">
					<table class="sa-table">
						<thead>
							<tr>
								<th>Account</th>
								<th class="sa-num">Entries</th>
								<th class="sa-num">Amount</th>
							</tr>
						</thead>
						<tbody>
							<tr v-for="r in expenses.data" :key="r.account">
								<td>{{ r.account || "—" }}</td>
								<td class="sa-num">{{ r.count }}</td>
								<td class="sa-num">{{ format(r.amount) }}</td>
							</tr>
						</tbody>
					</table>
				</div>
			</section>
		</template>
	</div>
</template>
<style scoped>
.sa-stat-label {
	font-size: 11.5px;
	font-weight: 700;
	letter-spacing: 0.09em;
	text-transform: uppercase;
	color: var(--sa-muted);
}
.sa-stat-label strong {
	color: var(--sa-text);
	text-transform: none;
	letter-spacing: -0.02em;
}
.sa-report-tabs {
	margin-bottom: 16px;
}
.sa-table th.sa-num,
.sa-table td.sa-num {
	text-align: right;
}
.sa-table .sa-muted {
	color: var(--sa-muted);
	font-size: 12.5px;
}
.sa-table tr.sa-strong td {
	font-weight: 700;
	background: var(--sa-surface-2, transparent);
}
.sa-table tr.sa-row-low td {
	background: color-mix(in srgb, var(--sa-warning) 14%, transparent);
}
.sa-chip--low {
	color: var(--sa-warning);
	border-color: color-mix(in srgb, var(--sa-warning) 55%, transparent);
}
</style>
