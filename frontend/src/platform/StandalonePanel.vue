<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import LocalERP from "./LocalERP.vue";
import LocalDrawer from "./LocalDrawer.vue";
import LocalBilling from "./LocalBilling.vue";
import RegisterBook from "./RegisterBook.vue";
import type { TerminalHost } from "./terminalHost";

const props = defineProps<{ host: TerminalHost }>();
const emit = defineEmits<{ erp: [] }>();
interface Staff {
	id: string;
	name: string;
	enabled: boolean;
	role: "admin" | "cashier";
}
const config = ref({
	company: "",
	warehouse: "Main Store",
	priceList: "Retail",
	currency: "PKR",
	precision: 2,
	customer: "Walk-In",
	cash: "Cash",
	bank: "",
	timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
	allowNegativeStock: false,
});
type View = {
	configured: boolean;
	account?: Staff;
	users: Staff[];
	settings?: typeof config.value;
};
const state = ref<View>();
const selected = ref(""),
	name = ref(""),
	pin = ref(""),
	repeat = ref("");
const busy = ref(false),
	error = ref(""),
	notice = ref("");
const page = ref<"overview" | "billing" | "shift" | "ERPNext" | "records" | "staff" | "settings">(
	"overview",
);
const password = ref(""),
	confirmation = ref("");
const reset = ref<Staff>();
const account = computed(() => state.value?.account);
const admin = computed(() => account.value?.role === "admin");
function navigate(next: typeof page.value) {
	page.value = next;
	if (state.value?.settings) config.value = { ...state.value.settings };
	password.value = confirmation.value = "";
	reset.value = undefined;
	pin.value = repeat.value = name.value = notice.value = error.value = "";
}
async function send(op: string, fields: Record<string, unknown> = {}): Promise<void> {
	if (busy.value) return;
	error.value = notice.value = "";
	if (["setup", "add", "reset"].includes(op) && pin.value !== repeat.value) {
		error.value = "PINs do not match.";
		return;
	}
	busy.value = true;
	try {
		if (op === "lock") state.value = undefined;
		const result = await props.host.standalone!({ op, ...fields });
		if (result.error || !result.value) throw Error(result.error || "No local response.");
		if ((result.value as { cancelled?: boolean }).cancelled) {
			notice.value = "Cancelled.";
			return;
		}
		if (op === "importPortable") {
			busy.value = false;
			await send("status");
			notice.value = "Restored. Unlock with your original staff PIN.";
			return;
		}
		if (op === "backup" || op === "exportPortable") {
			const copy = result.value as { path: string; bytes: number };
			notice.value = "Verified backup (" + copy.bytes + " bytes) · " + copy.path;
			return;
		}
		if (op === "lock") {
			navigate("overview");
			busy.value = false;
			return await send("status");
		}
		state.value = result.value as View;
		selected.value = state.value.users[0]?.id || "";
		navigate(["add", "enable", "reset"].includes(op) ? "staff" : "overview");
		if (["settings", "add", "enable", "reset"].includes(op)) notice.value = "Saved on this device.";
	} catch (e) {
		error.value = e instanceof Error ? e.message : "Could not open local storage.";
	} finally {
		busy.value = false;
		password.value = confirmation.value = "";
		pin.value = repeat.value = "";
	}
}
onMounted(() => void send("status"));
</script>
<template>
	<div class="workspace">
		<div class="row">
			<div>
				<small>{{ account ? account.name + " · " + account.role : "LOCAL WORKSPACE" }}</small>
				<h1>
					{{
						state?.settings?.company ||
						(state?.configured ? "Unlock standalone POS" : "Set up your store")
					}}
				</h1>
			</div>
			<button v-if="account" class="outline" :disabled="busy" @click="send('lock')">
				Lock workspace
			</button>
			<button v-else class="outline" :disabled="busy" @click="emit('erp')">
				Switch to ERPNext
			</button>
		</div>
		<p v-if="!account">
			Company data stays on this device. Switching workspaces does not import or upload records.
		</p>
		<p v-if="error" role="alert">{{ error }}</p>
		<p v-if="notice" role="status">{{ notice }}</p>
		<fieldset :disabled="busy">
			<details v-if="state && (!state.configured || (admin && page === 'overview'))">
				<summary>
					{{ state.configured ? "Create portable backup" : "Restore portable backup" }}
				</summary>
				<p>
					{{
						state.configured
							? "Save the file outside this PC before reinstalling Windows. Keep the password separately. It cannot be reset."
							: "Choose a .posabackup file created before the move. Local .backup files require the original Windows profile."
					}}
				</p>
				<form
					@submit.prevent="
						send(state.configured ? 'exportPortable' : 'importPortable', { password })
					"
				>
					<label
						>Recovery password<input
							v-model="password"
							type="password"
							autocomplete="off"
							required
							minlength="12"
							maxlength="256"
					/></label>
					<label v-if="state.configured"
						>Repeat recovery password<input
							v-model="confirmation"
							type="password"
							autocomplete="off"
							required
							maxlength="256"
					/></label>
					<button :disabled="state.configured && password !== confirmation">
						{{ state.configured ? "Choose backup folder" : "Choose backup file" }}
					</button>
				</form>
			</details>
			<template v-if="!state">
				<p v-if="busy">Checking workspace…</p>
				<button v-else @click="send('lock')">Retry</button>
			</template>
			<form
				v-else-if="state.configured && !account"
				@submit.prevent="send('unlock', { id: selected, pin })"
			>
				<label
					>Local user<select v-model="selected" required>
						<option v-for="u in state.users" :key="u.id" :value="u.id">
							{{ u.name }} · {{ u.role }}
						</option>
					</select></label
				>
				<label
					>Local PIN<input
						v-model="pin"
						type="password"
						inputmode="numeric"
						pattern="[0-9]{6,12}"
						required
						maxlength="12"
						autocomplete="off"
				/></label>
				<button>Unlock workspace</button>
			</form>
			<template v-else>
				<nav v-if="account">
					<button :class="{ outline: page !== 'billing' }" @click="navigate('billing')">
						Billing</button
					><template v-if="admin">
						<button
							v-for="tab in [
								'overview',
								'shift',
								'records',
								'ERPNext',
								'settings',
								'staff',
							] as const"
							:key="tab"
							:class="{ outline: page !== tab }"
							@click="navigate(tab)"
						>
							{{ tab }}
						</button>
					</template>
				</nav>
				<form
					v-if="!state.configured || (admin && page === 'settings')"
					@submit.prevent="
						send(state.configured ? 'settings' : 'setup', {
							settings: { ...config },
							name,
							pin,
						})
					"
				>
					<h2>Store settings</h2>
					<div class="grid">
						<label
							>Company name<input
								v-model.trim="config.company"
								required
								maxlength="80"
								placeholder="Your business"
						/></label>
						<label
							>Warehouse<input v-model.trim="config.warehouse" required maxlength="80"
						/></label>
						<label
							>Currency code<input
								v-model.trim="config.currency"
								required
								pattern="[A-Za-z]{3}"
								maxlength="3"
						/></label>
						<label
							>Decimal places<input
								v-model.number="config.precision"
								required
								type="number"
								min="0"
								max="4"
						/></label>
						<label
							>Price list<input v-model.trim="config.priceList" required maxlength="80"
						/></label>
						<label
							>Default customer<input
								v-model.trim="config.customer"
								required
								maxlength="80"
						/></label>
						<label
							>Cash method<input v-model.trim="config.cash" required maxlength="80"
						/></label>
						<label
							>Bank method (optional)<input
								v-model.trim="config.bank"
								maxlength="80"
								placeholder="Online transfer"
						/></label>
						<label
							>Time zone<input v-model.trim="config.timezone" required maxlength="80"
						/></label>
						<label class="check"
							><input v-model="config.allowNegativeStock" type="checkbox" /> Allow negative
							stock</label
						>
					</div>
					<template v-if="!state.configured">
						<h2>Administrator</h2>
						<label>Admin name<input v-model.trim="name" required maxlength="80" /></label>
						<div class="grid">
							<label
								>Admin PIN (6–12 digits)<input
									type="password"
									v-model="pin"
									inputmode="numeric"
									required
									pattern="[0-9]{6,12}"
									maxlength="12"
									autocomplete="new-password"
							/></label>
							<label
								>Confirm PIN<input
									type="password"
									v-model="repeat"
									inputmode="numeric"
									required
									maxlength="12"
									autocomplete="new-password"
							/></label>
						</div>
						<p>Keep your admin PIN safe. There is no online reset.</p>
					</template>
					<button>
						{{ state.configured ? "Save settings" : "Create local company" }}
					</button>
				</form>
				<template v-else-if="admin && page === 'staff'">
					<div class="row person" v-for="u in state.users" :key="u.id">
						<div>
							<strong>{{ u.name }}</strong
							><small>{{ u.role }} {{ u.enabled ? "" : " · Disabled" }}</small>
						</div>
						<div class="row">
							<button
								class="outline"
								@click="
									navigate('staff');
									reset = u;
								"
							>
								Change PIN
							</button>
							<button
								v-if="u.role === 'cashier'"
								class="outline"
								@click="send('enable', { id: u.id, enabled: !u.enabled })"
							>
								{{ u.enabled ? "Disable" : "Enable" }}
							</button>
						</div>
					</div>
					<form @submit.prevent="send(reset ? 'reset' : 'add', { id: reset?.id, name, pin })">
						<h2>{{ reset ? "Change PIN for " + reset.name : "New cashier" }}</h2>
						<label v-if="!reset"
							>Cashier name<input v-model.trim="name" maxlength="80" required
						/></label>
						<div class="grid">
							<label
								>New PIN (6–12 digits)<input
									type="password"
									v-model="pin"
									inputmode="numeric"
									required
									pattern="[0-9]{6,12}"
									maxlength="12"
									autocomplete="new-password"
							/></label>
							<label
								>Confirm PIN<input
									type="password"
									v-model="repeat"
									inputmode="numeric"
									required
									maxlength="12"
									autocomplete="new-password"
							/></label>
						</div>
						<div class="row">
							<button>{{ reset ? "Save PIN" : "Add cashier" }}</button
							><button
								v-if="reset"
								type="button"
								class="outline"
								@click="navigate('staff')"
							>
								Cancel
							</button>
						</div>
					</form>
				</template>
				<LocalERP
					v-else-if="admin && page === 'ERPNext' && state.settings"
					:settings="state.settings"
					:host="host"
				/>
				<LocalDrawer
					v-else-if="admin && page === 'shift' && state.settings"
					:settings="state.settings"
					:host="host"
				/>
				<LocalBilling
					:admin="admin"
					v-else-if="page === 'billing' && state.settings"
					:host="host"
					:settings="state.settings"
				/>
				<RegisterBook
					v-else-if="admin && page === 'records' && state.settings"
					:host="host"
					:settings="state.settings"
				/>
				<template v-else-if="state.settings">
					<div class="grid">
						<div
							class="tile"
							v-for="(value, key) in {
								Warehouse: config.warehouse,
								Currency: config.currency,
								'Price list': config.priceList,
								Payments: [config.cash, config.bank].filter(Boolean).join(' · '),
							}"
							:key="key"
						>
							<small>{{ key }}</small
							><strong>{{ value }}</strong>
						</div>
					</div>
					<button v-if="admin" @click="send('backup')">Back up standalone data</button>
					<small v-if="admin"
						>Encrypted copy on this PC. Keep this Windows profile for recovery.</small
					>
					<p role="status">Open Billing to start a local sale.</p>
				</template>
			</template>
		</fieldset>
	</div>
</template>
<style scoped>
.workspace {
	display: grid;
	gap: 16px;
	overflow-wrap: anywhere;
}
fieldset,
form {
	border: 0;
	min-width: 0;
	display: grid;
	gap: 16px;
}
nav,
.row,
.check {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 10px;
}
.row {
	justify-content: space-between;
}
nav {
	margin-bottom: 16px;
}
nav button {
	text-transform: capitalize;
}
.grid {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
	gap: 14px;
}
h1 {
	font-size: 26px;
	letter-spacing: -0.6px;
}
h2 {
	font-size: 17px;
}
p,
small {
	font-size: 14px;
	opacity: 0.86;
}
small {
	display: block;
	letter-spacing: 0.04em;
}
label {
	display: grid;
	gap: 6px;
	min-width: 0;
	font-size: 14px;
}
input:not([type="checkbox"]),
select,
button {
	padding: 10px 14px;
	min-height: 44px;
	border-radius: 10px;
	border: 1px solid #83949b77;
	color: inherit;
	min-width: 0;
}
input,
select {
	background: rgb(var(--v-theme-surface));
}
input[type="checkbox"] {
	width: 19px;
	height: 19px;
	accent-color: #078271;
}
button {
	background: #086858;
	color: #fff;
	font-weight: 700;
	cursor: pointer;
}
button.outline {
	background: transparent;
	color: inherit;
}
button:hover {
	filter: brightness(1.18);
}
button:disabled {
	opacity: 0.55;
}
.tile,
[role] {
	padding: 16px;
	background: #14897614;
	border-radius: 12px;
}
.tile strong {
	display: block;
	font-size: 19px;
	margin-top: 6px;
}
.person {
	padding: 12px 0;
	border-bottom: 1px solid #83949b44;
}
[role="alert"] {
	background: #cf624726;
}
</style>
