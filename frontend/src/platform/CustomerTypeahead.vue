<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import type { TerminalHost } from "./terminalHost";

// POS Awesome-style customer search for standalone billing: type to
// search by name, phone or code; rows show the outstanding khata
// balance and credit limit; keyboard up/down/enter/escape; clear
// back to Walk-in; quick add / edit / invoice-history dialogs.
// Saving goes through the billing op (customerSave) so cashiers can
// add a customer at the till while credit limit, price list and
// opening balance stay admin-controlled.
const props = defineProps<{
	host: TerminalHost;
	customers: any[];
	balances: Record<string, number>;
	history: any[];
	revision: number;
	walkIn: string;
	precision: number;
	disabled?: boolean;
}>();
const model = defineModel<string>({ required: true });
const emit = defineEmits<{
	saved: [customer: any, revision: number];
}>();

const open = ref(false);
const query = ref("");
const highlighted = ref(0);
const input = ref<HTMLInputElement>();
const selected = computed(() => props.customers.find((c) => c.code === model.value));
const display = computed(() => (open.value ? query.value : selected.value?.name || props.walkIn));
const matches = computed(() => {
	const term = query.value.trim().toLowerCase();
	const rows = term
		? props.customers.filter((c) =>
				[c.name, c.code, c.phone].some((x) =>
					String(x || "")
						.toLowerCase()
						.includes(term),
				),
			)
		: props.customers;
	return rows.slice(0, 8);
});
// Row 0 is always Walk-in (clear), then the matches.
const rowCount = computed(() => matches.value.length + 1);
const money = (n: number) => Number(n || 0).toFixed(props.precision);
const outstanding = (code: string) => props.balances[code] ?? 0;

function focusInput() {
	void nextTick(() => input.value?.focus());
}
defineExpose({ focus: focusInput });
function openMenu() {
	if (props.disabled) return;
	open.value = true;
	query.value = "";
	highlighted.value = 0;
}
function closeMenu() {
	open.value = false;
	query.value = "";
}
function choose(code: string) {
	model.value = code;
	closeMenu();
}
function onKeydown(event: KeyboardEvent) {
	if (event.key === "ArrowDown" || event.key === "ArrowUp") {
		event.preventDefault();
		if (!open.value) openMenu();
		const delta = event.key === "ArrowDown" ? 1 : -1;
		highlighted.value = (highlighted.value + delta + rowCount.value) % rowCount.value;
	} else if (event.key === "Enter") {
		if (!open.value) return;
		event.preventDefault();
		if (highlighted.value === 0) choose("");
		else if (matches.value[highlighted.value - 1]) choose(matches.value[highlighted.value - 1].code);
	} else if (event.key === "Escape") {
		closeMenu();
	}
}
function onInput(event: Event) {
	query.value = (event.target as HTMLInputElement).value;
	open.value = true;
	highlighted.value = matches.value.length ? 1 : 0;
}

// Add / edit dialog.
const dialog = ref<"" | "add" | "edit" | "history">("");
const form = ref({ name: "", phone: "", address: "" });
const formError = ref("");
const saving = ref(false);
function openAdd() {
	form.value = { name: query.value.trim(), phone: "", address: "" };
	formError.value = "";
	dialog.value = "add";
	closeMenu();
}
function openEdit() {
	if (!selected.value) return;
	form.value = {
		name: selected.value.name || "",
		phone: selected.value.phone || "",
		address: selected.value.address || "",
	};
	formError.value = "";
	dialog.value = "edit";
}
async function saveCustomer() {
	if (saving.value) return;
	saving.value = true;
	formError.value = "";
	try {
		const result = await props.host.standalone!({
			op: "billing",
			revision: props.revision,
			customerSave: {
				code: dialog.value === "edit" ? model.value : "",
				name: form.value.name.trim(),
				phone: form.value.phone.trim(),
				address: form.value.address.trim(),
			},
		});
		if (result.error || !result.value) throw Error(result.error || "Unable to save customer.");
		const value = result.value as any;
		emit("saved", value.customer, value.revision);
		model.value = value.customer.code;
		dialog.value = "";
	} catch (e) {
		formError.value = (e as Error).message;
	} finally {
		saving.value = false;
	}
}
const customerSales = computed(() =>
	props.history
		.filter((r) => r.customerCode === model.value)
		.slice(-10)
		.reverse(),
);
</script>
<template>
	<div class="sa-customer">
		<span class="sa-customer-label" id="sa-customer-label">Customer</span>
		<div class="sa-customer-box">
			<input
				ref="input"
				class="sa-customer-input"
				type="search"
				role="combobox"
				aria-labelledby="sa-customer-label"
				:aria-expanded="open"
				aria-controls="sa-customer-menu"
				aria-autocomplete="list"
				placeholder="Search customer"
				autocomplete="off"
				:value="display"
				:disabled="disabled"
				@focus="openMenu"
				@click="openMenu"
				@input="onInput"
				@keydown="onKeydown"
				@blur="closeMenu"
			/>
			<button
				v-if="model && !disabled"
				type="button"
				class="sa-customer-icon"
				aria-label="Clear customer"
				title="Clear customer (Walk-in)"
				@mousedown.prevent
				@click="choose('')"
			>
				<v-icon icon="mdi-close" />
			</button>
			<button
				v-if="selected"
				type="button"
				class="sa-customer-icon"
				aria-label="View customer invoices"
				title="View customer invoices"
				@mousedown.prevent
				@click="dialog = 'history'"
			>
				<v-icon icon="mdi-receipt-text-clock-outline" />
			</button>
			<button
				v-if="selected"
				type="button"
				class="sa-customer-icon"
				aria-label="Edit customer"
				title="Edit customer"
				@mousedown.prevent
				@click="openEdit"
			>
				<v-icon icon="mdi-account-edit-outline" />
			</button>
			<button
				type="button"
				class="sa-customer-icon"
				aria-label="Add new customer"
				title="Add new customer"
				:disabled="disabled"
				@mousedown.prevent
				@click="openAdd"
			>
				<v-icon icon="mdi-plus" />
			</button>
		</div>
		<div
			v-if="open && !disabled"
			id="sa-customer-menu"
			class="sa-customer-menu"
			role="listbox"
			aria-label="Customers"
		>
			<button
				type="button"
				class="sa-customer-row"
				:class="{ 'sa-customer-row--active': highlighted === 0 }"
				role="option"
				:aria-selected="!model"
				@mousedown.prevent
				@click="choose('')"
				@mouseenter="highlighted = 0"
			>
				<span>
					{{ walkIn }}
					<small>Walk-in · no khata</small>
				</span>
			</button>
			<button
				v-for="(c, i) in matches"
				:key="c.code"
				type="button"
				class="sa-customer-row"
				:class="{ 'sa-customer-row--active': highlighted === i + 1 }"
				role="option"
				:aria-selected="model === c.code"
				@mousedown.prevent
				@click="choose(c.code)"
				@mouseenter="highlighted = i + 1"
			>
				<span>
					{{ c.name }}
					<small>{{ c.code }}{{ c.phone ? " · " + c.phone : "" }}</small>
				</span>
				<span class="sa-customer-balance">
					<strong :class="{ 'sa-owing': outstanding(c.code) > 0 }">
						{{ money(outstanding(c.code)) }}
					</strong>
					<small>
						udhaar{{ c.creditLimit ? " · limit " + money(Number(c.creditLimit)) : "" }}
					</small>
				</span>
			</button>
			<p v-if="!matches.length" class="sa-help" style="padding: 8px 10px">No matching customer.</p>
			<button
				type="button"
				class="sa-customer-row sa-customer-row--add"
				@mousedown.prevent
				@click="openAdd"
			>
				<span><v-icon icon="mdi-plus" /> Add new customer</span>
			</button>
		</div>

		<div v-if="dialog === 'add' || dialog === 'edit'" class="sa-dialog-backdrop">
			<form
				class="sa-dialog"
				role="dialog"
				aria-modal="true"
				:aria-label="dialog === 'add' ? 'Add new customer' : 'Edit customer'"
				@submit.prevent="saveCustomer"
			>
				<div class="sa-dialog-head">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-account-plus-outline" />{{
							dialog === "add" ? "Add new customer" : "Edit customer"
						}}
					</h3>
					<button type="button" class="sa-panel-close" aria-label="Close" @click="dialog = ''">
						<v-icon icon="mdi-close" />
					</button>
				</div>
				<p v-if="formError" class="sa-alert" role="alert">{{ formError }}</p>
				<label class="sa-field"
					>Customer name<input
						v-model="form.name"
						required
						maxlength="120"
						autocomplete="off"
						placeholder="Customer name"
				/></label>
				<label class="sa-field"
					>Phone<input
						v-model="form.phone"
						maxlength="40"
						inputmode="tel"
						autocomplete="off"
						placeholder="0300 1234567"
				/></label>
				<label class="sa-field"
					>Address (optional)<input
						v-model="form.address"
						maxlength="200"
						autocomplete="off"
						placeholder="Delivery address"
				/></label>
				<div class="sa-btn-row">
					<button class="sa-btn" :disabled="saving">
						<v-icon icon="mdi-content-save-outline" />{{
							dialog === "add" ? "Add customer" : "Save customer"
						}}
					</button>
					<button type="button" class="sa-btn sa-btn--ghost" @click="dialog = ''">Cancel</button>
				</div>
			</form>
		</div>

		<div v-if="dialog === 'history' && selected" class="sa-dialog-backdrop">
			<div class="sa-dialog" role="dialog" aria-modal="true" aria-label="Customer invoices">
				<div class="sa-dialog-head">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-receipt-text-clock-outline" />{{ selected.name }}
					</h3>
					<button type="button" class="sa-panel-close" aria-label="Close" @click="dialog = ''">
						<v-icon icon="mdi-close" />
					</button>
				</div>
				<p class="sa-help" style="margin: 0">
					{{ selected.code }}{{ selected.phone ? " · " + selected.phone : "" }}
					· Outstanding (udhaar)
					<strong :class="{ 'sa-owing': outstanding(selected.code) > 0 }">
						{{ money(outstanding(selected.code)) }}
					</strong>
					<template v-if="selected.creditLimit">
						· Limit {{ money(Number(selected.creditLimit)) }}</template
					>
				</p>
				<div v-if="customerSales.length" class="sa-rows">
					<div v-for="r in customerSales" :key="r.reference" class="sa-row-item">
						<span>
							{{ r.reference }} · {{ r.date }}
							<small>
								{{ r.kind }}{{ r.balance ? " · balance " + money(r.balance) : "" }}
							</small>
						</span>
						<strong>{{ money(r.total) }}</strong>
					</div>
				</div>
				<p v-else class="sa-help">No invoices yet for this customer.</p>
				<div class="sa-btn-row">
					<button type="button" class="sa-btn sa-btn--ghost" @click="dialog = ''">Close</button>
				</div>
			</div>
		</div>
	</div>
</template>
