<script setup lang="ts">
import { round } from "../lib/pricingEngine";
import SyncStatus from "./SyncStatus.vue";
import VueDatePicker from "@vuepic/vue-datepicker";
import "@vuepic/vue-datepicker/dist/main.css";
import { computed, nextTick, ref, onMounted, onUnmounted } from "vue";
import {
	cashSettlement,
	fillRemainder,
	paymentBalance,
	type Tender,
} from "../offline/terminal/settlement";
import { getSmartTenderSuggestions } from "../utils/smartTender";
import { resolveCounterGridPaymentShortcut } from "../posapp/utils/counterGridPaymentShortcuts";
import CustomerDesk from "./CustomerDesk.vue";
import CustomerSearch from "./CustomerSearch.vue";
import PosCatalog from "./PosCatalog.vue";
import CartItemRow from "../posapp/components/pos/invoice/CartItemRow.vue";
import RegisterClosing from "./RegisterClosing.vue";
import RegisterDashboard from "./RegisterDashboard.vue";
import type { TerminalHost, Prepared } from "./terminalHost";
const props = defineProps<{ host: TerminalHost; info?: Prepared; currency?: string }>();
const emit = defineEmits<{ lock: [] }>();
const coupon = ref(""),
	reason = ref(""),
	returnCredit = ref(false),
	canCredit = ref(false);
function changeDate(value: unknown) {
	void send({ op: "date", date: value || "" });
}
function fill(index: number) {
	if (index < 0 || tenders.value[index]?.locked) return;
	fillRemainder(payable.value, tenders.value, index, state.value.precision);
}
function quickTender(mode: string) {
	const index = tenders.value.findIndex((t) => t.mode === mode);
	if (index >= 0) fill(index);
	else if (balance.value.due > 0) {
		const due = balance.value.due;
		tenders.value = tenders.value.filter((t) => t.amount > 0);
		tenders.value.push({ mode, amount: due });
	} else if (tenders.value.length === 1) tenders.value = [{ mode, amount: payable.value }];
}
function editTender(index: number, value: string) {
	const rows = tenders.value;
	rows[index]!.amount = Number(value);
	if (credit.value || rows.length < 2 || !value || Number(value) < 0) return;
	for (let i = rows.length - 1; i >= 0; i--) {
		if (i !== index && !rows[i]?.locked) {
			fill(i);
			break;
		}
	}
}
function removeTender(index: number) {
	tenders.value.splice(index, 1);
	if (!credit.value) fill(tenders.value.length - 1);
}
function suggestions(index: number) {
	const s = state.value,
		row = tenders.value[index];
	if (!row || credit.value || !s.cashModes.includes(row.mode)) return [];
	const remaining = paymentBalance(
		payable.value,
		tenders.value.filter((_, i) => i !== index),
		s.precision,
	).due;
	return getSmartTenderSuggestions(remaining, props.info?.currency).filter(
		(amount) => amount > remaining,
	);
}
function paymentKey(event: KeyboardEvent) {
	if (funding.value || cashConfig.value || (event.target as HTMLElement)?.closest?.(".reward-fields"))
		return;
	if (
		closingDevice.value ||
		dashboard.value ||
		busy.value ||
		receipt.value ||
		event.isComposing ||
		shiftPanel.value
	)
		return;
	if (event.key === "Escape" && payment.value) {
		editCart();
		return;
	}
	if (!ready.value) return;
	const shortcut = resolveCounterGridPaymentShortcut(event, state.value.modes.length);
	if (!shortcut) return;
	event.preventDefault();
	if (shortcut.type === "submit") {
		if (payment.value) pay(shortcut.print);
		else void reviewPayment();
	} else if (!credit.value) {
		payment.value = true;
		quickTender(state.value.modes[shortcut.index]);
	}
}
const exchangeMode = ref(""),
	exchangeId = ref("");
const orderNumber = ref(""),
	returnId = ref(""),
	historySearch = ref("");
const orderVisible = ref(false);
const shiftPanel = ref(false),
	counts = ref<number[]>([]);
function scanInvoice(event: KeyboardEvent) {
	const input = event.target as HTMLInputElement;
	catalog.value?.invoiceSearch(input.value, true);
	input.select();
}
function clearInvoiceSearch(event: KeyboardEvent) {
	(event.target as HTMLInputElement).value = "";
	catalog.value?.invoiceSearch("");
}
function toggleShift() {
	shiftPanel.value = !shiftPanel.value;
	counts.value = state.value.shift.balances.map(() => 0);
}
function historyPanel(submitted = false) {
	const details = document.querySelector<HTMLDetailsElement>(
		submitted ? ".history .submitted" : ".history .pending",
	);
	if (details) {
		details.open = true;
		details.scrollIntoView({ block: "nearest" });
	}
}
const catalog = ref<InstanceType<typeof PosCatalog>>();
const list = ref(props.info?.priceList ?? ""),
	customerName = ref(""),
	payment = ref(false),
	showDrafts = ref(false),
	clearRequested = ref(false);
const columns = [{ key: "item_name", title: "Name" }];
const format = (v: number) => String(v);
const money = (v: number) =>
	Number(v).toLocaleString("en-US", {
		minimumFractionDigits: state.value?.precision ?? 2,
		maximumFractionDigits: state.value?.precision ?? 2,
	});
const dashboard = ref(false);
const railWide = ref(false);
const activePanel = ref("items");
const paymentPane = ref<HTMLElement>();
const ready = computed(
	() =>
		!!state.value?.enabled &&
		!!state.value?.items?.length &&
		!state.value.exchange &&
		!state.value.shift?.closed &&
		!dirty() &&
		!busy.value &&
		!clearRequested.value,
);
const destinations = [
	["items", "Billing", "mdi-point-of-sale"],
	["customers", "Customers", "mdi-account-multiple-outline"],
	["stock", "Stock", "mdi-package-variant-closed"],
	["prices", "Prices", "mdi-tag-outline"],
] as const;
function navigate(target: "items" | "customers" | "stock" | "prices") {
	dashboard.value = false;
	activePanel.value = target;
	catalog.value?.show(target);
}
async function reviewPayment() {
	if (!ready.value) return;
	payment.value = true;
	await nextTick();
	const input = paymentPane.value?.querySelector<HTMLInputElement>(".tender input");
	input?.focus();
	input?.select();
	if (window.innerWidth <= 800) paymentPane.value?.scrollIntoView({ block: "start" });
}
function editCart() {
	payment.value = false;
	credit.value = false;
	resetPayments();
	reason.value = "";
}

const online = ref(navigator.onLine);
function network() {
	online.value = navigator.onLine;
	if (online.value) nextRefresh = 0;
}
let closed = false;
// The terminal permits a single foreground request. Drop queued work on lock.
let tail = Promise.resolve();
const host: TerminalHost = {
	onProgress: (fn) => props.host.onProgress(fn),
	request(action, data) {
		if (action === "lookup") return props.host.request(action, data);
		const result = tail.then(() => {
			if (closed) throw Error("Terminal locked.");
			return props.host.request(action, data);
		});
		tail = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	},
};
function pricing(priceList: string, customer: string) {
	list.value = priceList;
	customerName.value = customer;
}
const state = ref<any>(),
	busy = ref(false),
	message = ref(""),
	tenders = ref<(Tender & { locked?: boolean })[]>([]),
	credit = ref(false),
	confirm = ref("");
const cartScroll = ref<HTMLElement>();
// Keep source indexes for edits, stock, totals and receipt order.
const visibleLines = computed(() =>
	(state.value?.lines || []).map((line: any, i: number) => ({ line, i })).reverse(),
);
const refreshed = ref<Prepared>();
const info = computed(() => refreshed.value || props.info);
const fetching = ref(false),
	catalogStatus = ref("");
let nextRefresh = Date.now() + 600000;
let stopCatalogEvents: (() => void) | undefined;
let catalogDirty = false;
function invalidateCatalog() {
	if (closed) return;
	catalogDirty = true;
	nextRefresh = 0;
	if (!fetching.value && !busy.value && !sending.value) resume();
}
async function refreshCatalog(force = false) {
	if (
		!connected.value ||
		!online.value ||
		closed ||
		busy.value ||
		sending.value ||
		fetching.value ||
		!state.value?.enabled
	)
		return;
	if (!force && Date.now() < nextRefresh) return;
	if (
		closingDevice.value ||
		payment.value ||
		returnId.value ||
		exchangeId.value ||
		state.value.lines.length ||
		state.value.drafts?.length ||
		state.value.pending.length ||
		shiftPanel.value
	) {
		if (force) catalogStatus.value = "Finish sales and sync before refreshing.";
		return;
	}
	catalogDirty = false;
	fetching.value = true;
	catalogStatus.value = "Updating catalog…";
	nextRefresh = Date.now() + 60000;
	try {
		const result = await props.host.request("refresh");
		if (closed) return;
		if (result.error) throw Error(result.error);
		const snapshot = result.value as {
			state: string;
			info?: Prepared;
			downloaded?: number;
			incremental?: boolean;
		};
		if (snapshot?.state === "updated" && snapshot.info) {
			refreshed.value = snapshot.info;
			nextRefresh = Date.now() + 600000;
			catalogStatus.value =
				snapshot.downloaded === undefined
					? "Catalog updated"
					: (snapshot.incremental ? "Changes synced · " : "Catalog updated · ") +
						snapshot.downloaded +
						" rows downloaded";
			if (!busy.value && !state.value.lines.length && !payment.value) await send({ op: "read" });
		} else {
			catalogStatus.value = "Catalog refresh deferred";
			nextRefresh = 0;
		}
	} catch (error) {
		const text = String(error);
		if (text.includes("ERPNext closed this shift")) showClosedShift();
		else if (/ownership changed|Terminal locked|Authorization changed/.test(text)) emit("lock");
		else if (
			/Access denied|Invalid ERPNext session|Profile,|opening changed|Open a POS/.test(text)
		) {
			connected.value = false;
			syncText.value = "";
			catalogStatus.value = "Check your session and prepare again.";
		} else catalogStatus.value = "Using saved catalog · retry scheduled";
	} finally {
		fetching.value = false;
		if (catalogDirty && !closed) {
			nextRefresh = 0;
			void refreshCatalog();
		}
	}
}
const connected = ref(!!props.info?.connected),
	sending = ref(false),
	syncText = ref(""),
	receipt = ref<any>();
let timer: ReturnType<typeof setInterval>;
const restoring = ref(false);
let retrySession = true;
function showClosedShift() {
	connected.value = false;
	retrySession = false;
	syncText.value = "ERPNext closed this shift.";
	if (state.value) {
		state.value.enabled = false;
		state.value.serverClosed = true;
	}
	payment.value = false;
}
async function restoreSession() {
	if (
		!online.value ||
		closed ||
		busy.value ||
		connected.value ||
		restoring.value ||
		!retrySession ||
		(!state.value?.enabled && !state.value?.queuedShifts)
	)
		return;
	restoring.value = true;
	try {
		const result = await props.host.request("resumeSession");
		if (closed) return;
		if (result.error) throw Error(result.error);
		connected.value = !!(result.value as { connected?: boolean })?.connected;
		retrySession = false;
		if (connected.value) {
			nextRefresh = 0;
			syncText.value = "Automatic sync enabled";
			await sync(true);
		}
	} catch (error) {
		if (String(error).includes("ERPNext closed this shift")) return showClosedShift();
		if (/Terminal locked|retired/.test(String(error))) emit("lock");
		retrySession = /unreachable|HTTP 5|connection|Another terminal/.test(String(error));
		syncText.value = retrySession ? "Using SQLite · reconnecting" : "Sign in to resume sync.";
	} finally {
		restoring.value = false;
	}
}
const funding = ref(false),
	fundOperation = ref("Issue"),
	fundCode = ref(""),
	fundExpiry = ref(""),
	fundAmount = ref(0),
	fundError = ref(""),
	fundResult = ref<any>();
function openFunding() {
	fundOperation.value = "Issue";
	fundCode.value = fundExpiry.value = fundError.value = "";
	fundAmount.value = 0;
	fundResult.value = undefined;
	funding.value = true;
}
async function saveFunding() {
	if (busy.value || fundResult.value) return;
	busy.value = true;
	fundError.value = "";
	try {
		const response = await host.request("registerCash", {
			operation: fundOperation.value,
			code: fundCode.value,
			amount: fundAmount.value,
			expiry: fundExpiry.value,
		});
		if (response.error || !response.value) {
			fundError.value = response.error || "Check the funding request.";
			return;
		}
		fundResult.value = response.value;
	} catch {
		fundError.value = "Check the last funding entry before retrying.";
	} finally {
		busy.value = false;
		if (!closed) await send({ op: "read" });
		if (fundResult.value) void sync();
	}
}
const cashConfig = ref<any>(),
	cashNotice = ref(""),
	cashKind = ref("Expense"),
	cashAmount = ref(0),
	cashAccount = ref(""),
	cashRemarks = ref("");
async function movement(operation: "options" | "post") {
	if (busy.value) return;
	busy.value = true;
	cashNotice.value = "";
	try {
		const response = await host.request("registerCash", {
			operation,
			offline:
				!online.value ||
				!connected.value ||
				(operation === "post" && !!cashConfig.value?.offline),
			fields: {
				kind: cashKind.value,
				amount: cashAmount.value,
				account: cashAccount.value,
				remarks: cashRemarks.value,
			},
		});
		if (response.error || !response.value) {
			cashConfig.value = undefined;
			cashNotice.value = response.error || "Check cash movement status.";
			return;
		}
		const reply = response.value as any;
		if (reply.resolved) {
			cashConfig.value = undefined;
			cashNotice.value = reply.queued
				? "Saved locally · Cash out " + reply.total + " · Pending ERPNext"
				: reply.name
					? "Submitted " + reply.name + " · Shift cash out " + reply.total
					: "No submitted movement found. Check ERPNext before entering again.";
			cashAmount.value = 0;
			cashRemarks.value = "";
		} else {
			cashConfig.value = reply;
			cashAccount.value = reply.accounts?.[0] || "";
			cashKind.value = reply.expense ? "Expense" : "Deposit";
		}
	} catch {
		cashConfig.value = undefined;
		cashNotice.value =
			"Check ERPNext permission, connection and shift. Resolve any pending movement before retrying.";
	} finally {
		busy.value = false;
		if (!closed && !state.value?.lines.length) await send({ op: "read" });
	}
}
const finishing = ref(false);
const closingDevice = ref(false);
const localShift = ref(false);
const reviewShift = ref<{ request: string; opening: string }>();
async function shiftSaved(value: unknown) {
	if (!localShift.value) {
		emit("lock");
		return;
	}
	closingDevice.value = false;
	localShift.value = false;
	refreshed.value = value as Prepared;
	customerName.value = "";
	list.value = refreshed.value.priceList;
	dashboard.value = false;
	await send({ op: "read" });
	retrySession = true;
	resume();
}
async function finishRegister() {
	if (busy.value || !state.value?.register) return;
	busy.value = true;
	try {
		const response = await props.host.request("release", { register: state.value.register });
		if (response.error || !response.value) {
			syncText.value = response.error || "Check register status online.";
			return;
		}
		emit("lock");
	} finally {
		finishing.value = false;
		busy.value = false;
	}
}
async function forgetSession() {
	const response = await props.host.request("forgetSession");
	if (response.error) {
		syncText.value = response.error;
		return;
	}
	emit("lock");
}
async function connect() {
	if (busy.value || closed) return;
	busy.value = true;
	try {
		const result = await host.request("connect");
		if (result.error || !result.value) throw Error(result.error || "Sign in again.");
		connected.value = true;
		syncText.value = "Automatic sync enabled";
	} catch (e) {
		syncText.value = String(e);
	} finally {
		busy.value = false;
	}
	if (connected.value) {
		nextRefresh = 0;
		await sync(true);
	}
}
async function sync(resume = false, id?: string) {
	if (
		!online.value ||
		!connected.value ||
		sending.value ||
		busy.value ||
		closed ||
		closingDevice.value
	)
		return;
	if (
		!resume &&
		!id &&
		!state.value?.queuedShifts &&
		!state.value?.queuedCash &&
		!state.value?.shift?.pending &&
		!state.value?.pending.some((row: any) => row.status !== "review")
	) {
		await refreshCatalog();
		return;
	}
	sending.value = true;
	try {
		const result = await props.host.request("sync", { resume, id });
		if (result.error) throw Error(result.error);
		const status = (result.value as any)?.state;
		if (status === "shiftClosed") return showClosedShift();
		reviewShift.value =
			status === "review" ? (result.value as { request: string; opening: string }) : undefined;
		if (status === "auth") connected.value = false;
		syncText.value =
			status === "shiftReview"
				? "Device shift rejected. Check ERPNext before retrying."
				: status === "review"
					? "Invoice needs review"
					: status === "auth"
						? "Sign in again to resume sync."
						: status === "waiting"
							? "Waiting for ERPNext. Retry is automatic."
							: "Automatic sync enabled";
		if (!busy.value && state.value) {
			const shown = state.value;
			const history = await request({ op: "history" });
			if (state.value === shown) Object.assign(shown, history);
		}
	} catch (e) {
		syncText.value = String(e);
	} finally {
		sending.value = false;
	}
	if (
		!state.value?.queuedCash &&
		!state.value?.queuedShifts &&
		!state.value?.pending.length &&
		!state.value?.shift?.pending
	)
		void refreshCatalog();
}
function resume() {
	if (!connected.value) void restoreSession();
	else void sync(true);
}
const copy = ref<HTMLElement>(),
	printers = ref<string[]>([]),
	printer = ref(""),
	trayStatus = ref(""),
	printing = ref(false);
async function tray(print = false) {
	if (printing.value) return;
	printing.value = true;
	trayStatus.value = "";
	try {
		if (print && copy.value && props.host.printOn) {
			await props.host.printOn(printer.value, copy.value.innerText);
			trayStatus.value = "Sent to QZ Tray";
		} else if (props.host.receiptPrinters) {
			const names = await props.host.receiptPrinters();
			printers.value = names;
			printer.value = names.includes(receipt.value?.printer) ? receipt.value.printer : "";
			if (!names.length) trayStatus.value = "No QZ printers found";
		}
	} catch (e) {
		trayStatus.value = String(e) + " — Check QZ Tray and the print queue before retrying.";
	} finally {
		printing.value = false;
	}
}
const returnLines = ref<
		{ code: string; uom: string; max: number; qty: number; batch?: string; serials?: string }[]
	>([]),
	refund = ref(0);
async function reviewReturn(id: string, quote = false) {
	if (busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		const reply = await request({
			offline: !connected.value || !online.value,
			credit: quote && returnCredit.value,
			op: quote ? "quoteReturn" : "returnOptions",
			id,
			revision: state.value.revision,
			quantities: returnLines.value.map((l) => l.qty),
		});
		if (quote) refund.value = reply.refund;
		else {
			canCredit.value = !!reply.canCredit;
			returnCredit.value = false;
			returnLines.value = reply.lines.map((l: any) => ({ ...l, qty: l.max }));
			refund.value = 0;
			returnId.value = id;
		}
	} catch (e) {
		message.value = String(e);
	} finally {
		busy.value = false;
	}
}
async function printCopy() {
	try {
		if (props.host.printReceipt) await props.host.printReceipt(receipt.value);
		else window.print();
	} catch (e) {
		message.value = String(e);
		receipt.value = null;
	}
}
async function official(id: string) {
	const result = await host.request("official", { id });
	if (result.error) message.value = result.error;
}
async function preview(id: string) {
	try {
		printers.value = [];
		printer.value = "";
		trayStatus.value = "";
		receipt.value = await request({ op: "receipt", id });
	} catch (e) {
		message.value = String(e);
	}
}
async function request(data: any) {
	const result = await host.request("checkout", data);
	if (result.error || !result.value) throw Error(result.error || "Checkout unavailable.");
	return result.value as any;
}
async function send(action: any, printAfterSave = false) {
	if (busy.value || closed) return;
	if (
		state.value?.items &&
		dirty() &&
		action.op !== "read" &&
		state.value.lines.some(
			(line: any, i: number) =>
				changed(line, i) &&
				(line.code !== action.code || !["edit", "remove"].includes(action.op)),
		)
	) {
		message.value = "Apply outstanding line edits before continuing.";
		return;
	}
	busy.value = true;
	message.value = "";
	// An in-flight catalog refresh may finish while the cashier is reviewing
	// a return. A read must not dismiss the review. Checkout revalidates the refund.
	if (action.op !== "read") {
		exchangeId.value = "";
		returnId.value = "";
	}
	confirm.value = "";
	clearRequested.value = false;
	try {
		let savedId = "";
		const hadState = !!state.value;
		const previousOffer = state.value?.offer;
		if (action.op !== "read") {
			const response = await request({ ...action, revision: state.value?.revision });
			if (["openShift", "closeShift"].includes(action.op)) shiftPanel.value = false;
			if (response.backup)
				message.value = "Backup verified · " + response.backup.bytes + " bytes";
			if (response.completed) message.value = "Exchange submitted · " + response.completed;
			else if (response.saved) {
				savedId = response.saved;
				message.value = "Saved locally · " + response.saved;
			}
		}
		payment.value = false;
		reason.value = "";
		coupon.value = "";
		showDrafts.value = false;
		state.value = await request({ op: "read" });
		if (action.op === "add")
			void nextTick(() => {
				if (cartScroll.value) cartScroll.value.scrollTop = 0;
			});
		if (
			previousOffer &&
			!state.value.offer &&
			["edit", "remove", "customer", "date", "add"].includes(action.op)
		)
			message.value = "Sale changed. Reapply your offer or coupon.";
		if (state.value.items)
			state.value.lines.forEach((l: any, i: number) => {
				l.uom = state.value.items[i].uom;
				state.value.items[i].manual = l.discount;
			});
		credit.value = false;
		resetPayments();
		if (
			["finishExchange", "order", "customer", "pay", "park", "resumeDraft", "clearCart"].includes(
				action.op,
			)
		) {
			customerName.value = "";
			list.value = props.info?.priceList ?? "";
			catalog.value?.show("items");
		} else if (action.op === "date" || action.op === "cancel" || (action.op === "read" && hadState))
			void catalog.value?.refresh();
		if (printAfterSave && savedId) {
			await preview(savedId);
			if (receipt.value?.invoice?.posa_client_request_id === savedId) {
				await nextTick();
				await printCopy();
			}
		}
	} catch (e) {
		message.value =
			e instanceof Error ? e.message : "Reload to verify the pending invoice before retrying.";
		if (/expired|locked|access denied|fresh sync|clock/i.test(message.value)) emit("lock");
	} finally {
		busy.value = false;
		if (
			!closed &&
			(catalogDirty || ["pay", "return", "finishExchange", "closeShift"].includes(action.op))
		)
			void sync();
	}
}
const amountMode = ref(false);
const editedIndex = computed(() => (state.value?.items ? state.value.lines.findIndex(changed) : -1));
function editingOther(index: number) {
	return editedIndex.value >= 0 && editedIndex.value !== index;
}
function changed(l: any, i: number) {
	const item = state.value.items[i];
	return (
		l.unitDiscount !== undefined ||
		l.qty !== item.qty ||
		l.uom !== item.uom ||
		l.discount !== item.manual
	);
}
function dirty() {
	return editedIndex.value >= 0;
}
const giftCode = ref(""),
	giftAmount = ref(0);
const redemption = ref<{ code?: string; kind: string; points?: number; amount: number }>();
const pointsInput = ref(0),
	rewardMessage = ref(""),
	checkingReward = ref(false);
const payable = computed(() =>
	round((state.value?.total || 0) - (redemption.value?.amount || 0), state.value?.precision ?? 2),
);
async function verifyReward(kind: string) {
	const s = state.value;
	if (checkingReward.value || busy.value) return;
	checkingReward.value = true;
	rewardMessage.value = "";
	try {
		const { value, error } = await host.request("customerDesk", {
			operation: kind,
			offline: !online.value || !connected.value || !!s.queuedCash || !!s.queuedShifts,
			fields: { customer: s.customer, code: giftCode.value },
		});
		if (state.value !== s || !payment.value || credit.value || closed) return;
		const result = value as any;
		if (error || !result || result.customer !== s.customer) throw Error();
		if (kind === "gift") {
			const amount = giftAmount.value;
			rewardMessage.value = "Gift card balance " + result.currency + " " + result.balance;
			if (
				!(
					amount > 0 &&
					amount <= s.total &&
					amount <= result.balance &&
					amount === round(amount, s.precision)
				)
			)
				return;
			redemption.value = { kind, amount, code: giftCode.value.trim().toUpperCase() };
			giftCode.value = "";
		} else {
			const points = pointsInput.value;
			const amount = round(points * result.factor, s.precision);
			rewardMessage.value = result.points + " points available";
			if (
				!Number.isSafeInteger(points) ||
				points <= 0 ||
				points > result.points ||
				!(amount > 0 && amount <= s.total)
			)
				return;
			redemption.value = { kind, amount, points };
			giftCode.value = "";
		}
		tenders.value = payable.value ? [{ mode: s.modes[0], amount: payable.value }] : [];
	} catch {
		rewardMessage.value =
			"Balance unavailable or reserved on another register. Finish that register online, then refresh.";
	} finally {
		checkingReward.value = false;
	}
}
const balance = computed(() =>
	cashSettlement(
		payable.value,
		tenders.value,
		state.value?.cashModes ?? [],
		state.value?.precision ?? 2,
	),
);
const canPay = computed(() => {
	const s = state.value;
	if (
		!s?.enabled ||
		checkingReward.value ||
		(redemption.value && credit.value) ||
		(s.approvalItems?.length &&
			(!reason.value.trim() || (!s.offlineSupervisor && !connected.value))) ||
		(s.offer && !s.offlineOffers && !connected.value) ||
		!s.items?.length ||
		dirty() ||
		tenders.value.some((r) => !(Number(r.amount) > 0)) ||
		new Set(tenders.value.map((r) => r.mode)).size !== tenders.value.length
	)
		return false;
	return credit.value
		? s.credit && balance.value.due > 0 && (!tenders.value.length || s.partial)
		: balance.value.due === 0 || balance.value.change > 0;
});
function resetPayments() {
	redemption.value = undefined;
	pointsInput.value = 0;
	giftCode.value = "";
	giftAmount.value = 0;
	rewardMessage.value = "";
	tenders.value =
		credit.value || !state.value?.modes?.length
			? []
			: [{ mode: state.value.modes[0], amount: state.value.total }];
}
function split() {
	const mode = state.value.modes.find((m: string) => !tenders.value.some((t) => t.mode === m));
	if (mode) tenders.value.push({ mode, amount: credit.value ? 0 : Math.max(0, balance.value.due) });
}
const submitted = computed(() =>
	state.value?.submitted?.filter((row: any) =>
		[row.erp, row.customer, row.order, row.returnAgainst].some((text) =>
			String(text || "")
				.toLowerCase()
				.includes(historySearch.value.trim().toLowerCase()),
		),
	),
);
function difference(total: number) {
	return paymentBalance(state.value.total, [{ mode: "credit", amount: total }], state.value.precision)
		.due;
}
function pay(print = false) {
	const s = state.value;
	if (!ready.value || !canPay.value || dashboard.value || shiftPanel.value) return;
	void send(
		{
			op: "pay",
			id: s.id,
			date: s.date,
			generation: s.generation,
			total: s.total,
			redemption: redemption.value
				? {
						...redemption.value,
						offline:
							!online.value ||
							!connected.value ||
							!!state.value.queuedCash ||
							!!state.value.queuedShifts,
					}
				: undefined,
			credit: credit.value,
			cashReceived: true,
			reason: reason.value,
			tenders: tenders.value.map(({ mode, amount }) => ({ mode, amount })),
		},
		print,
	);
}
onMounted(() => {
	stopCatalogEvents = props.host.onCatalogChange?.(invalidateCatalog);
	window.addEventListener("keydown", paymentKey);
	window.addEventListener("offline", network);
	window.addEventListener("online", network);
	void send({ op: "read" }).then(() => {
		if (connected.value) {
			syncText.value = "Automatic sync enabled";
			void sync(true);
		} else void restoreSession();
	});
	window.addEventListener("online", resume);
	window.addEventListener("focus", resume);
	timer = setInterval(
		() => (connected.value ? void sync() : void restoreSession()),
		12000 + Math.random() * 3000,
	);
});
onUnmounted(() => {
	closed = true;
	stopCatalogEvents?.();
	window.removeEventListener("keydown", paymentKey);
	window.removeEventListener("offline", network);
	window.removeEventListener("online", network);
	clearInterval(timer);
	window.removeEventListener("online", resume);
	window.removeEventListener("focus", resume);
});
</script>
<template>
	<section class="register" :class="{ wide: railWide, standalone: !info }">
		<nav class="rail" aria-label="Register navigation" v-if="info">
			<button
				class="logo"
				aria-label="Toggle sidebar"
				:aria-expanded="railWide"
				@click="railWide = !railWide"
			>
				<v-icon icon="mdi-storefront-outline" /><b v-if="railWide">POS Awesome</b>
			</button>
			<button
				:aria-pressed="dashboard"
				:disabled="!state || payment || shiftPanel || !!state.exchange"
				@click="dashboard = true"
			>
				<v-icon icon="mdi-view-dashboard-outline" />Dashboard
			</button>
			<button
				v-for="[id, label, icon] in destinations"
				:key="id"
				:aria-pressed="!dashboard && activePanel === id"
				:disabled="payment"
				@click="navigate(id)"
			>
				<v-icon :icon="icon" />{{ label }}
			</button>
			<button
				:disabled="(!state?.submitted?.length && !state?.pending?.length) || payment"
				@click="
					dashboard = false;
					nextTick(() => historyPanel(!!state.submitted.length));
				"
			>
				<v-icon icon="mdi-receipt-text-outline" />Invoices
			</button>
			<button
				class="rail-toggle"
				:aria-label="railWide ? 'Collapse navigation' : 'Expand navigation'"
				@click="railWide = !railWide"
			>
				<v-icon :icon="railWide ? 'mdi-chevron-double-left' : 'mdi-chevron-double-right'" />
			</button>
		</nav>
		<div class="main-area">
			<header v-if="info" class="topbar">
				<strong>{{ info.company }}</strong>
				<span class="operator">{{ info.name }} · {{ info.cashier }}</span>
				<SyncStatus
					v-if="props.host.syncStatus"
					:host="props.host"
					:queue="state?.pending"
					:connected="connected"
					:blocked="busy || sending || fetching || restoring || payment || closingDevice"
					:shift-pending="
						!!(state?.queuedCash || state?.queuedShifts || state?.shift?.pending)
					"
					:can-refresh="
						!!state?.enabled &&
						!state.queuedShifts &&
						!state.pending.length &&
						!state.lines.length
					"
					@retry="sync(false, $event)"
					@retry-shift="sync(true, reviewShift?.request)"
					@refresh="refreshCatalog(true)"
				/>
				<span v-else class="connection" :class="{ disconnected: !online }"
					><v-icon :icon="online ? 'mdi-wifi' : 'mdi-wifi-off'" />
					{{ online ? "Online" : "Offline" }}</span
				>
				<button
					v-if="!connected"
					:disabled="
						busy ||
						restoring ||
						(!state?.enabled && !state?.pending?.length && !state?.queuedShifts)
					"
					@click="connect"
				>
					Sign in and enable automatic sync
				</button>
				<span role="status">{{
					!online ? "Saving locally" : sending ? "Checking ERPNext…" : syncText
				}}</span>
				<button
					v-if="connected && state?.enabled && !state.queuedShifts"
					:disabled="!online || fetching || sending || busy"
					@click="refreshCatalog(true)"
				>
					Refresh now
				</button>
				<button
					v-if="state?.shift && !dashboard"
					:disabled="busy || payment || !!state.exchange || !state.enabled"
					@click="toggleShift"
				>
					<v-icon icon="mdi-cash-register" />
					{{
						info.dedicated
							? state.shift.id
								? "Close cashier shift"
								: "Open cashier shift"
							: state.shift.id
								? "Close Shift"
								: "Open Shift"
					}}
					<span v-if="state.shift.pending">· {{ state.shift.pending }} pending</span>
				</button>
				<button
					v-if="state?.deviceIdle"
					:disabled="busy || sending || fetching || restoring"
					@click="
						localShift = true;
						closingDevice = true;
					"
				>
					Open device shift
				</button>
				<button @click="emit('lock')"><v-icon icon="mdi-lock-outline" /> Lock terminal</button>
				<details class="terminal-menu" @toggle="finishing = false">
					<summary>Menu <v-icon icon="mdi-menu-down" /></summary>
					<div>
						<template v-if="state?.register">
							<span>Register {{ state.register.slice(0, 8) }}</span>
							<button
								v-if="state.canFund"
								:disabled="
									busy ||
									payment ||
									sending ||
									state.lines.length ||
									state.cashPending
								"
								@click="openFunding"
							>
								Issue / top up gift card
							</button>
							<button
								v-if="info.dedicated"
								:disabled="
									busy ||
									payment ||
									state.lines.length ||
									(state.cashPending && (!online || !connected)) ||
									(online && connected && state.pending.length && !state.queuedShifts)
								"
								@click="movement('options')"
							>
								{{ state.cashPending ? "Check pending movement" : "Cash movements" }}
							</button>
							<button
								v-if="info.dedicated"
								:disabled="
									(!state.localShifts && (!online || !connected)) ||
									payment ||
									busy ||
									sending ||
									fetching ||
									restoring
								"
								@click="
									localShift =
										!!state.localShifts &&
										(!online ||
											!connected ||
											!!state.queuedShifts ||
											!!state.queuedCash);
									closingDevice = true;
								"
							>
								Close device shift
							</button>
							<button
								v-else-if="!finishing"
								:disabled="!online || !connected || payment || busy"
								@click="finishing = true"
							>
								Finish register
							</button>
							<template v-else>
								<p>
									Sync all sales, clear drafts and close local shifts before
									finishing.
								</p>
								<button
									:disabled="
										busy ||
										sending ||
										fetching ||
										restoring ||
										payment ||
										!connected ||
										!online
									"
									@click="finishRegister"
								>
									Confirm finish and lock
								</button>
								<button :disabled="busy" @click="finishing = false">
									Keep selling
								</button>
							</template>
							<button
								v-if="state.localShifts && online && connected && !state.queuedShifts"
								:disabled="payment || busy || sending || fetching"
								@click="
									localShift = true;
									closingDevice = true;
								"
							>
								Save device closing locally
							</button>
						</template>
						<button
							:disabled="busy || restoring || sending || fetching"
							@click="forgetSession"
						>
							Forget ERPNext sign-in and lock
						</button>
						<button :disabled="busy" @click="send({ op: 'read' })">Reload cart</button>
						<button :disabled="busy || !state" @click="send({ op: 'backup' })">
							Verify and back up
						</button>
					</div>
				</details>
			</header>
			<RegisterClosing
				v-if="closingDevice && (state?.register || state?.deviceIdle)"
				:local="localShift"
				:host="host"
				:register="state.register || ''"
				@cancel="closingDevice = false"
				@closed="shiftSaved"
			/>
			<div v-if="info?.stale" role="alert">
				Cached data is stale. Refresh online before relying on these values.
			</div>
			<div v-if="cashNotice || state?.cashPending" class="notice" role="status">
				{{ cashNotice }}
				<span v-if="state?.cashPending">Open Menu to check the pending movement.</span>
				<button type="button" v-if="cashNotice" @click="cashNotice = ''">Dismiss</button>
			</div>
			<div v-if="funding" class="sale-preview" role="dialog" aria-label="Gift card funding">
				<article>
					<h3>Gift card · Cash received</h3>
					<template v-if="fundResult">
						<p>
							Saved on this device · {{ fundResult.operation }} ·
							{{ money(fundResult.amount) }}
						</p>
						<strong style="overflow-wrap: anywhere; user-select: text">{{
							fundResult.code
						}}</strong>
						<p>
							Give the code to the customer. Other registers need ERPNext sync before use.
						</p>
						<button @click="funding = false">Done</button>
					</template>
					<form v-else @submit.prevent="saveFunding">
						<label
							>Action<select v-model="fundOperation">
								<option>Issue</option>
								<option>Top Up</option>
							</select></label
						>
						<label v-if="fundOperation === 'Top Up'"
							>Card code<input
								v-model.trim="fundCode"
								required
								autocomplete="off"
								maxlength="140"
						/></label>
						<label v-else
							>Expiry (optional)<input type="date" v-model="fundExpiry"
						/></label>
						<label
							>Cash received · {{ info?.currency
							}}<input
								type="number"
								min="0.01"
								step="0.01"
								v-model.number="fundAmount"
								required
						/></label>
						<p>
							Confirm only after collecting cash. This increases the expected drawer
							count.
						</p>
						<details v-if="state.lastFunding">
							<summary>Last entry this shift</summary>
							<p style="overflow-wrap: anywhere; user-select: text">
								{{ state.lastFunding.operation }} ·
								{{ money(state.lastFunding.amount) }} · {{ state.lastFunding.code }}
							</p>
						</details>
						<p role="alert" v-if="fundError">{{ fundError }}</p>
						<button type="button" :disabled="busy" @click="funding = false">Cancel</button>
						<button type="submit" :disabled="busy || !(fundAmount > 0)">
							Confirm {{ fundOperation }}
						</button>
					</form>
				</article>
			</div>
			<div v-if="cashConfig" class="sale-preview" role="dialog" aria-label="Cash movements">
				<article>
					<h3>Cash movements · {{ cashConfig.currency }}</h3>
					<form @submit.prevent="movement('post')">
						<label
							>Type<select v-model="cashKind" required>
								<option v-if="cashConfig.expense">Expense</option>
								<option v-if="cashConfig.deposit">Deposit</option>
							</select></label
						>
						<label v-if="cashKind === 'Expense'"
							>Expense account<select v-model="cashAccount" required>
								<option v-for="a in cashConfig.accounts.filter(Boolean)" :key="a">
									{{ a }}
								</option>
							</select></label
						>
						<p v-else>Back office · {{ cashConfig.destination }}</p>
						<label
							>Amount<input
								type="number"
								min="0"
								step="any"
								required
								v-model.number="cashAmount"
						/></label>
						<label
							>Remarks<input v-model.trim="cashRemarks" required maxlength="200"
						/></label>
						<p>
							{{
								cashConfig.offline
									? "This saves a withdrawal locally for sync."
									: "This posts a withdrawal in ERPNext."
							}}
							Include it in the device cash count.
						</p>
						<button type="button" :disabled="busy" @click="cashConfig = undefined">
							Cancel
						</button>
						<button
							type="submit"
							:disabled="
								busy ||
								!(cashAmount > 0) ||
								!cashRemarks ||
								!(cashKind === 'Expense'
									? cashConfig.expense && cashAccount
									: cashConfig.deposit)
							"
						>
							Submit {{ cashKind }}
						</button>
					</form>
				</article>
			</div>
			<div v-if="state?.queuedCash" class="notice" role="status">
				Cash movements pending · {{ state.queuedCash }}
			</div>
			<div v-if="state?.queuedShifts" class="notice" role="status">
				Device shifts awaiting sync · {{ state.queuedShifts }}
				<template v-if="reviewShift"
					>{{ reviewShift.opening }} · {{ reviewShift.request }}
					<button
						:disabled="sending || !connected || !online"
						@click="sync(true, reviewShift.request)"
					>
						Retry reviewed invoice
					</button>
				</template>
			</div>
			<div v-if="state?.deviceIdle" class="notice">
				Device shift closed. Open another shift to continue billing.
			</div>
			<div v-else-if="state?.serverClosed" role="alert" class="notice">
				ERPNext closed this shift. Billing stopped. Back up this register and reconcile pending
				invoices with a manager. Do not re-enter them on another shift.
			</div>
			<div v-else-if="info && state && !state.enabled" role="alert">
				Billing is disabled · Lock terminal, sign in to ERPNext and prepare this register
				online. You can still review saved invoices.
			</div>
			<section class="shift-sheet" v-if="shiftPanel && state?.shift">
				<header>
					<strong>{{
						state.shift.id
							? "Reconcile payment methods and close shift"
							: "Opening balances"
					}}</strong
					><button @click="shiftPanel = false">Back</button>
				</header>
				<p>
					{{ info?.cashier }} · {{ info?.currency }} · {{ state.shift.count }} sales and
					returns. Counts include pending payments on this device. ERPNext opening stays open.
				</p>
				<form
					@submit.prevent="
						send({
							op: state.shift.id ? 'closeShift' : 'openShift',
							id: state.shift.id,
							counts: [...counts],
						})
					"
				>
					<label v-for="(r, i) in state.shift.balances" :key="r.mode"
						>{{ r.mode }} <span v-if="state.shift.id">Expected {{ r.expected }}</span
						><input required min="0" step="any" type="number" v-model.number="counts[i]"
					/></label>
					<button
						:disabled="
							busy || !counts.length || !!state.lines.length || !!state.drafts.length
						"
					>
						Confirm {{ state.shift.id ? "closing" : "opening" }}
					</button>
				</form>
				<p v-if="state.lines.length || state.drafts.length">Clear sales and drafts first.</p>
			</section>
			<div v-if="state?.shift?.closed" class="closed-banner">
				Shift closed · {{ state.shift.last.count }} transactions
				<span v-for="r in state.shift.last.balances" :key="r.mode"
					>{{ r.mode }} {{ r.counted }} · Difference {{ r.difference }}
				</span>
				· Open Shift to resume billing
			</div>
			<RegisterDashboard
				v-if="dashboard && state && info"
				:info="info"
				:register="state"
				@billing="dashboard = false"
				@drafts="
					dashboard = false;
					showDrafts = true;
				"
				@history="
					(submitted) => {
						dashboard = false;
						nextTick(() => historyPanel(submitted));
					}
				"
			/>
			<div class="workspace" v-show="!dashboard" :class="{ reviewing: payment }">
				<PosCatalog
					sidebar
					@section="activePanel = $event"
					v-if="info"
					ref="catalog"
					:host="host"
					:info="info"
					:price-list="state?.list || list"
					:live="connected && online"
					:enabled="
						!!state?.enabled &&
						!state?.shift?.closed &&
						!payment &&
						!state?.order &&
						!state?.exchange
					"
					:busy="busy"
					@lock="emit('lock')"
					@select="send"
					@pricing="pricing"
				/>
				<section class="invoice" :class="{ exchanging: state?.exchange }">
					<p v-if="message" role="status" class="notice">{{ message }}</p>
					<fieldset v-if="state" :disabled="busy || payment">
						<form
							v-if="
								orderVisible &&
								state.allowOrders &&
								!state.lines.length &&
								state.enabled
							"
							@submit.prevent="send({ op: 'order', name: orderNumber })"
						>
							<input
								v-model.trim="orderNumber"
								placeholder="Sales Order number"
								aria-label="Sales Order number"
								style="width: 190px"
								maxlength="140"
							/>
							<button :disabled="!connected || !orderNumber">Select S.O</button
							><small v-if="!connected">Enable sync to verify orders.</small>
						</form>
						<p v-if="state.order">
							Linked order {{ state.order }} · Online confirmation required at payment.
						</p>
						<div v-if="state.exchange" role="alert">
							<strong>Exchange · {{ state.exchange.against }}</strong>
							<p>
								Replacement {{ state.exchange.total }} ·
								{{
									state.exchange.difference > 0
										? "Collect"
										: state.exchange.difference < 0
											? "Customer credit"
											: "Even exchange"
								}}
								{{ Math.abs(state.exchange.difference) }} {{ state.exchange.mode }}
							</p>
							<p>
								Request {{ state.exchange.id }} · If interrupted, repeat this check with
								the same request.
							</p>
							<button
								:disabled="!connected && !state.exchange.local"
								@click="send({ op: 'finishExchange', id: state.exchange.id })"
							>
								{{
									state.exchange.local
										? "Save offline exchange"
										: "Check and submit exchange"
								}}
							</button>
						</div>
						<template v-else
							><div class="customer">
								<CustomerSearch
									:host="host"
									:label="
										state.localName ||
										customerName ||
										state.customer ||
										'Select customer'
									"
									:disabled="busy || !state.enabled || payment || !!state.order"
									@choose="(customer) => send({ op: 'customer', customer })"
									@browse="catalog?.show('customers')"
									@lock="emit('lock')"
								/>
								<div>
									<small>Posting and Price List</small>
									<VueDatePicker
										v-if="state.changeDate"
										:model-value="state.date"
										model-type="yyyy-MM-dd"
										format="dd-MM-yyyy"
										:enable-time-picker="false"
										auto-apply
										teleport
										:clearable="state.manualDate"
										:disabled="!state.enabled || payment || !!state.order"
										aria-label="Posting Date"
										@update:model-value="changeDate"
									/>
									<strong v-else>{{ state.date }}</strong>
									<span>{{ state.list || list }}</span>
								</div>
							</div>
							<div v-if="state.offers && state.lines.length && !payment" class="actions">
								<button v-if="state.offer" @click="send({ op: 'removeOffer' })">
									Remove {{ state.offer }}
								</button>
								<details v-else>
									<summary>Offers · {{ state.offers.length }} &amp; Coupons</summary>
									<form @submit.prevent="send({ op: 'offer', coupon })">
										<input
											v-model.trim="coupon"
											placeholder="Coupon code"
											aria-label="Coupon code"
											maxlength="100"
											autocomplete="off"
										/>
										<button
											:disabled="(!connected && !state.offlineOffers) || !coupon"
										>
											Apply coupon
										</button>
										<button
											v-for="o in state.offers"
											:key="o.name"
											type="button"
											:disabled="!connected && !state.offlineOffers"
											@click="send({ op: 'offer', name: o.name })"
										>
											{{ o.title }}
										</button>
									</form>
									<small v-if="state.offlineOffers"
										>Cached offers · ERPNext verifies redemption on sync.</small
									><small v-else-if="!connected"
										>Enable sync to verify offers and coupons.</small
									>
								</details>
							</div>
							<CustomerDesk
								v-if="state.enabled && !state.order"
								:host="host"
								:customer="state.customer"
								:online="connected && online && !busy && !payment"
								:empty="
									!state.lines.length &&
									(!connected || !online || !state.pending.length) &&
									!state.drafts?.length
								"
								@choose="(customer) => send({ op: 'customer', customer })"
								@created="refreshCatalog(true)"
							/>
							<p v-for="warning in state.warnings" :key="warning" role="alert">
								{{ warning }}
							</p>
							<p v-if="state.exchangeRate && state.exchangeRate !== 1">
								Exchange rate {{ state.exchangeRate }}
							</p>
							<p v-if="state.promotion">Promotion −{{ state.promotion }}</p>
							<p v-for="gift in state.gifts" :key="gift.item_code">
								Free · {{ gift.item_name || gift.item_code }} × {{ gift.qty }}
								{{ gift.uom }}
							</p>
							<p v-if="state.blocked" role="alert">{{ state.blocked }}</p>
							<template v-if="state">
								<header>
									<h3>Invoice Items · {{ state.lines.length }}</h3>
									<button
										v-if="
											state.items?.some((item: any) => item.editable) &&
											!state.order
										"
										class="discount-switch"
										type="button"
										:disabled="dirty()"
										:aria-pressed="amountMode"
										title="Switch between discount percentage and amount per unit"
										@click="amountMode = !amountMode"
									>
										{{ amountMode ? "Disc /u" : "Disc %" }}
									</button>
									<span>{{ state.doctype }}</span>
								</header>
								<form class="invoice-search" @submit.prevent>
									<v-icon icon="mdi-magnify" />
									<input
										placeholder="Search items or barcode"
										aria-label="Invoice item search"
										type="search"
										maxlength="140"
										:disabled="
											!state.enabled || state.shift?.closed || !!state.order
										"
										@input="
											catalog?.invoiceSearch(
												($event.target as HTMLInputElement).value,
											)
										"
										@keydown.enter.prevent="scanInvoice"
										@keydown.esc="clearInvoiceSearch"
									/>
								</form>
								<div v-if="showDrafts" class="draft-list">
									<p v-if="state.lines.length">
										Save or cancel your current sale before resuming a draft.
									</p>
									<p v-for="d in state.drafts" :key="d.id">
										{{ d.customer }} · {{ d.count }} lines ·
										{{ new Date(d.saved).toLocaleString() }}
										<button
											:disabled="!state.enabled || !!state.lines.length"
											@click="send({ op: 'resumeDraft', id: d.id })"
										>
											Resume draft
										</button>
									</p>
								</div>
								<div ref="cartScroll" class="cart-scroll">
									<p v-if="!state.lines.length" class="empty">
										<v-icon size="42" icon="mdi-cart-outline" /><strong
											>Your cart is empty</strong
										>Scan a barcode or select an item to begin.
									</p>
									<table
										v-else-if="state.items"
										class="cart-table"
										:class="{ 'unit-mode': amountMode }"
										aria-label="Invoice items"
									>
										<thead>
											<tr>
												<th scope="col">Item</th>
												<th scope="col">Qty</th>
												<th scope="col">UOM</th>
												<th scope="col">
													{{ amountMode ? "Disc /u" : "Disc %" }}
												</th>
												<th scope="col">Rate</th>
												<th scope="col">Amount</th>
												<th scope="col">Actions</th>
											</tr>
										</thead>
										<tbody>
											<CartItemRow
												v-for="{ line, i } in visibleLines"
												:key="state.revision + '-' + line.code"
												:item="state.items[i]"
												:controls-key="
													JSON.stringify([
														line.qty,
														line.uom,
														line.discount,
														line.unitDiscount,
														amountMode,
														state.enabled,
														state.order,
														editingOther(Number(i)),
													])
												"
												:visible-columns="columns"
												:row-index="Number(i)"
												:pos-profile="info"
												:display-currency="info?.currency || currency || ''"
												:is-negative="(n: number) => n < 0"
												:currency-symbol="() => ''"
												:format-currency="format"
												:format-float="format"
											>
												<template #controls>
													<td>
														<input
															v-model.number="line.qty"
															:disabled="
																!state.enabled ||
																!!state.order ||
																editingOther(Number(i))
															"
															aria-label="Qty"
															type="number"
															min="0.000001"
															step="any"
															@keydown.enter="
																send({ op: 'edit', ...line })
															"
														/>
													</td>
													<td>
														<select
															v-model="line.uom"
															:disabled="
																!state.enabled ||
																!!state.order ||
																editingOther(Number(i))
															"
															aria-label="UOM"
														>
															<option
																v-for="unit in state.items[i].units"
																:key="unit"
															>
																{{ unit }}
															</option></select
														><small v-if="state.items[i].available != null"
															>{{
																state.items[i].available
															}}
															available</small
														>
													</td>
													<td>
														<input
															v-if="state.items[i].editable && amountMode"
															:value="
																line.unitDiscount ??
																state.items[i].discount_amount
															"
															:disabled="
																!state.enabled ||
																!!state.order ||
																editingOther(Number(i))
															"
															aria-label="Discount per unit"
															type="number"
															min="0"
															step="any"
															@input="
																line.unitDiscount = (
																	$event.target as HTMLInputElement
																).valueAsNumber
															"
														/>
														<input
															v-else-if="state.items[i].editable"
															v-model.number="line.discount"
															:disabled="
																!state.enabled ||
																!!state.order ||
																editingOther(Number(i))
															"
															aria-label="Discount %"
															type="number"
															min="0"
															max="100"
															step="any"
														/>
														<span v-else
															>{{
																state.items[i].discount_percentage
															}}%</span
														><small
															v-if="
																!amountMode &&
																Number(state.items[i].discount_amount)
															"
															title="Discount per unit"
															>{{
																state.items[i].discount_amount
															}}/unit</small
														>
													</td>
													<td>
														{{ state.items[i].rate
														}}<small
															v-if="
																state.items[i].price_list_rate != null
															"
															>List
															{{ state.items[i].price_list_rate }}</small
														><small v-if="line.batch"
															>Batch {{ line.batch }}</small
														><small v-if="line.serials"
															>Serial {{ line.serials }}</small
														>
													</td>
													<td>{{ state.items[i].amount }}</td>
													<td>
														<div class="line-actions">
															<button
																v-if="state.enabled && !state.order"
																:disabled="!changed(line, Number(i))"
																@click="send({ op: 'edit', ...line })"
																aria-label="Apply"
																title="Apply"
															>
																<v-icon size="17" icon="mdi-check" />
															</button>
															<button
																v-if="!state.order"
																@click="
																	send({
																		op: 'remove',
																		code: line.code,
																	})
																"
																aria-label="Remove"
																title="Remove"
															>
																<v-icon
																	size="17"
																	icon="mdi-delete-outline"
																/>
															</button>
														</div>
													</td>
												</template>
											</CartItemRow>
										</tbody>
									</table>
									<div v-else v-for="{ line } in visibleLines" :key="line.code">
										{{ line.code }} × {{ line.qty }}
										<button
											v-if="!state.order"
											@click="send({ op: 'remove', code: line.code })"
										>
											Remove
										</button>
									</div>
								</div>
								<p v-if="dirty()" role="alert">
									Apply each edit before continuing. Reload cart discards unapplied
									changes.
								</p>
							</template>
							<div v-if="clearRequested" role="alert">
								Discard this unpaid cart?
								<button @click="send({ op: 'clearCart', id: state.id })">
									Discard cart
								</button>
								<button @click="clearRequested = false">Keep cart</button>
							</div>
							<div class="checkout-dock" v-if="!payment">
								<div v-if="!payment" class="quick-actions">
									<button
										:disabled="!state.enabled || !state.lines.length || dirty()"
										@click="send({ op: 'park', id: state.id })"
									>
										<v-icon icon="mdi-content-save-outline" /> Save &amp; Clear
									</button>
									<button
										:disabled="!state.drafts?.length"
										:aria-expanded="showDrafts"
										@click="showDrafts = !showDrafts"
									>
										<v-icon icon="mdi-file-document-outline" /> Drafts ·
										{{ state.drafts?.length || 0 }}
									</button>
									<button
										:disabled="!state.allowOrders || !!state.lines.length"
										@click="orderVisible = !orderVisible"
									>
										<v-icon icon="mdi-clipboard-list-outline" /> Select S.O
									</button>
									<button
										:disabled="!state.pending.length && !state.submitted.length"
										@click="historyPanel(!!state.submitted.length)"
									>
										<v-icon icon="mdi-receipt-text-outline" /> Invoice Mgmt</button
									><button
										v-if="!payment"
										class="danger"
										:disabled="!state.lines.length || dirty() || !state.enabled"
										@click="clearRequested = true"
									>
										<v-icon icon="mdi-close-circle-outline" /> Cancel Sale
									</button>
									<button
										:disabled="
											!state.allowReturns ||
											!state.submitted.length ||
											!!state.lines.length
										"
										@click="historyPanel(true)"
									>
										<v-icon icon="mdi-undo-variant" /> Sales Return
									</button>
									<button
										class="pay"
										:disabled="!state.enabled || !state.items?.length || dirty()"
										@click="reviewPayment"
									>
										<v-icon icon="mdi-credit-card" /> PAY
									</button>
								</div>
							</div>
						</template>
						<div v-show="!payment" class="history">
							<details v-if="state.tenders?.length">
								<summary>My payments · This opening</summary>
								<p>
									Local payment entries only. Pending includes uncertain requests.
									Verify closing totals in ERPNext.
								</p>
								<table>
									<thead>
										<tr>
											<th>Mode</th>
											<th>Currency</th>
											<th>Submitted</th>
											<th>Pending</th>
										</tr>
									</thead>
									<tbody>
										<tr v-for="r in state.tenders" :key="r.currency + '-' + r.mode">
											<td>{{ r.mode }}</td>
											<td>{{ r.currency }}</td>
											<td>{{ r.submitted }}</td>
											<td>{{ r.pending }}</td>
										</tr>
									</tbody>
								</table>
							</details>
							<details class="pending" v-if="state.pending.length">
								<summary>Pending on this device · {{ state.pending.length }}</summary>
								<div v-for="row in state.pending" :key="row.id">
									<p>
										{{ row.date }} {{ row.time }} · {{ row.customer }} ·
										{{ row.total }} {{ row.currency }}<br />{{ row.id }}
									</p>
									<strong>{{ row.status }}</strong>
									<p v-if="row.exchange">
										Exchange against {{ row.exchange.against }} · Difference
										{{ row.exchange.difference }} · Awaiting ERPNext confirmation
									</p>
									<p v-if="row.returnAgainst">
										Pending return against {{ row.returnAgainst }} · Wait for
										submission before refund.
									</p>
									<button @click="preview(row.id)">Receipt</button>
									<button
										v-if="connected"
										:disabled="sending"
										@click="sync(false, row.id)"
									>
										Check and retry
									</button>
									<p v-if="row.status === 'review'">
										Check ERPNext for a draft or validation error before retrying.
									</p>
									<template v-if="row.canCancel">
										<button v-if="confirm !== row.id" @click="confirm = row.id">
											Cancel unsent sale
										</button>
										<template v-else
											><button @click="send({ op: 'cancel', id: row.id })">
												Confirm cancellation</button
											><button @click="confirm = ''">Keep</button></template
										>
									</template>
								</div>
							</details>
							<details class="submitted" v-if="state.submitted.length">
								<summary>Submitted · {{ state.submitted.length }}</summary>
								<p>Refresh the catalog online to update stock after submission.</p>
								<input
									v-model="historySearch"
									placeholder="Invoice or customer"
									aria-label="Search submitted invoices"
									style="width: 100%"
								/>
								<div v-for="row in submitted" :key="row.id">
									<p v-if="row.returnAgainst">
										Return against {{ row.returnAgainst }}
									</p>
									<p v-if="row.exchange">
										Exchange {{ row.exchange.reference }} · Credit note
										{{ row.exchange.return_invoice }}
									</p>
									<p v-if="row.order">Sales Order {{ row.order }}</p>
									<p>
										{{ row.erp }} · {{ row.customer }} · {{ row.total }}
										{{ row.currency }}
									</p>
									<button @click="preview(row.id)">Receipt copy</button>
									<button v-if="connected" @click="official(row.id)">
										Print ERPNext invoice
									</button>
									<template
										v-if="
											state.allowReturns &&
											state.enabled &&
											!row.returnAgainst &&
											!row.exchange &&
											!row.order
										"
									>
										<div
											v-if="
												state.allowExchange &&
												state.items?.length &&
												!state.order &&
												!payment &&
												row.customer === state.customer
											"
										>
											<button
												v-if="exchangeId !== row.id"
												:disabled="
													(!connected && !state.offlineExchange) ||
													dirty() ||
													!!state.drafts?.length
												"
												@click="
													exchangeId = row.id;
													exchangeMode = state.cashModes[0] || '';
												"
											>
												Item Exchange
											</button>
											<div v-else role="alert">
												Return the full original cash sale {{ row.erp }} against
												the current cart.
												{{
													difference(row.total) > 0
														? "Collect"
														: difference(row.total) < 0
															? "Customer credit"
															: "No difference"
												}}
												{{ Math.abs(difference(row.total)) }}
												{{ row.currency }}.
												<select
													v-if="difference(row.total) > 0"
													aria-label="Exchange cash account"
													v-model="exchangeMode"
												>
													<option v-for="m in state.cashModes" :key="m">
														{{ m }}
													</option>
												</select>
												<p>
													Confirm the exchange to release the cart. ERPNext
													verifies both invoices on sync.
												</p>
												<button
													:disabled="
														(!connected && !state.offlineExchange) ||
														dirty() ||
														(difference(row.total) > 0 && !exchangeMode)
													"
													@click="
														send({
															op: 'exchange',
															offline: !!state.offlineExchange,
															original: row.id,
															id: state.id,
															total: state.total,
															date: state.date,
															difference: difference(row.total),
															mode: exchangeMode,
														})
													"
												>
													Prepare exchange
												</button>
												<button @click="exchangeId = ''">Back</button>
											</div>
										</div>
										<button
											v-if="returnId !== row.id"
											:disabled="
												(!connected && !state.offlineReturns) ||
												!!state.lines.length ||
												!!state.drafts?.length
											"
											@click="reviewReturn(row.id)"
										>
											<v-icon icon="mdi-undo-variant" /> Sales Return
										</button>
										<div v-else role="alert">
											<p>
												<span v-if="!connected || !online"
													>Offline estimate · Verify credit note after sync. </span
												>Return from {{ row.erp }} · Set unwanted lines to zero
											</p>
											<label v-if="canCredit"
												><input
													v-model="returnCredit"
													type="checkbox"
													@change="refund = 0"
												/>
												Issue customer credit instead of cash</label
											>
											<label v-for="l in returnLines" :key="l.code"
												>{{ l.code }} · {{ l.max }} {{ l.uom }} remaining
												{{ l.batch }} {{ l.serials }}
												<input
													type="number"
													min="0"
													:max="l.max"
													step="any"
													v-model.number="l.qty"
													:disabled="busy"
													@input="refund = 0"
											/></label>
											<button
												v-if="!refund"
												:disabled="busy"
												@click="reviewReturn(row.id, true)"
											>
												Review return
											</button>
											<button
												v-else
												:disabled="busy"
												@click="
													send({
														op: 'return',
														offline: !connected || !online,
														credit: returnCredit,
														id: row.id,
														quantities: returnLines.map((l) => l.qty),
														refund,
													})
												"
											>
												Confirm
												{{ returnCredit ? "credit note" : "cash return" }} ·
												{{ refund }} {{ row.currency }}
											</button>
											<p>
												{{
													returnCredit
														? "Verify customer credit in ERPNext. No cash payout."
														: "Wait for ERPNext confirmation before paying out."
												}}
											</p>
											<button @click="returnId = ''">Keep sale</button>
										</div>
									</template>
								</div>
							</details>
						</div>
					</fieldset>
				</section>
				<aside
					v-if="state && !state.exchange"
					ref="paymentPane"
					class="payment"
					aria-label="Checkout"
				>
					<header>
						<h3><v-icon icon="mdi-wallet-outline" /> Payment</h3>
						<button v-if="payment" @click="editCart">Back to cart</button>
					</header>
					<div class="bill-total">
						<div>
							<span>Net</span><span>{{ money(state.net ?? 0) }}</span>
						</div>
						<div>
							<span>Tax</span><span>{{ money(state.tax ?? 0) }}</span>
						</div>
						<strong>Total {{ state.total ?? 0 }} {{ info?.currency || currency }}</strong>
					</div>
					<div v-if="!state.items?.length" class="waiting">
						<v-icon icon="mdi-barcode-scan" size="38" />
						<b>{{ state.blocked ? "Review cart" : "Ready for sale" }}</b>
						<span>{{ state.blocked || "Add an item to see payment options." }}</span>
					</div>
					<fieldset
						v-else
						:disabled="!ready || shiftPanel"
						@input="payment = true"
						@change="payment = true"
						@click.capture="if (ready && !shiftPanel) payment = true;"
					>
						<div class="payment-readout" aria-live="polite">
							<span
								>Paid<b>{{ money(balance.paid) }}</b></span
							>
							<span
								>{{
									credit
										? "On credit"
										: balance.change
											? "Change due"
											: balance.due < 0
												? "Excess"
												: "Remaining"
								}}<b>{{ money(Math.abs(balance.due)) }}</b></span
							>
						</div>
						<form @submit.prevent="pay()">
							<details
								v-if="state.doctype === 'Sales Invoice' && !credit && !state.order"
								class="reward-fields"
								@keydown.enter.prevent
								:open="!!redemption"
							>
								<summary>Loyalty points and gift cards</summary>
								<template v-if="!redemption">
									<input
										v-model="giftCode"
										aria-label="Gift card code"
										type="password"
										autocomplete="off"
										:disabled="checkingReward"
										placeholder="Gift card code"
										maxlength="140"
									/>
									<input
										v-model.number="giftAmount"
										aria-label="Gift card amount"
										type="number"
										min="0"
										step="any"
										:disabled="checkingReward"
									/>
									<button
										type="button"
										:disabled="checkingReward || !giftCode.trim()"
										@click="verifyReward('gift')"
									>
										Check / apply gift card
									</button>
									<input
										type="number"
										min="0"
										step="1"
										aria-label="Points to redeem"
										v-model.number="pointsInput"
									/>
									<button
										type="button"
										:disabled="checkingReward"
										@click="verifyReward('loyalty')"
									>
										Check / apply points
									</button>
									<small
										>Cached redemptions are provisional until synced. Applying resets payment splits.</small
									>
								</template>
								<button v-else type="button" @click="resetPayments">
									Remove {{ redemption.kind }} −{{ redemption.amount }}
								</button>
								<p>{{ rewardMessage }}</p>
							</details>
							<div v-if="balance.due < 0" class="settle-banner" aria-live="polite">
								<span>{{
									balance.change ? "Return change" : "Check excess payment"
								}}</span>
								<strong
									>{{ info?.currency || currency }}
									{{ money(Math.abs(balance.due)) }}</strong
								>
							</div>
							<div v-if="state.approvalItems?.length" role="alert">
								Supervisor required · {{ state.approvalItems.join(", ") }}
								<label
									>Override reason<input
										v-model.trim="reason"
										maxlength="300"
										required
										autocomplete="off"
								/></label>
								<small
									>{{
										state.offlineSupervisor
											? "Supervisor PIN verified offline."
											: "Use an authorized supervisor account online."
									}}
									ERPNext verifies approval at submission.</small
								>
							</div>
							<div v-if="!credit && payable > 0" class="mode-buttons">
								<button
									v-for="(m, idx) in state.modes"
									:title="Number(idx) < 9 ? 'Ctrl + ' + (Number(idx) + 1) : undefined"
									type="button"
									:key="m"
									:aria-pressed="tenders.some((t) => t.mode === m)"
									@click="quickTender(m)"
								>
									<v-icon
										:icon="
											state.cashModes.includes(m)
												? 'mdi-cash'
												: 'mdi-credit-card-outline'
										"
									/>
									{{ m }}
								</button>
							</div>
							<label v-if="state.credit"
								><input type="checkbox" v-model="credit" @change="resetPayments" />
								Credit sale</label
							>
							<div class="tender" v-for="(r, i) in tenders" :key="i">
								<label
									>Payment<select v-model="r.mode">
										<option
											v-for="m in state.modes"
											:key="m"
											:disabled="
												m !== r.mode && tenders.some((x) => x.mode === m)
											"
										>
											{{ m }}
										</option>
									</select></label
								>
								<label
									>{{
										!credit && state.cashModes?.includes(r.mode)
											? "Cash received"
											: "Amount"
									}}<input
										:value="r.amount"
										@focus="($event.target as HTMLInputElement).select()"
										@input="
											editTender(i, ($event.target as HTMLInputElement).value)
										"
										type="number"
										step="any"
										required
										min="0"
								/></label>
								<button
									type="button"
									v-if="tenders.length > 1 && !credit"
									:aria-pressed="!!r.locked"
									:aria-label="(r.locked ? 'Unlock ' : 'Lock ') + r.mode + ' amount'"
									@click="r.locked = !r.locked"
								>
									<v-icon :icon="r.locked ? 'mdi-lock' : 'mdi-lock-open-variant'" />
									{{ r.locked ? "Locked" : "Auto" }}
								</button>
								<button
									type="button"
									v-if="tenders.length > 1 || credit"
									@click="removeTender(i)"
								>
									Remove
								</button>
								<div v-if="suggestions(i).length" class="cash-suggestions">
									<button
										type="button"
										v-for="amount in suggestions(i)"
										:key="amount"
										@click="r.amount = amount"
									>
										{{ money(amount) }}
									</button>
								</div>
							</div>
							<button
								type="button"
								v-if="
									payable > 0 &&
									(!credit || state.partial) &&
									tenders.length < state.modes.length
								"
								@click="split"
							>
								{{ credit ? "Add partial payment" : "Split payment" }}
							</button>
							<button
								type="button"
								v-if="!credit && tenders.length === 1"
								@click="tenders[0]!.amount = payable"
							>
								Exact amount
							</button>
							<p v-if="credit">
								Outstanding {{ balance.due }} {{ info?.currency }} · ERPNext checks the
								credit limit on sync.
							</p>
							<button
								v-if="tenders.length"
								type="button"
								@click="
									tenders.forEach((t) => {
										t.amount = 0;
										t.locked = false;
									})
								"
							>
								Clear amounts
							</button>
							<div class="submit-actions">
								<button
									type="submit"
									class="pay"
									title="Ctrl + Enter"
									:disabled="!canPay"
								>
									<v-icon icon="mdi-check-circle-outline" /> Save pending invoice
								</button>
								<button
									type="button"
									title="Ctrl + Shift + Enter"
									:disabled="!canPay"
									@click="pay(true)"
								>
									<v-icon icon="mdi-printer-outline" /> Save &amp; print
								</button>
							</div>
						</form>
					</fieldset>
				</aside>
			</div>
			<footer v-if="info">
				{{ info.warehouse }} · {{ info.priceList }} · {{ info.opening }} · SQLite · Saved
				{{ new Date(info.prepared).toLocaleString() }} · {{ catalogStatus }}
				<span v-if="state"
					>Pending {{ state.devicePending }} · Carts {{ state.deviceCarts }}</span
				>
			</footer>
		</div>
		<Teleport to="body">
			<div v-if="receipt" class="sale-preview" role="dialog" aria-label="Receipt preview">
				<article>
					<header>
						<button @click="printCopy">Print receipt</button
						><button v-if="props.host.receiptPrinters" :disabled="printing" @click="tray()">
							QZ Tray
						</button>
						<template v-if="printers.length"
							><select aria-label="QZ printer" v-model="printer">
								<option value="">Choose printer</option>
								<option v-for="name in printers" :key="name">{{ name }}</option>
							</select>
							<button :disabled="printing || !printer" @click="tray(true)">
								Print via QZ
							</button></template
						>
						<span role="status">{{ trayStatus }}</span>
						<button :disabled="printing" @click="receipt = null">Close preview</button>
					</header>
					<div ref="copy">
						<h3>{{ receipt.invoice.company }}</h3>
						<strong>{{
							receipt.erp
								? "LOCAL COPY · " + receipt.erp
								: "OFFLINE COPY · PENDING SERVER SYNC"
						}}</strong>
						<p>
							{{ receipt.invoice.posa_client_request_id }}<br />{{
								receipt.invoice.posting_date
							}}
							{{ receipt.invoice.posting_time }}<br />{{ receipt.invoice.pos_profile }} ·
							{{ receipt.invoice.posa_cashier }}
						</p>
						<p>{{ receipt.invoice.customer_name || receipt.invoice.customer }}</p>
						<p v-if="receipt.exchange">
							Exchange {{ receipt.exchange.reference || "Pending" }} · Credit note
							{{ receipt.exchange.return_invoice || "Pending" }} · Allocated
							{{ receipt.exchange.allocated }} · Customer credit
							{{ Math.max(0, -receipt.exchange.difference) }}
						</p>
						<p v-for="o in receipt.invoice.posa_offers" :key="o.offer_name">
							Offer · {{ o.offer_name }}
						</p>
						<p v-if="receipt.invoice.is_return">
							<v-icon icon="mdi-undo-variant" /> Sales Return ·
							{{ receipt.invoice.return_against }}
						</p>
						<p v-if="receipt.invoice.items[0]?.sales_order">
							Sales Order · {{ receipt.invoice.items[0].sales_order }}
						</p>
						<p
							v-for="line in receipt.invoice.items"
							:key="line.item_code + String(line.is_free_item)"
						>
							{{ line.item_code }} · {{ line.item_name }}<br />{{ line.qty }}
							{{ line.uom }} × {{ line.rate }} = {{ line.amount }}
							<span v-if="line.batch_no"><br />Batch {{ line.batch_no }}</span>
							<span v-if="line.serial_no"><br />Serial {{ line.serial_no }}</span>
							<span v-if="line.discount_amount"
								><br />Discount per unit {{ line.discount_amount }}</span
							>
						</p>
						<p>
							<span v-if="receipt.invoice.discount_amount"
								>Promotion −{{ receipt.invoice.discount_amount }}<br /></span
							>Net {{ receipt.invoice.net_total }} · Tax
							{{ receipt.invoice.total_taxes_and_charges }}
						</p>
						<strong
							>Total {{ receipt.invoice.grand_total }}
							{{ receipt.invoice.currency }}</strong
						>
						<p v-if="receipt.invoice.pendingReward && !receipt.erp">
							Offline redemption pending ERPNext verification
						</p>
						<p v-if="receipt.invoice.giftCardAmount">
							Gift card · {{ receipt.invoice.giftCardAmount }}
						</p>
						<p v-if="receipt.invoice.loyalty_amount">
							Loyalty · {{ receipt.invoice.loyalty_points }} points ·
							{{ receipt.invoice.loyalty_amount }}
						</p>
						<p v-if="receipt.cashChange">
							Cash received {{ receipt.cashChange.received }} · Change returned
							{{ receipt.cashChange.returned }}
						</p>
						<p v-if="receipt.invoice.outstanding_amount">
							Outstanding {{ receipt.invoice.outstanding_amount }}
							{{ receipt.invoice.currency }}
						</p>
						<p v-for="payment in receipt.invoice.payments" :key="payment.mode_of_payment">
							{{ payment.mode_of_payment }} paid {{ payment.amount }}
						</p>
					</div>
				</article>
			</div>
		</Teleport>
	</section>
</template>
<style scoped>
.mode-buttons,
.actions form {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
	align-items: center;
}
.mode-buttons button[aria-pressed="true"] {
	background: #126b60;
	color: white;
}
.actions details {
	padding: 6px;
}
.customer :deep(.dp__input) {
	color: inherit;
	background: transparent;
	border-color: #648783;
}
.register {
	height: 100dvh;
	display: flex;
	flex-direction: column;
	gap: 10px;
	padding: 12px;
	background: rgba(102, 139, 136, 0.09);
	font-size: 14px;
}
.workspace {
	min-width: 0;
	display: grid;
	grid-template-columns: minmax(0, 41fr) minmax(0, 59fr);
	gap: 12px;
	flex: 1;
	min-height: 0;
}
.invoice,
.catalog,
.topbar,
footer {
	background: rgb(var(--v-theme-surface));
	padding: 14px;
	border: 1px solid #82959550;
	border-radius: 14px;
	min-width: 0;
}
.topbar strong {
	color: rgb(var(--v-theme-primary));
	font-size: 19px;
}
.invoice,
.invoice fieldset {
	display: flex;
	flex-direction: column;
	min-height: 0;
	gap: 10px;
	overflow: auto;
}
.invoice fieldset {
	flex: 1;
	min-inline-size: 0;
}
.customer {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 10px;
}
.customer > * {
	background: #81929818;
	padding: 12px;
	border-radius: 9px;
	text-align: start;
	overflow-wrap: anywhere;
}
small {
	display: block;
	opacity: 0.8;
	margin-bottom: 3px;
}
.cart-scroll,
.payment {
	flex: 1;
	overflow: auto;
	min-height: 128px;
}
.empty {
	height: 100%;
	display: grid;
	place-content: center;
	text-align: center;
	justify-items: center;
	gap: 8px;
	opacity: 0.8;
}
table {
	font-size: 13px;
	width: 100%;
	border-collapse: collapse;
	text-align: start;
	font-variant-numeric: tabular-nums;
}
th,
td,
:deep(.posa-cart-item-row td) {
	padding: 7px;
	border-bottom: 1px solid #81929844;
	text-align: start;
}
th {
	position: sticky;
	top: 0;
	background: rgb(var(--v-theme-surface));
	z-index: 1;
}
td input {
	width: 63px;
}
.history {
	max-height: 33%;
	overflow: auto;
	flex-shrink: 0;
}
.summary,
footer {
	display: flex;
	justify-content: space-between;
	align-items: center;
	flex-wrap: wrap;
	gap: 6px;
}
.summary strong {
	font-size: 22px;
}
.pay {
	background: #147760;
	color: white;
	font-size: 17px;
	padding: 12px;
}
footer {
	padding: 8px 14px;
	font-size: 13px;
}
.notice,
[role="alert"] {
	background: #efaf3826;
	border-inline-start: 4px solid #e89d22;
	padding: 9px;
	overflow-wrap: anywhere;
}
.payment header {
	margin-bottom: 22px;
}
.tender {
	display: flex;
	gap: 12px;
	align-items: end;
	flex-wrap: wrap;
	width: 100%;
}
.payment input[type="checkbox"] {
	width: auto;
	appearance: auto;
}
.payment form {
	margin-top: 14px;
}
.cart-scroll {
	container-type: inline-size;
}
.danger {
	color: #d54b40;
}
.invoice fieldset > :not(.cart-scroll, .payment) {
	flex-shrink: 0;
}
.draft-list {
	max-height: 130px;
	overflow: auto;
}
.draft-list p {
	padding: 6px;
}
@media (max-width: 800px) {
	.register {
		height: auto;
		min-height: 100dvh;
		max-width: 100%;
		overflow-x: clip;
		padding: 6px;
	}
	.workspace {
		min-width: 0;
		grid-template-columns: minmax(0, 1fr);
	}
	.catalog {
		height: 54dvh;
		min-height: 380px;
	}
	.invoice {
		min-height: 460px;
	}
	.cart-scroll,
	.history {
		max-height: 50dvh;
	}
}
header,
form,
.line {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 10px;
}
header {
	justify-content: space-between;
}
.line,
details {
	border-top: 1px solid #81929870;
	padding-block: 12px;
}
.line strong {
	flex-basis: 100%;
}
fieldset {
	border: 0;
	margin: 0;
	padding: 0;
	min-width: 0;
}
input,
select,
button {
	padding: 8px;
	border: 1px solid #81929870;
	border-radius: 7px;
	color: inherit;
	background: transparent;
	max-width: 100%;
}
input {
	width: 96px;
}
label {
	display: grid;
	gap: 4px;
}
button,
summary {
	cursor: pointer;
	font-weight: 600;
}
button:disabled {
	opacity: 0.5;
	cursor: default;
}
form button {
	background: #14695c;
	color: white;
}
.checkout-dock {
	display: grid;
	grid-template-columns: minmax(0, 1fr) minmax(265px, 42%);
	gap: 10px;
	align-items: start;
	border-top: 1px solid #87999844;
	padding-top: 8px;
}
.checkout-dock.paying {
	grid-template-columns: 1fr;
}
.summary {
	background: #81929821;
	border-radius: 9px;
	padding: 12px;
	display: grid;
	gap: 3px;
}
.quick-actions {
	display: grid;
	grid-template-columns: 1fr 1fr;
	gap: 6px;
}
.quick-actions button {
	font-size: 13px;
	color: white;
	border: 0;
	padding: 8px;
	background: var(--wash);
}
.quick-actions button:not(.pay) {
	background: var(--wash);
	color: inherit;
	border: 1px solid var(--line);
	min-height: 36px;
}
.quick-actions .danger:not(.pay) {
	color: var(--danger);
	background: color-mix(in srgb, var(--danger) 8%, transparent);
}
.quick-actions .pay,
.payment .pay {
	grid-column: 1/-1;
	font-size: 16px;
	background: var(--brand);
	min-height: 46px;
	width: 100%;
	border: none;
	box-shadow: 0 4px 12px #00756424;
}
.shift-sheet,
.closed-banner {
	padding: 12px;
	background: rgb(var(--v-theme-surface));
	border: 1px solid #81929860;
	border-radius: 12px;
	max-height: 40vh;
	overflow: auto;
}
.shift-sheet form {
	margin-top: 10px;
}
.topbar {
	padding: 9px 16px;
}
@media (max-width: 1100px) {
	.checkout-dock {
		grid-template-columns: 1fr;
	}
	.summary {
		display: flex;
	}
	.quick-actions {
		grid-template-columns: repeat(3, 1fr);
	}
}
@media (max-width: 500px) {
	.quick-actions {
		grid-template-columns: 1fr 1fr;
	}
}
.invoice-search {
	padding: 3px 12px;
	border-radius: 9px;
	background: #81929820;
}
.invoice-search input {
	width: auto;
	flex: 1;
	min-width: 80px;
	border: 0;
}
.terminal-menu {
	position: relative;
	border: 1px solid #81929870;
	border-radius: 8px;
	padding: 7px;
}
.terminal-menu summary {
	list-style: none;
}
.terminal-menu > div {
	position: absolute;
	inset-inline-end: 0;
	top: calc(100% + 5px);
	min-width: 190px;
	display: grid;
	gap: 5px;
	z-index: 30;
	background: rgb(var(--v-theme-surface));
	padding: 10px;
	border: 1px solid #81929870;
	border-radius: 10px;
	box-shadow: 0 6px 24px #0002;
}
@media (min-width: 801px) and (max-height: 820px) {
	.register {
		padding: 6px;
		gap: 6px;
	}
	.invoice,
	.catalog {
		padding: 9px;
	}
	.invoice fieldset {
		gap: 6px;
	}
	.customer > * {
		padding: 7px;
	}
	.cart-scroll {
		min-height: 100px;
	}
	.topbar {
		gap: 5px;
		padding: 6px 10px;
		font-size: 13px;
	}
	.topbar strong {
		font-size: 16px;
	}
}
.register {
	--brand: #007765;
	--line: #dce4eb;
	--wash: #f3f6fa;
	--muted: #51657b;
	--danger: #b33240;
	--v-theme-surface: 255, 255, 255;
	color: #192a40;
	background: #eef2f7;
	font-family: "Segoe UI", Roboto, sans-serif;
	font-variant-numeric: tabular-nums;
}
:global(html[data-theme="dark"] .register) {
	--v-theme-surface: 24, 36, 52;
	--line: #344457;
	--wash: #202f43;
	--muted: #aebed2;
	--danger: #ff9199;
	color: #edf4ff;
	background: #0c1523;
	color-scheme: dark;
}
.register :deep(:is(button, input, select, summary):focus-visible) {
	outline: 3px solid #23b6a2;
	outline-offset: 2px;
}
.register :deep(button) {
	transition:
		background-color 0.16s,
		box-shadow 0.16s;
	border-radius: 9px;
}
.register :deep(button:enabled:hover) {
	box-shadow:
		inset 0 0 0 50px #32988922,
		0 2px 6px #0b263210;
}
.register :deep(button:disabled) {
	opacity: 0.58;
}
.invoice,
.catalog,
.order-summary {
	border: 1px solid var(--line);
	box-shadow: 0 3px 12px #1d314008;
	background: rgb(var(--v-theme-surface));
	border-radius: 16px;
}
.topbar {
	background: #11243a;
	color: #e8f0fc;
	box-shadow: 0 4px 14px #101e3314;
	gap: 8px;
	border: 0;
	padding: 10px 14px;
	font-size: 13px;
	justify-content: flex-start;
}
.topbar strong {
	color: white;
	letter-spacing: -0.4px;
	margin-right: 6px;
	display: flex;
	align-items: center;
	gap: 9px;
}
.topbar strong .v-icon {
	background: #0c8878;
	border-radius: 10px;
	width: 38px;
	height: 38px;
	font-size: 23px;
}
.operator {
	color: #c7d6e5;
	max-width: 19vw;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
	margin-right: auto;
}
.connection {
	padding: 6px 10px;
	border-radius: 20px;
	background: #17423f;
	color: #82f4ca;
	font-weight: 600;
}
.disconnected {
	background: #503723;
	color: #ffd1a4;
}
.topbar > [role="status"] {
	color: #b6cadf;
	max-width: 240px;
}
.topbar > button,
.terminal-menu {
	background: #ffffff0d;
	border: 1px solid #ffffff30;
	padding: 9px 11px;
}
.terminal-menu > div {
	background: #152b44;
}
.customer > * {
	background: var(--wash);
	border: 1px solid var(--line);
	padding: 10px 14px;
	border-radius: 12px;
}
.customer :deep(small),
.invoice header > span,
.order-summary header > span,
.breakdown {
	color: var(--muted);
	font-size: 13px;
	font-weight: 500;
	opacity: 1;
}
.customer :deep(.dp__input) {
	border: 0;
	background: transparent;
	font-size: 15px;
	font-weight: 600;
}
.customer > div:last-child {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
}
.customer > div:last-child small {
	width: 100%;
}
.customer :deep(.dp__main) {
	width: 145px;
	max-width: 100%;
}
.invoice-search {
	background: var(--wash);
	border: 1px solid var(--line);
}
.empty {
	color: var(--muted);
	opacity: 1;
	font-size: 14px;
}
.empty .v-icon {
	background: #11a38f18;
	color: #129e8e;
	border-radius: 24px;
	width: 82px;
	height: 82px;
	margin-bottom: 8px;
}
.empty strong {
	font-size: 19px;
	letter-spacing: -0.3px;
}
.summary {
	background: linear-gradient(115deg, #102b45, #104e54);
	color: white;
	padding: 16px;
	border-radius: 13px;
	align-self: stretch;
	align-content: center;
}
.summary strong {
	font-size: clamp(20px, 1.7vw, 28px);
	overflow-wrap: anywhere;
	letter-spacing: -0.6px;
}
.summary small {
	color: #83ead8;
	letter-spacing: 1.2px;
	text-transform: uppercase;
	font-weight: 700;
	opacity: 1;
}
.summary span {
	font-size: 13px;
	color: #d2e3e9;
}
footer {
	font-size: 12px;
	color: var(--muted);
	padding: 4px 10px;
	border: none;
	background: transparent;
}
.payment header {
	margin: 4px 0 14px;
	font-size: 16px;
}
.payment form {
	gap: 14px;
	align-items: center;
}
.payment form > div {
	width: 100%;
}
.settle-banner {
	background: var(--wash);
	border: 1px solid var(--line);
	border-radius: 12px;
	padding: 16px;
	font-weight: 600;
}
.cash-suggestions,
.submit-actions {
	display: flex;
	gap: 8px;
	flex-wrap: wrap;
	width: 100%;
}
.submit-actions .pay {
	flex: 1 1 180px;
	margin: 0;
}
.payment .cash-suggestions button {
	min-height: 36px;
	padding: 6px 14px;
	font-weight: 600;
}
.payment .cash-suggestions button:hover {
	border-color: #0b9483;
}
.payment .settle-banner {
	padding: 10px 14px;
	background: #119e8615;
}
.payment form {
	gap: 10px;
}
.settle-banner strong {
	font-size: 23px;
}
.payment button:not(.pay) {
	background: var(--wash);
	color: inherit;
	border: 1px solid var(--line);
	min-height: 42px;
	padding: 9px 14px;
}
.payment button[aria-pressed="true"] {
	background: var(--brand);
	color: white;
	border-color: var(--brand);
}
.tender label {
	flex: 1 1 145px;
	color: var(--muted);
	font-weight: 600;
}
.tender select,
.tender input {
	width: 100%;
	font-size: 18px;
	min-height: 48px;
	border-color: var(--line);
	background: var(--wash);
	appearance: auto;
	color: inherit;
}
.payment .submit-actions {
	position: sticky;
	bottom: 0;
	padding: 6px 0;
	background: rgb(var(--v-theme-surface));
	z-index: 2;
}
@media (min-width: 801px) and (max-height: 800px) {
	.payment header {
		margin: 0 0 6px;
	}
	.payment form {
		margin: 4px 0 0;
		gap: 8px;
	}
	.payment .settle-banner {
		padding: 6px 12px;
	}
	.payment .cash-suggestions button {
		min-height: 36px;
		padding: 5px 12px;
	}
	.payment .tender {
		gap: 8px;
	}
	.payment .submit-actions {
		padding: 2px 0;
	}
}
@media (max-width: 800px) {
	.order-summary {
		max-height: 42dvh;
		padding: 12px;
		gap: 6px;
	}
	.operator {
		display: none;
	}
	.topbar {
		font-size: 12px;
	}
	.topbar strong {
		flex: 1 1 55%;
	}
	.customer {
		grid-template-columns: repeat(auto-fit, minmax(155px, 1fr));
	}
	.register {
		overflow: visible;
	}
}
@media (prefers-reduced-motion: reduce) {
	.register :deep(button) {
		transition: none;
	}
}
</style>
<style scoped src="./register.css"></style>

<style>
.sale-preview {
	position: fixed;
	inset: 0;
	z-index: 99999;
	overflow: auto;
	background: #10203999;
	color: #101921;
	overflow-wrap: anywhere;
}
.sale-preview article {
	margin: 4vh auto;
	padding: 20px;
	max-width: 380px;
	background: white;
	font: 14px/1.5 system-ui;
}
.sale-preview p {
	margin: 10px 0;
}
@media print {
	body:has(.sale-preview) > *:not(.sale-preview) {
		display: none !important;
	}
	.sale-preview {
		position: static;
		overflow: visible;
		background: white;
	}
	.sale-preview article {
		padding: 0;
		margin: 0 auto;
		font-size: 10pt;
	}
	.sale-preview header {
		display: none;
	}
	.sale-preview p {
		break-inside: avoid;
	}
}
</style>
