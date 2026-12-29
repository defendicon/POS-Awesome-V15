<script setup lang="ts">
import { computed, ref, onMounted, watch } from "vue";
import type { TerminalHost } from "./terminalHost";
import LocalReports from "./LocalReports.vue";
import LocalLabels from "./LocalLabels.vue";
import { columns, inventory, optionalFields } from "../offline/terminal/records.mjs";
import {
	batchStock,
	branchCodes,
	serialRegister,
	warehouseCodes,
	warehouseStock,
} from "../offline/terminal/inventoryCore.mjs";
import { chartOfAccounts } from "../offline/terminal/accounting.mjs";
import { giftCards, installments } from "../offline/terminal/operations.mjs";
import { partyStatement, statementHtml, statementText, waLink } from "../offline/terminal/verticals.mjs";
const props = defineProps<{
	host: TerminalHost;
	settings: Record<string, any>;
	title?: string;
	icon?: string;
	kinds?: string[];
}>();
type Row = Record<string, string>;
const allViews: Record<string, string> = {
	...columns,
	Reports: "",
	Labels: "",
	Inventory: "item name unit barcode quantity",
	Batches: "item name batch expiry warehouse quantity status",
	Serials: "serial item name status warehouse batch expiry warrantyUntil customer saleReference",
	WarehouseStock: "item name warehouse quantity unit",
	Ledger: "date item unit type reference supplier warehouse batch change balance reason by",
};
// Register-style modules show only their own subset of registers.
const views = Object.fromEntries(
	(props.kinds?.length ? props.kinds : Object.keys(allViews))
		.filter((k) => k in allViews)
		.map((k) => [k, allViews[k]!]),
);
const kind = ref<string>(Object.keys(views)[0] || "Items");
// If the module subset changes under a reused component, never keep a
// register kind that belongs to another module.
watch(
	() => props.kinds,
	() => {
		if (!(kind.value in views)) kind.value = Object.keys(views)[0] || "Items";
	},
);
const fields = computed(() => (views[kind.value] || "").split(" ").filter(Boolean));
const report = computed(() =>
	["Inventory", "Ledger", "Batches", "Serials", "WarehouseStock"].includes(kind.value),
);
// Batch/serial/warehouse fields stay behind a collapsible section so
// the default purchase/opening flow is unchanged.
const extraFieldNames = ["batch", "expiry", "serials", "warehouse", "branch"];
const mainFields = computed(() =>
	["Purchases", "Opening", "Adjustments", "PurchaseReturns", "Production"].includes(kind.value)
		? fields.value.filter((f) => !extraFieldNames.includes(f))
		: fields.value,
);
const extraFields = computed(() =>
	["Purchases", "Opening", "Adjustments", "PurchaseReturns", "Production"].includes(kind.value)
		? fields.value.filter((f) => extraFieldNames.includes(f))
		: [],
);
const lines = ref<Row[]>([]);
const limit = ref(100);
const purchaseRows = computed(() => [
	form.value,
	...lines.value.map((line) => ({
		...form.value,
		// Blank optional line fields inherit the header (warehouse/branch);
		// batch/expiry/serials blank simply means none for that line.
		...Object.fromEntries(
			Object.entries(line).filter(([f, v]) => v !== "" || !["warehouse", "branch"].includes(f)),
		),
	})),
]);
const multiLine = computed(() =>
	["Purchases", "Orders", "PurchaseReturns", "Transfers"].includes(kind.value),
);
const lineFields = computed(() =>
	kind.value === "Purchases"
		? ["item", "unit", "quantity", "rate", "tax"]
		: kind.value === "Transfers"
			? ["item", "unit", "quantity"]
			: ["item", "unit", "quantity", "rate"],
);
const lineExtraFields = computed(() =>
	kind.value === "Purchases"
		? ["batch", "expiry", "serials", "warehouse"]
		: kind.value === "Transfers"
			? ["batch", "expiry", "serials"]
			: kind.value === "PurchaseReturns"
				? ["warehouse", "batch", "serials"]
				: [],
);

const entries = ref<Row[]>([]),
	revision = ref(-1),
	form = ref<Row>({}),
	pending = ref<Row[]>([]),
	query = ref(""),
	message = ref(""),
	busy = ref(false),
	editing = ref(false);
const stock = computed(() => inventory(entries.value));
const today = () =>
	new Intl.DateTimeFormat("sv-SE", { timeZone: props.settings.timezone }).format(new Date());
const source = computed<Row[]>(() => {
	const k = kind.value;
	if (k === "Ledger" || k === "Inventory") return stock.value[k] as Row[];
	if (k === "Batches") return batchStock(entries.value, today()) as unknown as Row[];
	if (k === "Serials") return serialRegister(entries.value) as unknown as Row[];
	if (k === "WarehouseStock") return warehouseStock(entries.value) as unknown as Row[];
	if (k === "Installments")
		return installments(entries.value, props.settings.precision, today()).map((plan: any) => ({
			...plan,
			data: plan.schedule.map((row: any) => row.due + ": " + row.remaining).join(" · "),
			paid: String(plan.paid),
			remaining: String(plan.remaining),
			overdue: plan.overdueCount ? plan.overdueCount + " (" + plan.overdueAmount + ")" : "",
		})) as unknown as Row[];
	if (k === "GiftCards")
		return giftCards(entries.value, props.settings.precision, today()).map((card: any) => ({
			...card,
			balance: String(card.balance),
			redeemed: String(card.redeemed),
		})) as unknown as Row[];
	return entries.value
		.filter((r) => r.kind === k)
		.map((r) =>
			k === "Purchases" && r.outstanding != null
				? { ...r, invoiceTotal: r.invoiceTotal ?? r.total! }
				: r,
		);
});
const history = computed(() => {
	const rows = source.value.filter((r) =>
		Object.values(r).join(" ").toLowerCase().includes(query.value.toLowerCase()),
	);
	// Derived views keep their own order (batches soonest-expiry first,
	// serials by item/serial, warehouse stock by warehouse); registers
	// and the ledger show newest first.
	return ["Batches", "Serials", "WarehouseStock"].includes(kind.value) ? rows : rows.reverse();
});
const headers = computed(() =>
	kind.value === "Installments"
		? [...fields.value, "paid", "remaining", "overdue"]
		: kind.value === "GiftCards"
			? [...fields.value, "redeemed", "balance"]
			: kind.value === "Purchases"
				? [...fields.value, "total", "invoiceTotal", "outstanding", "received"]
				: ["Orders", "PurchaseReturns"].includes(kind.value)
					? [...fields.value, "total", "invoiceTotal", "received"]
					: fields.value,
);
const transaction = computed(
	() =>
		report.value ||
		[
			"Purchases",
			"Expenses",
			"Opening",
			"Adjustments",
			"Payments",
			"Journals",
			"PurchaseReturns",
			"Transfers",
			"Production",
		].includes(kind.value),
);
const choices = computed<Record<string, string[]>>(() => ({
	direction: ["In", "Out"],
	partyType: ["Customer", "Supplier"],
	status:
		kind.value === "Quotes"
			? ["Open", "Converted", "Expired", "Cancelled"]
			: kind.value === "Orders"
				? ["Open", "Received", "Cancelled"]
				: kind.value === "GiftCards"
					? ["Active", "Blocked"]
					: kind.value === "Installments"
						? ["Active", "Cancelled"]
						: kind.value === "Layaway"
							? ["Active", "Completed", "Cancelled"]
							: kind.value === "Delivery"
								? ["Pending", "Dispatched", "Delivered", "Cancelled"]
								: kind.value === "DigitalInvoices"
									? ["Pending", "Submitted", "Failed"]
									: kind.value === "Employees"
										? ["Active", "Inactive"]
										: kind.value === "Assets"
											? ["Active", "Disposed"]
											: kind.value === "Attendance"
												? ["Present", "Absent", "Leave", "Half"]
												: kind.value === "Payroll"
													? ["Paid", "Payable"]
													: ["Pending", "Deposited", "Cleared", "Bounced"],
	frequency: ["Monthly", "Weekly"],
	resolution: ["", "Refund", "Credit"],
	mode: ["FBR", "PRA"],
	active: ["Yes", "No"],
	serialTracked: ["", "Yes", "No"],
	warehouse: warehouseCodes(entries.value),
	fromWarehouse: warehouseCodes(entries.value),
	toWarehouse: warehouseCodes(entries.value),
	branch: branchCodes(entries.value),
	bom: entries.value.filter((r) => r.kind === "BOMs").map((r) => r.code!),
	customer: entries.value.filter((r) => r.kind === "Customers").map((r) => r.code!),
	employee: entries.value.filter((r) => r.kind === "Employees").map((r) => r.code!),
	asset: entries.value.filter((r) => r.kind === "Assets").map((r) => r.code!),
	party: entries.value
		.filter((r) => r.kind === (form.value.partyType === "Supplier" ? "Suppliers" : "Customers"))
		.map((r) => r.code!),
	account: [
		...new Set([
			...entries.value.filter((r) => r.kind === "Expenses").map((r) => r.account!),
			...chartOfAccounts(entries.value)
				.filter((a: any) => a.type === "Expense")
				.map((a: any) => a.name),
		]),
	],
	type:
		kind.value === "Promotions"
			? ["percent", "amount"]
			: ["Asset", "Liability", "Equity", "Income", "Expense"],
	debitAccount: chartOfAccounts(entries.value).map((a: any) => a.name),
	creditAccount: chartOfAccounts(entries.value).map((a: any) => a.name),
	brand: [...new Set(entries.value.filter((r) => r.brand).map((r) => r.brand!))],
	method: [props.settings.cash, props.settings.bank].filter(Boolean),
	supplier: entries.value.filter((r) => r.kind === "Suppliers").map((r) => r.code!),
	item: entries.value.filter((r) => r.kind === "Items").map((r) => r.code!),
	unit: entries.value
		.filter(
			(r) =>
				["Items", "Units"].includes(r.kind!) &&
				(r.code || r.item)!.toLowerCase() === form.value.item?.toLowerCase(),
		)
		.map((r) => r.unit!),
	list: [...new Set([props.settings.priceList, ...entries.value.filter((r) => r.list).map((r) => r.list)])],
}));
function clear() {
	const date = new Intl.DateTimeFormat("sv-SE", { timeZone: props.settings.timezone }).format(new Date());
	form.value = {
		method: props.settings.cash,
		date,
		list: props.settings.priceList,
		paid: "0",
		partyType: "Customer",
		status:
			kind.value === "Cheques" || kind.value === "Delivery"
				? "Pending"
				: kind.value === "DigitalInvoices"
					? "Pending"
					: ["GiftCards", "Installments", "Layaway", "Employees", "Assets"].includes(kind.value)
						? "Active"
						: "Open",
		frequency: "Monthly",
		month: date.slice(0, 7),
		joinDate: date,
		purchaseDate: date,
		salvage: "0",
		lifeMonths: "60",
		account: kind.value === "Assets" ? "Fixed Assets" : "",
		charges: "0",
		attempts: "0",
		mode: props.settings.digitalMode === "PRA" ? "PRA" : "FBR",
		active: "Yes",
		warehouse: props.settings.defaultWarehouse || "Main",
		fromWarehouse: props.settings.defaultWarehouse || "Main",
		toWarehouse: "",
		branch: props.settings.defaultBranch || "",
	};
	lines.value = [];
	limit.value = 100;
	pending.value = [];
	editing.value = false;
	message.value = "";
	query.value = "";
}
async function request(rows?: Row[], preview = false) {
	const result = await props.host.standalone!({
		op: "records",
		kind: kind.value,
		revision: revision.value,
		rows: rows && JSON.parse(JSON.stringify(rows)),
		preview,
		update: editing.value,
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to open this module");
	if (preview) {
		pending.value = rows!;
		return;
	}
	const book = result.value as { entries: Row[]; revision: number };
	entries.value = book.entries;
	revision.value = book.revision;
	clear();
	if (rows) message.value = rows.length + " saved locally.";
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
// Receive a purchase order: create the Purchases invoice (unpaid, edit
// paid later via Payments) and mark every order line Received.
async function receiveOrder(reference: string, supplier: string) {
	const orderLines = entries.value.filter(
		(r) => r.kind === "Orders" && r.reference === reference && r.supplier === supplier,
	);
	if (!orderLines.length) return;
	const date = new Intl.DateTimeFormat("sv-SE", { timeZone: props.settings.timezone }).format(new Date());
	kind.value = "Purchases";
	editing.value = false;
	await request(
		orderLines.map((r) => ({
			reference,
			date,
			supplier,
			item: r.item!,
			unit: r.unit!,
			quantity: r.quantity!,
			rate: r.rate!,
			paid: "0",
			method: props.settings.cash,
			tax: "",
			batch: "",
			expiry: "",
			serials: "",
			warehouse: props.settings.defaultWarehouse || "Main",
			branch: props.settings.defaultBranch || "",
		})),
	);
	kind.value = "Orders";
	editing.value = true;
	await request(orderLines.map((r) => ({ ...r, status: "Received" })));
	editing.value = false;
	message.value = "Order " + reference + " received into stock.";
}
async function upload(event: Event) {
	const input = event.target as HTMLInputElement,
		file = input.files?.[0];
	input.value = "";
	if (!file) return;
	await act(async () => {
		clear();
		if (file.size > 2000000) throw Error("Maximum file size is 2 MB.");
		const table: unknown[][] = /\.xlsx$/i.test(file.name)
			? await (await import("read-excel-file")).default(file)
			: (await import("csv-parse/browser/esm/sync")).parse(await file.text(), {
					bom: true,
					skip_empty_lines: true,
				});
		const head = table.shift()?.map((x) => String(x).trim().toLowerCase()) || [];
		const required = fields.value.filter((f) => !optionalFields.includes(f));
		if (!head.every((h) => fields.value.includes(h)) || !required.every((f) => head.includes(f)))
			throw Error("Use the column headings shown below.");
		await request(
			table.map((row) =>
				Object.fromEntries(
					head.map((h, i) => [
						h,
						row[i] instanceof Date ? row[i].toISOString().slice(0, 10) : String(row[i] ?? ""),
					]),
				),
			),
			true,
		);
	});
}
// Party statement (portal substitute): derived on-device, shared
// by print/PDF, WhatsApp text or a standalone HTML file.
const statementCode = ref("");
const statement = computed(() =>
	statementCode.value && ["Customers", "Suppliers"].includes(kind.value)
		? partyStatement(
				entries.value as any[],
				props.settings.precision,
				kind.value === "Suppliers" ? "Supplier" : "Customer",
				statementCode.value,
				today(),
			)
		: null,
);
const statementMoney = (n: number) => Number(n || 0).toFixed(props.settings.precision);
const statementWa = computed(() =>
	statement.value ? waLink(statement.value.phone, statementText(statement.value, props.settings)) : "",
);
function printStatement() {
	setTimeout(() => window.print(), 50);
}
function downloadStatement() {
	if (!statement.value) return;
	const blob = new Blob([statementHtml(statement.value, props.settings)], {
		type: "text/html;charset=utf-8",
	});
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = "statement-" + statement.value.code + ".html";
	link.click();
	URL.revokeObjectURL(url);
}
onMounted(() => act(() => request()));
</script>
<template>
	<section class="sa-form">
		<fieldset :disabled="busy" class="sa-form">
			<div class="sa-card">
				<div class="sa-card-head">
					<div>
						<h2 class="sa-section-title">
							<v-icon :icon="icon || 'mdi-clipboard-list-outline'" />{{ title || "Inventory" }}
						</h2>
						<p class="sa-help" style="margin-top: 6px">
							{{ settings.warehouse }} · {{ settings.currency }} · Local only
						</p>
					</div>
					<div class="sa-toolbar">
						<label class="sa-field" style="min-width: 190px"
							>Record type<select aria-label="Record type" v-model="kind" @change="clear">
								<option v-for="(_, k) in views" :key="k">{{ k }}</option>
							</select></label
						>
						<button class="sa-btn sa-btn--ghost" @click="act(() => request())">
							<v-icon icon="mdi-refresh" />Refresh
						</button>
					</div>
				</div>
				<p v-if="kind === 'Purchases'" class="sa-help">
					Enter payment once for the entire invoice. Total is per line. Received is in base units.
					For imports repeat the same payment, supplier, reference and date on each line.
				</p>
				<p v-if="kind === 'Payments'" class="sa-help">
					Khata payments: money received from a customer or paid to a supplier. Party is the
					customer/supplier code. Payments cannot be edited; record a correcting payment instead.
				</p>
				<p v-if="kind === 'Customers'" class="sa-help">
					Optional: address, creditLimit (blank = unlimited, 0 = no credit) and openingBalance
					(udhaar already owed when you start).
				</p>
				<p v-if="kind === 'Purchases'" class="sa-help">
					Optional tax is the input tax included in the line total; it is claimed in the tax report
					and excluded from stock cost. Leave blank if the supplier charged no tax.
				</p>
				<p v-if="kind === 'Accounts'" class="sa-help">
					Custom chart-of-accounts entries for the Accounting page. Seeded accounts (Cash in Hand,
					Bank, Sales, …) already exist; opening balance posts against Opening Balance Equity.
				</p>
				<p v-if="kind === 'Journals'" class="sa-help">
					Manual journal vouchers for drawings, capital, loans and corrections. Accounts must exist
					in the chart; vouchers cannot be edited.
				</p>
				<p v-if="kind === 'Items'" class="sa-help">
					Optional: reorderLevel for low-stock alerts, brand, serialTracked (Yes = every unit needs
					a serial number on purchase and sale), warrantyMonths (warranty shown in Serials) and
					hsCode (FBR/PRA digital invoicing HS/PCT code).
				</p>
				<p v-if="kind === 'Batches'" class="sa-help">
					Batch stock by expiry, soonest first. Sales spend the earliest-expiry batch first (FEFO);
					expired and expiring-within-30-days lots are flagged here and on the dashboard.
				</p>
				<p v-if="kind === 'Serials'" class="sa-help">
					Serial register: search a serial number to see its item, status (In stock / Sold),
					warehouse, customer and warranty date.
				</p>
				<p v-if="kind === 'Warehouses'" class="sa-help">
					Extra stock locations (godown, back store…). The Main warehouse always exists; add rows
					here for more, then pick them on purchases, transfers and in Billing.
				</p>
				<p v-if="kind === 'WarehouseStock'" class="sa-help">
					Stock by warehouse. Rows for an item always add up to its total in Inventory.
				</p>
				<p v-if="kind === 'Transfers'" class="sa-help">
					Move stock between warehouses. Total stock does not change; batches and serials travel
					with the goods. Append-only — correct with a reverse transfer.
				</p>
				<p v-if="kind === 'Branches'" class="sa-help">
					Branch codes for branch-wise reporting. Set the default branch in Settings; sales and
					purchases are tagged with it and Reports → Branches splits them. One device keeps one book
					— branches here are reporting tags, not separate branch books.
				</p>
				<p v-if="kind === 'BOMs'" class="sa-help">
					Recipe for a finished item: quantity produced, and data as JSON components, e.g.
					[{"item":"FLOUR","unit":"Kg","quantity":"5"}]. Production runs consume the components.
				</p>
				<p v-if="kind === 'Production'" class="sa-help">
					Production run: pick a BOM and quantity; components are consumed (FEFO) and finished stock
					is created at rolled-up component cost. Append-only.
				</p>
				<p v-if="kind === 'Units'" class="sa-help">
					Factor is the number of base units in one alternate unit.
				</p>
				<p v-if="kind === 'Opening'" class="sa-help">
					One opening per item. Use a date before or on its first receipt.
				</p>
				<p v-if="kind === 'Adjustments'" class="sa-help">
					Choose In to increase or Out to decrease stock. Enter a positive quantity and a reason.
				</p>
				<p v-if="kind === 'Quotes'" class="sa-help">
					Estimates saved from Billing. Quotes do not move stock or money until converted to a sale.
					Only the status can change here.
				</p>
				<p v-if="kind === 'Orders'" class="sa-help">
					Purchase orders do not move stock. Use Receive order when goods arrive to create the
					purchase and add stock. Only the status can change after saving.
				</p>
				<p v-if="kind === 'PurchaseReturns'" class="sa-help">
					Goods sent back to a supplier: stock and the amount you owe both reduce. Append-only, like
					purchases.
				</p>
				<p v-if="kind === 'Cheques'" class="sa-help">
					Cheque register with due dates. Amount and party lock after saving; update status (Pending
					→ Deposited → Cleared/Bounced) as the cheque moves.
				</p>
				<p v-if="kind === 'Installments'" class="sa-help">
					Qist plans over a credit sale: leave data blank and the schedule is generated from total,
					count, frequency and firstDue. Record payments in Operations → Installments (or Payments
					with the plan reference); overdue plans alert on the dashboard. Only the status can change
					after saving.
				</p>
				<p v-if="kind === 'GiftCards'" class="sa-help">
					Stored-value cards: balance is derived from redemptions in Billing. Only the status
					(Active/Blocked) can change after issuing. Manage cards in Operations → Gift Cards.
				</p>
				<p v-if="kind === 'Customers'" class="sa-help">
					Optional taxId is the buyer NTN/CNIC used on FBR/PRA digital invoices. Optional
					birthday/anniversary (YYYY-MM-DD) drive CRM occasion reminders in Operations → CRM. Use
					Statement on any customer/supplier row for a shareable account statement.
				</p>
				<p v-if="kind === 'Budgets'" class="sa-help">
					Monthly expense budget per account (month as YYYY-MM). Reports → Budget vs Actual compares
					it with journal actuals; set the monthly sales target in Settings → Billing rules. One
					budget per month + account; saving again updates it.
				</p>
				<p v-if="kind === 'Promotions'" class="sa-help">
					Offers applied from Billing. A promotion replaces the manual discount; minSubtotal is
					optional. Set active to No to switch an offer off.
				</p>
				<p v-if="report" class="sa-help">
					Base units · all posted dates ·
					{{ kind === "Ledger" ? "Running balance per item, newest first" : "Current quantities" }}
				</p>
				<p
					v-if="busy || message"
					role="status"
					:class="message.includes('saved') ? 'sa-notice' : 'sa-help'"
				>
					{{ busy ? "Working…" : message }}
				</p>
			</div>

			<LocalLabels v-if="revision >= 0 && kind === 'Labels'" :entries="entries" :settings="settings" />
			<LocalReports
				v-else-if="revision >= 0 && kind === 'Reports'"
				:entries="entries"
				:precision="settings.precision"
				:settings="settings"
			/>

			<template v-else-if="revision >= 0">
				<section v-if="pending.length" class="sa-card">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-file-import-outline" />{{ pending.length }} validated · first five
						rows
					</h3>
					<div class="sa-rows">
						<p class="sa-row-item" v-for="(row, i) in pending.slice(0, 5)" :key="i">
							{{ fields.map((f) => row[f]).join(" · ") }}
						</p>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn" @click="act(() => request(pending))">
							<v-icon icon="mdi-check" />Confirm import
						</button>
						<button class="sa-btn sa-btn--ghost" @click="clear">Cancel</button>
					</div>
				</section>

				<template v-else-if="!report">
					<form
						class="sa-card sa-form"
						@submit.prevent="act(() => request(multiLine ? purchaseRows : [form]))"
					>
						<h3 class="sa-section-title">
							<v-icon :icon="editing ? 'mdi-pencil-outline' : 'mdi-plus-circle-outline'" />{{
								editing ? "Edit " + kind : "New " + kind
							}}
						</h3>
						<div class="sa-grid">
							<label class="sa-field" v-for="field in mainFields" :key="field"
								>{{ field }}
								<select
									v-if="
										[
											'method',
											'direction',
											'partyType',
											'type',
											'status',
											'active',
											'serialTracked',
											'frequency',
											'resolution',
											'mode',
										].includes(field)
									"
									v-model="form[field]"
								>
									<option v-for="m in choices[field]" :key="m">{{ m }}</option>
								</select>
								<template v-else
									><input
										v-model="form[field]"
										:type="
											[
												'date',
												'dueDate',
												'expiry',
												'firstDue',
												'resolutionDate',
												'statusDate',
												'joinDate',
												'purchaseDate',
											].includes(field)
												? 'date'
												: field === 'month'
													? 'month'
													: 'text'
										"
										:list="'choices-' + field"
										:disabled="
											editing &&
											['code', 'item', 'unit', 'list'].includes(field) &&
											!(field === 'list' && kind === 'Customers')
										" />
									<datalist :id="'choices-' + field">
										<option v-for="x in choices[field]" :key="x" :value="x" /></datalist
								></template>
							</label>
						</div>
						<details v-if="extraFields.length" class="sa-details">
							<summary>
								<v-icon icon="mdi-package-variant-outline" />Batch, serial, warehouse
								(optional)
							</summary>
							<div class="sa-details-body sa-grid">
								<label class="sa-field" v-for="field in extraFields" :key="field"
									>{{ field }}
									<input
										v-model="form[field]"
										:type="field === 'expiry' ? 'date' : 'text'"
										:list="'choices-' + field"
										:placeholder="
											field === 'serials'
												? 'Comma-separated, one per unit'
												: field === 'warehouse'
													? 'Main'
													: ''
										"
									/>
									<datalist :id="'choices-' + field">
										<option v-for="x in choices[field]" :key="x" :value="x" />
									</datalist>
								</label>
							</div>
						</details>
						<template v-if="multiLine">
							<div v-for="(line, i) in lines" :key="i" class="extra">
								<strong>Line {{ i + 2 }}</strong>
								<label class="sa-field" v-for="f in lineFields" :key="f"
									>{{ f }}
									<input
										v-model="line[f]"
										:list="f === 'item' ? 'choices-item' : undefined"
										required
								/></label>
								<details v-if="lineExtraFields.length" class="sa-details">
									<summary>Batch, serial, warehouse (optional)</summary>
									<div class="sa-details-body sa-grid">
										<label class="sa-field" v-for="f in lineExtraFields" :key="f"
											>{{ f }}
											<input
												v-model="line[f]"
												:type="f === 'expiry' ? 'date' : 'text'"
												:list="'choices-' + f"
												:placeholder="f === 'serials' ? 'Comma-separated' : ''"
											/>
										</label>
									</div>
								</details>
								<button
									type="button"
									class="sa-btn sa-btn--danger sa-btn--sm"
									@click="lines.splice(i, 1)"
								>
									Remove line
								</button>
							</div>
							<div>
								<button
									type="button"
									class="sa-btn sa-btn--soft"
									@click="
										lines.push({
											item: '',
											unit: '',
											quantity: '',
											rate: '',
											tax: '',
											batch: '',
											expiry: '',
											serials: '',
											warehouse: '',
										})
									"
								>
									<v-icon icon="mdi-plus" />{{
										kind === "Purchases"
											? "Add purchase line"
											: kind === "Transfers"
												? "Add transfer line"
												: "Add line"
									}}
								</button>
							</div>
						</template>
						<div class="sa-btn-row">
							<button class="sa-btn">
								<v-icon icon="mdi-content-save-outline" />{{
									editing ? "Update record" : "Save record"
								}}
							</button>
							<button type="button" class="sa-btn sa-btn--ghost" @click="clear">Clear</button>
						</div>
					</form>

					<details class="sa-details">
						<summary><v-icon icon="mdi-file-import-outline" />Import Excel or CSV</summary>
						<div class="sa-details-body">
							<p class="sa-help">First sheet · exact headers · text codes · YYYY-MM-DD dates</p>
							<code class="sa-code">{{ fields.join(",") }}</code>
							<label class="sa-field"
								>Import file<input
									aria-label="Import file"
									type="file"
									accept=".xlsx,.csv"
									@change="upload"
							/></label>
						</div>
					</details>
				</template>

				<section class="sa-card">
					<div class="sa-toolbar">
						<div class="sa-search-inline">
							<v-icon icon="mdi-magnify" />
							<input v-model="query" placeholder="Search list" type="search" />
						</div>
						<span class="sa-chip"
							>{{ history.length }} matches · {{ Math.min(history.length, limit) }} shown</span
						>
						<button
							v-if="history.length > limit"
							class="sa-btn sa-btn--ghost"
							@click="limit += 100"
						>
							Show more
						</button>
					</div>
					<div v-if="history.length" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th v-if="!transaction || kind === 'Orders'">Action</th>
									<th v-for="h in headers" :key="h">{{ h }}</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="(r, i) in history.slice(0, limit)" :key="i">
									<td v-if="!transaction || kind === 'Orders'">
										<span class="sa-btn-row">
											<button
												v-if="!transaction"
												class="sa-btn sa-btn--soft"
												:disabled="!!pending.length"
												@click="
													form = { ...r };
													editing = true;
													message = '';
												"
											>
												Edit
											</button>
											<button
												v-if="kind === 'Orders' && r.status === 'Open'"
												class="sa-btn sa-btn--soft"
												@click="act(() => receiveOrder(r.reference!, r.supplier!))"
											>
												Receive order
											</button>
											<button
												v-if="['Customers', 'Suppliers'].includes(kind)"
												class="sa-btn sa-btn--soft"
												@click="statementCode = r.code!"
											>
												Statement
											</button>
										</span>
									</td>
									<td v-for="h in headers" :key="h">{{ r[h] }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<div v-else class="sa-empty">
						<v-icon icon="mdi-clipboard-list-outline" />
						<p style="margin: 0">Nothing here yet. Add an entry above or import a file.</p>
					</div>
				</section>

				<section v-if="statement" class="sa-card sa-statement">
					<div class="sa-card-head">
						<div>
							<h3 class="sa-section-title">
								<v-icon icon="mdi-file-document-outline" />Statement —
								{{ statement.name }} ({{ statement.code }})
							</h3>
							<p class="sa-help" style="margin-top: 6px">
								{{ settings.company }} · {{ statement.partyType }} account · opening
								{{ statementMoney(statement.opening) }} · balance due
								<strong>{{ statementMoney(statement.balance) }}</strong>
								{{ settings.currency }} · ageing 0–30
								{{ statementMoney(statement.ageing.current) }}, 31–60
								{{ statementMoney(statement.ageing.d31_60) }}, 61–90
								{{ statementMoney(statement.ageing.d61_90) }}, 90+
								{{ statementMoney(statement.ageing.over90) }}
							</p>
							<p class="sa-help">
								There is no hosted customer portal — share this statement by print/PDF,
								WhatsApp or as an HTML file.
							</p>
						</div>
						<span class="sa-btn-row">
							<button class="sa-btn sa-btn--soft sa-btn--sm" @click="printStatement">
								Print / PDF
							</button>
							<a
								v-if="statementWa"
								class="sa-btn sa-btn--soft sa-btn--sm"
								target="_blank"
								rel="noopener"
								:href="statementWa"
							>
								<v-icon icon="mdi-whatsapp" />WhatsApp
							</a>
							<button class="sa-btn sa-btn--soft sa-btn--sm" @click="downloadStatement">
								HTML file
							</button>
							<button class="sa-btn sa-btn--ghost sa-btn--sm" @click="statementCode = ''">
								Close
							</button>
						</span>
					</div>
					<div v-if="statement.lines.length" class="sa-table-wrap" style="margin-top: 10px">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Date</th>
									<th>Reference</th>
									<th>Description</th>
									<th>Debit</th>
									<th>Credit</th>
									<th>Balance</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="(row, i) in statement.lines" :key="i">
									<td>{{ row.date || "—" }}</td>
									<td>{{ row.reference }}</td>
									<td>{{ row.description }}</td>
									<td>{{ row.debit ? statementMoney(row.debit) : "" }}</td>
									<td>{{ row.credit ? statementMoney(row.credit) : "" }}</td>
									<td>
										<strong>{{ statementMoney(row.balance) }}</strong>
									</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p v-else class="sa-help">No transactions yet for this party.</p>
				</section>
			</template>

			<div v-else class="sa-card">
				<p class="sa-loading" role="status"><span class="sa-spinner" />Opening…</p>
			</div>
		</fieldset>
	</section>
</template>
<style scoped>
.extra {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(140px, 100%), 1fr));
	gap: 12px;
	align-items: end;
	border-top: 1px dashed var(--sa-border);
	padding-top: 16px;
}
.extra > strong {
	align-self: center;
}
section,
fieldset {
	min-width: 0;
}
@media print {
	.sa-card:not(.sa-statement) {
		display: none;
	}
}
</style>
