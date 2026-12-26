<script setup lang="ts">
import SyncStatus from "./SyncStatus.vue";
import RegisterClosing from "./RegisterClosing.vue";
import type { RegisterProfile } from "./terminalHost";
import PosCatalog from "./PosCatalog.vue";
import CashSale from "./CashSale.vue";
import { ref, onMounted, onUnmounted, computed } from "vue";
import type { TerminalHost, TerminalSummary, Prepared, Locked, TerminalAction } from "./terminalHost";

const emit = defineEmits<{ standalone: [] }>();
const props = defineProps<{ host: TerminalHost }>();
const activate = ref(false),
	releaseConfirmed = ref(false);
const site = ref(""),
	pin = ref(""),
	cashier = ref("");
const locked = ref<Locked>({ prepared: false, cashiers: [] });
const profile = ref<TerminalSummary>();
const choices = ref<RegisterProfile[]>([]);
const selected = ref("");
const opening = computed(() => choices.value.find((row) => row.name === selected.value));
const balances = ref<Record<string, number>>({});
const closing = ref(false);
function resetBalances() {
	balances.value = Object.fromEntries((opening.value?.modes || []).map((mode) => [mode, 0]));
}
const info = ref<Prepared>();
const running = ref(""),
	progress = ref(""),
	error = ref("");
const notice = ref("");
const summary = computed(() => info.value || profile.value);
let timer: ReturnType<typeof setTimeout>;
let unsubscribe: () => void;
let epoch = 0;
function clearView() {
	epoch++;
	choices.value = [];
	closing.value = false;
	clearTimeout(timer);
	profile.value = info.value = undefined;

	pin.value = "";
}
async function request<T>(action: TerminalAction, data?: unknown) {
	const { error: failure, value } = await props.host.request(action, data);
	if (failure || !value) throw Error(failure || "No terminal response.");
	return value as T;
}
async function run(action: TerminalAction) {
	if (running.value && action !== "lock") return;
	if (action === "lock" || action === "login") {
		clearView();
		notice.value = "";
	}
	const ticket = epoch;
	running.value = action;
	error.value = progress.value = notice.value = "";
	try {
		if (action === "release") {
			const independent = profile.value?.register;
			const response = await request<{ backup: { bytes: number } }>("release");
			clearView();
			activate.value = releaseConfirmed.value = false;
			notice.value = independent
				? "Register finished. Web billing remains available."
				: "Windows billing disabled. Backup verified (" +
					response.backup.bytes +
					" bytes). Resume the web till in Safe Refresh.";
		} else if (action === "status" || action === "lock") {
			const result = await request<Locked>(action);
			if (ticket !== epoch) return;
			locked.value = result;
			cashier.value = result.cashiers[0]?.user || "";
		} else if (action === "login" || action === "openRegister") {
			activate.value = releaseConfirmed.value = false;
			const result = await request<TerminalSummary | { profiles: RegisterProfile[]; recovered?: boolean }>(
				action,
				action === "login"
					? site.value.trim()
					: { profile: selected.value, balances: { ...balances.value } },
			);
			if (ticket !== epoch) return;
			if ("profiles" in result) {
				if (result.recovered)
					notice.value = "Previous register backed up. Enter opening balances for a new shift.";
				choices.value = result.profiles;
				selected.value = result.profiles[0]?.name || "";
				resetBalances();
				return;
			}
			choices.value = [];
			if (ticket === epoch) {
				profile.value = result;
				activate.value = !!result.independent && result.mode !== "releasing";
				if (result.recover && activate.value) {
					running.value = "";
					await run("prepare");
				}
			}
		} else {
			const credentials =
				action === "unlock"
					? { user: cashier.value, pin: pin.value }
					: {
							activate: activate.value && !info.value,
							direct: activate.value && !info.value,
							hybrid: true,
						};
			pin.value = "";
			const result = await request<
				Prepared | (Locked & { locked: true; counts: Record<string, number> })
			>(action, credentials);
			if (ticket !== epoch) return;
			if ("locked" in result) {
				clearView();
				locked.value = result;
				cashier.value = result.cashiers[0]?.user || "";
				const totals = Object.entries({
					items: "Items",
					customers: "Customers",
					prices: "Prices",
					stock: "Stock",
				})
					.map(([id, title]) => title + " " + result.counts[id])
					.join(" · ");
				notice.value =
					"Profile saved. " +
					totals +
					". Terminal locked. " +
					(cashier.value
						? "Unlock with your prepared cashier PIN."
						: "Unlock the cashier in ERPNext and prepare again.");
				return;
			}
			info.value = result;
			clearTimeout(timer);
			timer = setTimeout(() => void run("lock"), Math.max(0, result.expires - Date.now()));
		}
	} catch (err) {
		if (ticket !== epoch) return;
		error.value = err instanceof Error ? err.message : "Terminal unavailable.";
		if (action === "prepare") {
			clearView();
			try {
				locked.value = await request<Locked>("lock");
				cashier.value = locked.value.cashiers[0]?.user || "";
			} catch {
				error.value += " Restart the app before retrying.";
			}
		}
	} finally {
		if (ticket === epoch || (!profile.value && !info.value)) running.value = "";
	}
}
onMounted(() => {
	unsubscribe = props.host.onProgress((event) => {
		progress.value = event.resource + " · " + event.count.toLocaleString() + " records";
	});
	void run("status");
});
onUnmounted(() => {
	clearTimeout(timer);
	unsubscribe?.();
});
</script>

<template>
	<CashSale v-if="info?.billing" :host="host" :info="info" @lock="run('lock')" />
	<div v-else class="terminal">
		<SyncStatus v-if="locked.prepared" :host="host" />
		<p>Cash sales are saved locally. Enable automatic sync to post them to ERPNext.</p>
		<p v-if="error" role="alert">{{ error }}</p>
		<p v-if="notice" role="status">{{ notice }}</p>
		<template v-if="choices.length">
			<h2>Open device shift</h2>
			<p>
				This register has its own ERPNext opening. Enter the starting balances in
				{{ opening?.currency }}.
			</p>
			<form @submit.prevent="run('openRegister')">
				<label
					>POS Profile<select
						v-model="selected"
						:disabled="!!running"
						@change="resetBalances"
					>
						<option v-for="row in choices" :key="row.name" :value="row.name">
							{{ row.name }} · {{ row.company }}
						</option>
					</select></label
				>
				<label v-for="mode in opening?.modes" :key="mode"
					>{{ mode }}
					<input
						v-model.number="balances[mode]"
						:disabled="!!running"
						type="number"
						min="0"
						step="any"
						required
					/>
				</label>
				<button :disabled="!!running || !opening?.modes.length">Open device shift</button>
				<button type="button" class="outline" :disabled="!!running" @click="run('lock')">
					Cancel
				</button>
			</form>
		</template>
		<template v-else-if="!summary">
			<div v-if="host.standalone" class="choice">
				<div><strong>Standalone POS</strong><p>Local company and staff · No server required</p></div>
				<button type="button" :disabled="!!running" @click="emit('standalone')">Use standalone POS</button>
			</div>
			<h2>ERPNext</h2>
			<form @submit.prevent="run('login')">
				<label
					>ERPNext site<input
						v-model="site"
						type="url"
						placeholder="https://your-site.example"
						required
						:disabled="!!running"
				/></label>
				<button :disabled="!!running">
					{{ running === "login" ? "Signing in…" : "Sign in to ERPNext" }}
				</button>
			</form>
			<p>Sign in with an authorized POS account. Choose a profile or resume your device shift.</p>
			<form v-if="locked.cashiers.length" @submit.prevent="run('unlock')">
				<label
					>Offline cashier<select v-model="cashier" :disabled="!!running">
						<option v-for="entry in locked.cashiers" :key="entry.user" :value="entry.user">
							{{ entry.name }}
						</option>
					</select></label
				>
				<label
					>Cashier PIN<input
						v-model="pin"
						type="password"
						inputmode="numeric"
						autocomplete="off"
						maxlength="8"
						required
						:disabled="!!running"
				/></label>
				<button :disabled="!!running">Unlock offline</button>
			</form>
			<p v-else-if="locked.prepared">
				No valid offline cashier access. Sign in and prepare again.
			</p>
		</template>
		<template v-else>
			<h2>{{ summary.name }} · {{ summary.company }}</h2>
			<p>{{ summary.site }} · {{ summary.user }}</p>
			<p>
				{{ summary.opening }} · {{ summary.warehouse }} · {{ summary.priceList }} ·
				{{ summary.currency }}
			</p>
			<section v-if="profile && !info">
				<p>
					Device-wide pending invoices {{ profile.pending }} · Saved carts
					{{ profile.drafts }} · Mode {{ profile.mode }}
				</p>
				<p v-if="profile.dedicated">
					Independent device shift · {{ profile.opening }}. Other tills can close separately.
				</p>
				<p v-else-if="profile.independent">
					Independent register
					{{
						profile.mode === "web"
							? "· Created during preparation"
							: profile.register || "· Upgrade during preparation"
					}}. Web billing stays available. Finish this register before closing the ERPNext
					opening.
				</p>
				<label
					v-else-if="
						['web', 'arming'].includes(profile.mode || '') &&
						!profile.pending &&
						!profile.drafts
					"
				>
					<input type="checkbox" v-model="activate" :disabled="!!running" /> Activate Windows
					billing directly. I closed all web tills for this opening and verified there are no
					unsynced sales, carts or exchanges. If unsure, run Safe Refresh on the original till
					first.
				</label>
				<template v-if="profile.dedicated && profile.register">
					<button :disabled="!!running" @click="closing = true">Close device shift</button>
					<RegisterClosing
						v-if="closing"
						:host="host"
						:register="profile.register"
						@cancel="closing = false"
						@closed="run('lock')"
					/>
				</template>
				<template v-else-if="profile.mode !== 'web'">
					<label
						><input type="checkbox" v-model="releaseConfirmed" :disabled="!!running" />
						{{
							profile.register
								? "Finish this device register after syncing all work"
								: "Stop Windows billing and return this opening to the web till"
						}}</label
					>
					<button
						:disabled="
							!!running || !releaseConfirmed || !!profile.pending || !!profile.drafts
						"
						@click="run('release')"
					>
						{{ profile.register ? "Finish register" : "Release opening" }}
					</button>
				</template>
			</section>
			<div class="actions">
				<button
					v-if="profile"
					:disabled="!!running || profile.mode === 'releasing'"
					@click="run('prepare')"
				>
					{{ info ? "Refresh data" : "Prepare this profile" }}
				</button>
				<button class="outline" :disabled="!!running" @click="run('lock')">
					Lock terminal
				</button>
			</div>
			<p v-if="running === 'prepare'" role="status">
				Syncing {{ progress || "profile…" }} Keep the app open.
			</p>
			<template v-if="info">
				<p>Lock and unlock with your offline cashier PIN to start billing.</p>
				<p>Saved {{ new Date(info.prepared).toLocaleString() }} · {{ info.cashier }}</p>
				<p v-if="!info.offlineUsers">
					No offline PIN access issued. Set up a cashier PIN in ERPNext before preparing
					again.
				</p>
				<p v-if="info.stale" role="alert">
					Cached data is stale. Refresh online before relying on these values.
				</p>
				<PosCatalog :key="info.prepared" :info="info" :host="host" @lock="run('lock')" />
			</template>
		</template>
	</div>
</template>

<style scoped>
.choice {display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:18px; margin:18px 0; background:#149e8514; border:1px solid #149e8566; border-radius:14px}
.choice p {margin:4px 0; font-size:14px}
.terminal .catalog {
	height: 60dvh;
	margin-top: 16px;
}
input[type="checkbox"] {
	display: inline-block;
	width: auto;
}

.terminal {
	margin: 12px 0 20px;
	overflow-wrap: anywhere;
}
h2 {
	margin-top: 18px;
	font-size: 21px;
}
p {
	font-size: 14px;
	line-height: 1.6;
	opacity: 0.85;
}
form,
.actions {
	margin: 18px 0 12px;
	display: flex;
	gap: 10px;
	align-items: end;
	flex-wrap: wrap;
}
label {
	flex: 1 1 155px;
	font-size: 14px;
	font-weight: 700;
}
input,
select {
	display: block;
	width: 100%;
	font-weight: 400;
	border: 1px solid #829595;
	padding: 10px;
	border-radius: 7px;
	margin-top: 5px;
	color: inherit;
}
select {
	appearance: auto;
}
button {
	border-radius: 7px;
	font-weight: 700;
	padding: 11px 16px;
	background: #10624f;
	color: white;
	font-size: 14px;
}
button.outline {
	color: inherit;
	background: transparent;
	border: 1px solid #829595;
}
button:disabled {
	opacity: 0.6;
	cursor: wait;
}
[role="alert"] {
	padding: 12px;
	background: #ffe9d9;
	color: #692d13;
	margin-top: 12px;
	border-radius: 8px;
}
</style>
