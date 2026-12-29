<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { TerminalHost } from "./terminalHost";
import {
	accountBalances,
	auditTrail,
	balanceSheet,
	cashBook,
	chartOfAccounts,
	journalEntries,
	journalProfitAndLoss,
	ledger,
	trialBalance,
} from "../offline/terminal/accounting.mjs";
import { toCsv } from "../offline/terminal/reports.mjs";

const props = defineProps<{
	host: TerminalHost;
	settings: Record<string, any>;
	users: { id: string; name: string }[];
}>();
const tabs = [
	"Chart of Accounts",
	"Day Book",
	"Ledger",
	"Trial Balance",
	"Profit & Loss",
	"Balance Sheet",
	"Cash & Bank",
	"Audit Log",
];
const tab = ref("Chart of Accounts");
const entries = ref<Record<string, any>[]>([]);
const revision = ref(-1);
const busy = ref(false);
const message = ref("");
const from = ref("");
const to = ref("");
const account = ref("Cash in Hand");
const cashAccount = ref("Cash in Hand");
const auditUser = ref("");
const limit = ref(200);
const today = new Intl.DateTimeFormat("sv-SE", {
	timeZone: props.settings.timezone,
}).format(new Date());
const journalForm = ref({
	reference: "",
	date: today,
	debitAccount: "Drawings",
	creditAccount: "Cash in Hand",
	amount: "",
	narration: "",
});
const accountForm = ref({
	code: "",
	name: "",
	type: "Expense",
	group: "",
	openingBalance: "",
});
const options = computed(() => ({
	cashMethod: props.settings.cash,
	bankMethod: props.settings.bank,
}));
const precision = computed(() => props.settings.precision);
const format = (n: number) =>
	Number(n).toLocaleString(undefined, {
		minimumFractionDigits: precision.value,
		maximumFractionDigits: precision.value,
	});
const side = (balance: number) =>
	balance === 0 ? "—" : format(Math.abs(balance)) + (balance > 0 ? " Dr" : " Cr");
function attempt<T>(run: () => T): { data?: T; error?: string } {
	try {
		if (to.value && from.value > to.value) throw Error("Choose a valid date range.");
		return { data: run() };
	} catch (e) {
		return { error: (e as Error).message };
	}
}
const chart = computed(() =>
	attempt(() => accountBalances(entries.value, precision.value, options.value, to.value)),
);
const chartGroups = computed(() => {
	const groups = new Map<string, any[]>();
	for (const row of chart.value.data || []) {
		const label = row.type + " · " + row.group;
		if (!groups.has(label)) groups.set(label, []);
		groups.get(label)!.push(row);
	}
	return Array.from(groups, ([label, rows]) => ({ label, rows }));
});
const dayBook = computed(() =>
	attempt(() => journalEntries(entries.value, precision.value, options.value, from.value, to.value)),
);
const dayBookTotals = computed(() => ({
	debit: (dayBook.value.data || []).reduce((sum: number, r: any) => sum + r.debit, 0),
	credit: (dayBook.value.data || []).reduce((sum: number, r: any) => sum + r.credit, 0),
}));
const accountNames = computed(() => chartOfAccounts(entries.value).map((a: any) => a.name));
const ledgerData = computed(() =>
	attempt(() => ledger(entries.value, precision.value, account.value, options.value, from.value, to.value)),
);
const trial = computed(() =>
	attempt(() => trialBalance(entries.value, precision.value, options.value, to.value)),
);
const pl = computed(() =>
	attempt(() => journalProfitAndLoss(entries.value, precision.value, options.value, from.value, to.value)),
);
const sheet = computed(() =>
	attempt(() => balanceSheet(entries.value, precision.value, options.value, to.value)),
);
const cash = computed(() =>
	attempt(() =>
		cashBook(entries.value, precision.value, cashAccount.value, options.value, from.value, to.value),
	),
);
const audit = computed(() =>
	auditTrail(entries.value, props.users, 500).filter(
		(row: any) => !auditUser.value || row.by === auditUser.value,
	),
);
async function load() {
	const result = await props.host.standalone!({ op: "records" });
	if (result.error || !result.value) throw Error(result.error || "Unable to open records");
	const book = result.value as { entries: Record<string, any>[]; revision: number };
	entries.value = book.entries;
	revision.value = book.revision;
	if (!journalForm.value.reference) journalForm.value.reference = "JV-" + (book.revision + 1);
}
async function act(fn: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		await fn();
	} catch (e) {
		message.value = e instanceof Error ? e.message : "Unable to read data";
	} finally {
		busy.value = false;
	}
}
async function saveRows(kind: string, row: Record<string, string>, done: string) {
	const result = await props.host.standalone!({
		op: "records",
		kind,
		revision: revision.value,
		rows: [JSON.parse(JSON.stringify(row))],
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to save");
	await load();
	message.value = done;
}
function openLedger(name: string) {
	account.value = name;
	tab.value = "Ledger";
}
function downloadCsv(
	filename: string,
	rows: Record<string, unknown>[],
	columns: { key: string; label: string }[],
) {
	const blob = new Blob([toCsv(rows, columns)], { type: "text/csv;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	link.click();
	URL.revokeObjectURL(url);
}
onMounted(() => act(load));
</script>
<template>
	<section class="sa-form">
		<fieldset :disabled="busy" class="sa-form">
			<div class="sa-card">
				<div class="sa-card-head">
					<div>
						<h2 class="sa-section-title">
							<v-icon icon="mdi-book-open-page-variant-outline" />Accounting
						</h2>
						<p class="sa-help" style="margin-top: 6px">
							Double-entry books derived from your sales, purchases, khata and expenses ·
							{{ settings.currency }}
						</p>
					</div>
					<div class="sa-toolbar">
						<label class="sa-field">From<input type="date" v-model="from" /></label>
						<label class="sa-field">Through<input type="date" v-model="to" /></label>
						<button class="sa-btn sa-btn--ghost" @click="act(load)">
							<v-icon icon="mdi-refresh" />Refresh
						</button>
					</div>
				</div>
				<div class="sa-action-chips" role="tablist" aria-label="Accounting">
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
				<p v-if="message" role="status" class="sa-help">{{ message }}</p>
			</div>

			<div v-if="revision < 0" class="sa-card">
				<p class="sa-loading" role="status"><span class="sa-spinner" />Opening books…</p>
			</div>

			<template v-else-if="tab === 'Chart of Accounts'">
				<p v-if="chart.error" class="sa-alert" role="alert">{{ chart.error }}</p>
				<section v-else class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title">
							<v-icon icon="mdi-format-list-bulleted" />Chart of Accounts
						</h3>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv('chart-of-accounts.csv', chart.data || [], [
									{ key: 'code', label: 'Code' },
									{ key: 'name', label: 'Account' },
									{ key: 'type', label: 'Type' },
									{ key: 'group', label: 'Group' },
									{ key: 'balance', label: 'Balance (Dr +)' },
								])
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<p class="sa-help">Tap an account to open its ledger. Balances are as of Through date.</p>
					<div v-for="group in chartGroups" :key="group.label">
						<h4 class="sa-group-title">{{ group.label }}</h4>
						<div class="sa-table-wrap">
							<table class="sa-table">
								<thead>
									<tr>
										<th>Code</th>
										<th>Account</th>
										<th class="sa-num">Debit</th>
										<th class="sa-num">Credit</th>
										<th class="sa-num">Balance</th>
									</tr>
								</thead>
								<tbody>
									<tr
										v-for="row in group.rows"
										:key="row.name"
										class="sa-clickable"
										@click="openLedger(row.name)"
									>
										<td>{{ row.code || "—" }}</td>
										<td>
											<strong>{{ row.name }}</strong>
											<span v-if="!row.seeded" class="sa-chip sa-chip--mini"
												>custom</span
											>
										</td>
										<td class="sa-num">{{ row.debit ? format(row.debit) : "—" }}</td>
										<td class="sa-num">{{ row.credit ? format(row.credit) : "—" }}</td>
										<td class="sa-num">
											<strong>{{ side(row.balance) }}</strong>
										</td>
									</tr>
								</tbody>
							</table>
						</div>
					</div>
				</section>
				<form
					class="sa-card sa-form"
					@submit.prevent="
						act(async () => {
							await saveRows('Accounts', accountForm, 'Account saved.');
							accountForm = {
								code: '',
								name: '',
								type: 'Expense',
								group: '',
								openingBalance: '',
							};
						})
					"
				>
					<h3 class="sa-section-title"><v-icon icon="mdi-plus-circle-outline" />Add account</h3>
					<div class="sa-grid">
						<label class="sa-field">Code<input v-model="accountForm.code" required /></label>
						<label class="sa-field">Name<input v-model="accountForm.name" required /></label>
						<label class="sa-field"
							>Type<select v-model="accountForm.type">
								<option>Asset</option>
								<option>Liability</option>
								<option>Equity</option>
								<option>Income</option>
								<option>Expense</option>
							</select></label
						>
						<label class="sa-field"
							>Group<input v-model="accountForm.group" placeholder="e.g. Fixed Assets"
						/></label>
						<label class="sa-field"
							>Opening balance<input
								v-model="accountForm.openingBalance"
								inputmode="decimal"
								placeholder="0"
						/></label>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn"><v-icon icon="mdi-content-save-outline" />Save account</button>
					</div>
				</form>
			</template>

			<template v-else-if="tab === 'Day Book'">
				<form
					class="sa-card sa-form"
					@submit.prevent="
						act(async () => {
							await saveRows('Journals', journalForm, 'Journal voucher saved.');
							journalForm.amount = '';
							journalForm.narration = '';
							journalForm.reference = 'JV-' + (revision + 1);
						})
					"
				>
					<h3 class="sa-section-title">
						<v-icon icon="mdi-notebook-edit-outline" />Journal voucher
					</h3>
					<p class="sa-help">
						For drawings, capital, loans and corrections. Customer/supplier receipts and payments
						belong in Records → Payments.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Reference<input v-model="journalForm.reference" required
						/></label>
						<label class="sa-field"
							>Date<input type="date" v-model="journalForm.date" required
						/></label>
						<label class="sa-field"
							>Debit account<select v-model="journalForm.debitAccount">
								<option v-for="name in accountNames" :key="name">{{ name }}</option>
							</select></label
						>
						<label class="sa-field"
							>Credit account<select v-model="journalForm.creditAccount">
								<option v-for="name in accountNames" :key="name">{{ name }}</option>
							</select></label
						>
						<label class="sa-field"
							>Amount<input v-model="journalForm.amount" inputmode="decimal" required
						/></label>
						<label class="sa-field"
							>Narration<input v-model="journalForm.narration" placeholder="Why this entry?"
						/></label>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn">
							<v-icon icon="mdi-content-save-outline" />Save journal voucher
						</button>
					</div>
				</form>
				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-book-outline" />Day Book</h3>
						<span class="sa-chip">
							Dr {{ format(dayBookTotals.debit) }} · Cr {{ format(dayBookTotals.credit) }}
						</span>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv('day-book.csv', dayBook.data || [], [
									{ key: 'date', label: 'Date' },
									{ key: 'reference', label: 'Reference' },
									{ key: 'kind', label: 'Type' },
									{ key: 'account', label: 'Account' },
									{ key: 'debit', label: 'Debit' },
									{ key: 'credit', label: 'Credit' },
									{ key: 'narration', label: 'Narration' },
								])
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<p v-if="dayBook.error" class="sa-alert" role="alert">{{ dayBook.error }}</p>
					<div v-else-if="dayBook.data?.length" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Date</th>
									<th>Reference</th>
									<th>Account</th>
									<th class="sa-num">Debit</th>
									<th class="sa-num">Credit</th>
									<th>Narration</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="(row, i) in dayBook.data.slice(0, limit)" :key="i">
									<td>{{ row.date || "Opening" }}</td>
									<td>{{ row.reference }}</td>
									<td>
										<button
											type="button"
											class="sa-link"
											@click="openLedger(row.account)"
										>
											{{ row.account }}
										</button>
									</td>
									<td class="sa-num">{{ row.debit ? format(row.debit) : "—" }}</td>
									<td class="sa-num">{{ row.credit ? format(row.credit) : "—" }}</td>
									<td class="sa-muted">{{ row.narration }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<div v-else class="sa-empty">
						<v-icon icon="mdi-book-outline" />
						<p style="margin: 0">No postings in this range yet.</p>
					</div>
					<button
						v-if="(dayBook.data?.length || 0) > limit"
						class="sa-btn sa-btn--ghost"
						@click="limit += 200"
					>
						Show more
					</button>
				</section>
			</template>

			<template v-else-if="tab === 'Ledger'">
				<section class="sa-card">
					<div class="sa-card-head">
						<label class="sa-field" style="min-width: 240px"
							>Account<select v-model="account">
								<option v-for="name in accountNames" :key="name">{{ name }}</option>
							</select></label
						>
						<span v-if="ledgerData.data" class="sa-chip">
							Closing {{ side(ledgerData.data.closing) }}
						</span>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv('ledger.csv', ledgerData.data?.rows || [], [
									{ key: 'date', label: 'Date' },
									{ key: 'reference', label: 'Reference' },
									{ key: 'narration', label: 'Narration' },
									{ key: 'debit', label: 'Debit' },
									{ key: 'credit', label: 'Credit' },
									{ key: 'balance', label: 'Balance (Dr +)' },
								])
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<p v-if="ledgerData.error" class="sa-alert" role="alert">{{ ledgerData.error }}</p>
					<div v-else-if="ledgerData.data" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Date</th>
									<th>Reference</th>
									<th>Narration</th>
									<th class="sa-num">Debit</th>
									<th class="sa-num">Credit</th>
									<th class="sa-num">Balance</th>
								</tr>
							</thead>
							<tbody>
								<tr class="sa-strong">
									<td colspan="5">Opening balance</td>
									<td class="sa-num">{{ side(ledgerData.data.opening) }}</td>
								</tr>
								<tr v-for="(row, i) in ledgerData.data.rows" :key="i">
									<td>{{ row.date || "Opening" }}</td>
									<td>{{ row.reference }}</td>
									<td class="sa-muted">{{ row.narration }}</td>
									<td class="sa-num">{{ row.debit ? format(row.debit) : "—" }}</td>
									<td class="sa-num">{{ row.credit ? format(row.credit) : "—" }}</td>
									<td class="sa-num">{{ side(row.balance) }}</td>
								</tr>
								<tr class="sa-strong">
									<td colspan="5">Closing balance</td>
									<td class="sa-num">{{ side(ledgerData.data.closing) }}</td>
								</tr>
							</tbody>
						</table>
					</div>
				</section>
			</template>

			<template v-else-if="tab === 'Trial Balance'">
				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-scale-balance" />Trial Balance</h3>
						<span v-if="trial.data" class="sa-chip">
							{{ trial.data.balanced ? "Balanced" : "Out of balance" }}
						</span>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv('trial-balance.csv', trial.data?.rows || [], [
									{ key: 'code', label: 'Code' },
									{ key: 'name', label: 'Account' },
									{ key: 'debitBalance', label: 'Debit' },
									{ key: 'creditBalance', label: 'Credit' },
								])
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<p v-if="trial.error" class="sa-alert" role="alert">{{ trial.error }}</p>
					<div v-else-if="trial.data" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Code</th>
									<th>Account</th>
									<th class="sa-num">Debit</th>
									<th class="sa-num">Credit</th>
								</tr>
							</thead>
							<tbody>
								<tr
									v-for="row in trial.data.rows"
									:key="row.name"
									class="sa-clickable"
									@click="openLedger(row.name)"
								>
									<td>{{ row.code || "—" }}</td>
									<td>{{ row.name }}</td>
									<td class="sa-num">
										{{ row.debitBalance ? format(row.debitBalance) : "—" }}
									</td>
									<td class="sa-num">
										{{ row.creditBalance ? format(row.creditBalance) : "—" }}
									</td>
								</tr>
								<tr class="sa-strong">
									<td colspan="2">Total</td>
									<td class="sa-num">{{ format(trial.data.totalDebit) }}</td>
									<td class="sa-num">{{ format(trial.data.totalCredit) }}</td>
								</tr>
							</tbody>
						</table>
					</div>
				</section>
			</template>

			<template v-else-if="tab === 'Profit & Loss'">
				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-chart-line" />Profit &amp; Loss</h3>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv(
									'profit-and-loss.csv',
									[
										...(pl.data?.income || []).map((r: any) => ({
											section: 'Income',
											...r,
										})),
										...(pl.data?.expenses || []).map((r: any) => ({
											section: 'Expense',
											...r,
										})),
										{ section: 'Net profit', account: '', amount: pl.data?.netProfit },
									],
									[
										{ key: 'section', label: 'Section' },
										{ key: 'account', label: 'Account' },
										{ key: 'amount', label: 'Amount' },
									],
								)
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<p v-if="pl.error" class="sa-alert" role="alert">{{ pl.error }}</p>
					<div v-else-if="pl.data" class="sa-table-wrap">
						<table class="sa-table">
							<tbody>
								<tr class="sa-strong">
									<td colspan="2">Income</td>
								</tr>
								<tr v-for="row in pl.data.income" :key="row.account">
									<td>{{ row.account }}</td>
									<td class="sa-num">{{ format(row.amount) }}</td>
								</tr>
								<tr class="sa-strong">
									<td>Total income</td>
									<td class="sa-num">{{ format(pl.data.totalIncome) }}</td>
								</tr>
								<tr class="sa-strong">
									<td colspan="2">Expenses</td>
								</tr>
								<tr v-for="row in pl.data.expenses" :key="row.account">
									<td>{{ row.account }}</td>
									<td class="sa-num">{{ format(row.amount) }}</td>
								</tr>
								<tr class="sa-strong">
									<td>Total expenses</td>
									<td class="sa-num">{{ format(pl.data.totalExpenses) }}</td>
								</tr>
								<tr class="sa-strong sa-total">
									<td>Net profit</td>
									<td class="sa-num">{{ format(pl.data.netProfit) }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p class="sa-help">
						From the journal: includes manual journals and stock adjustments, so it can differ
						from Records → Reports by those entries.
					</p>
				</section>
			</template>

			<template v-else-if="tab === 'Balance Sheet'">
				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-scale-balance" />Balance Sheet</h3>
						<span v-if="sheet.data" class="sa-chip">
							{{ sheet.data.balanced ? "Balanced" : "Out of balance" }}
						</span>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv(
									'balance-sheet.csv',
									[
										...(sheet.data?.assets || []).map((r: any) => ({
											section: 'Assets',
											...r,
										})),
										...(sheet.data?.liabilities || []).map((r: any) => ({
											section: 'Liabilities',
											...r,
										})),
										...(sheet.data?.equity || []).map((r: any) => ({
											section: 'Equity',
											...r,
										})),
										{
											section: 'Equity',
											account: 'Retained profit',
											amount: sheet.data?.retainedProfit,
										},
									],
									[
										{ key: 'section', label: 'Section' },
										{ key: 'account', label: 'Account' },
										{ key: 'amount', label: 'Amount' },
									],
								)
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<p v-if="sheet.error" class="sa-alert" role="alert">{{ sheet.error }}</p>
					<div v-else-if="sheet.data" class="sa-table-wrap">
						<table class="sa-table">
							<tbody>
								<tr class="sa-strong">
									<td colspan="2">Assets</td>
								</tr>
								<tr v-for="row in sheet.data.assets" :key="row.account">
									<td>{{ row.account }}</td>
									<td class="sa-num">{{ format(row.amount) }}</td>
								</tr>
								<tr class="sa-strong">
									<td>Total assets</td>
									<td class="sa-num">{{ format(sheet.data.totalAssets) }}</td>
								</tr>
								<tr class="sa-strong">
									<td colspan="2">Liabilities</td>
								</tr>
								<tr v-for="row in sheet.data.liabilities" :key="row.account">
									<td>{{ row.account }}</td>
									<td class="sa-num">{{ format(row.amount) }}</td>
								</tr>
								<tr class="sa-strong">
									<td>Total liabilities</td>
									<td class="sa-num">{{ format(sheet.data.totalLiabilities) }}</td>
								</tr>
								<tr class="sa-strong">
									<td colspan="2">Equity</td>
								</tr>
								<tr v-for="row in sheet.data.equity" :key="row.account">
									<td>{{ row.account }}</td>
									<td class="sa-num">{{ format(row.amount) }}</td>
								</tr>
								<tr>
									<td>Retained profit</td>
									<td class="sa-num">{{ format(sheet.data.retainedProfit) }}</td>
								</tr>
								<tr class="sa-strong">
									<td>Total equity</td>
									<td class="sa-num">{{ format(sheet.data.totalEquity) }}</td>
								</tr>
								<tr class="sa-strong sa-total">
									<td>Liabilities + Equity</td>
									<td class="sa-num">{{ format(sheet.data.totalLiabilitiesEquity) }}</td>
								</tr>
							</tbody>
						</table>
					</div>
				</section>
			</template>

			<template v-else-if="tab === 'Cash & Bank'">
				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title">
							<v-icon icon="mdi-wallet-outline" />Cash &amp; Bank Book
						</h3>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv('cash-bank-book.csv', cash.data?.rows || [], [
									{ key: 'date', label: 'Date' },
									{ key: 'debit', label: 'In (Debit)' },
									{ key: 'credit', label: 'Out (Credit)' },
									{ key: 'closing', label: 'Closing balance' },
								])
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<div class="sa-action-chips">
						<button
							v-for="name in ['Cash in Hand', 'Bank', 'Mobile Wallet']"
							:key="name"
							type="button"
							class="sa-action-chip"
							:class="{ 'sa-action-chip--active': cashAccount === name }"
							@click="cashAccount = name"
						>
							{{ name }}
						</button>
					</div>
					<p v-if="cash.error" class="sa-alert" role="alert">{{ cash.error }}</p>
					<div v-else-if="cash.data" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Date</th>
									<th class="sa-num">In</th>
									<th class="sa-num">Out</th>
									<th class="sa-num">Closing balance</th>
								</tr>
							</thead>
							<tbody>
								<tr class="sa-strong">
									<td>Opening balance</td>
									<td class="sa-num">—</td>
									<td class="sa-num">—</td>
									<td class="sa-num">{{ side(cash.data.opening) }}</td>
								</tr>
								<tr v-for="row in cash.data.rows" :key="row.date">
									<td>{{ row.date || "Opening" }}</td>
									<td class="sa-num">{{ row.debit ? format(row.debit) : "—" }}</td>
									<td class="sa-num">{{ row.credit ? format(row.credit) : "—" }}</td>
									<td class="sa-num">{{ side(row.closing) }}</td>
								</tr>
								<tr class="sa-strong">
									<td>Closing balance</td>
									<td class="sa-num">—</td>
									<td class="sa-num">—</td>
									<td class="sa-num">{{ side(cash.data.closing) }}</td>
								</tr>
							</tbody>
						</table>
					</div>
				</section>
			</template>

			<template v-else-if="tab === 'Audit Log'">
				<section class="sa-card">
					<div class="sa-card-head">
						<h3 class="sa-section-title"><v-icon icon="mdi-history" />Audit Log</h3>
						<label class="sa-field" style="min-width: 200px"
							>User<select v-model="auditUser">
								<option value="">All users</option>
								<option v-for="user in users" :key="user.id" :value="user.id">
									{{ user.name }}
								</option>
							</select></label
						>
						<button
							class="sa-btn sa-btn--ghost sa-btn--sm"
							@click="
								downloadCsv('audit-log.csv', audit, [
									{ key: 'date', label: 'Date' },
									{ key: 'byName', label: 'User' },
									{ key: 'kind', label: 'Type' },
									{ key: 'reference', label: 'Reference' },
									{ key: 'summary', label: 'Summary' },
								])
							"
						>
							<v-icon icon="mdi-download-outline" />Download CSV
						</button>
					</div>
					<div v-if="audit.length" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Date</th>
									<th>User</th>
									<th>Type</th>
									<th>Reference</th>
									<th>Summary</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="(row, i) in audit.slice(0, limit)" :key="i">
									<td>{{ row.date || "—" }}</td>
									<td>{{ row.byName }}</td>
									<td>{{ row.kind }}</td>
									<td>{{ row.reference }}</td>
									<td class="sa-muted">{{ row.summary }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<div v-else class="sa-empty">
						<v-icon icon="mdi-history" />
						<p style="margin: 0">No activity recorded for this user yet.</p>
					</div>
				</section>
			</template>
		</fieldset>
	</section>
</template>
<style scoped>
.sa-form,
.sa-card {
	grid-template-columns: minmax(0, 1fr);
}
.sa-table th.sa-num,
.sa-table td.sa-num {
	text-align: right;
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}
.sa-table .sa-muted {
	color: var(--sa-muted);
}
.sa-table tr.sa-strong td {
	font-weight: 700;
}
.sa-table tr.sa-total td {
	border-top: 2px solid var(--sa-border);
	font-size: 15px;
}
.sa-clickable {
	cursor: pointer;
}
.sa-link {
	border: 0;
	background: transparent;
	color: inherit;
	font: inherit;
	font-weight: 600;
	cursor: pointer;
	padding: 0;
	text-align: left;
}
.sa-link:hover {
	color: var(--sa-primary);
	text-decoration: underline;
}
.sa-group-title {
	margin: 18px 0 8px;
	font-size: 12px;
	font-weight: 800;
	letter-spacing: 0.09em;
	text-transform: uppercase;
	color: var(--sa-muted);
}
.sa-chip--mini {
	margin-left: 8px;
	padding: 2px 8px;
	font-size: 11px;
}
section,
fieldset,
.sa-card,
.sa-table-wrap {
	min-width: 0;
	max-width: 100%;
}
</style>
