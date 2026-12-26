<script setup lang="ts">
import { ref, onMounted, onUnmounted } from "vue";
import type { TerminalHost } from "./terminalHost";
const props = defineProps<{ host: TerminalHost; settings: Record<string, any> }>();
const audit = ref<any>();
const trial = ref<any>(),
	start = ref(""),
	end = ref("");
const background = ref(false),
	worker = ref<any>();
const automatic = ref(false),
	pull = ref(false),
	repeat = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;
let approved = "";
const signature = () =>
	JSON.stringify([
		site.value,
		profile.value,
		cash.value,
		bank.value,
		customer.value,
		automatic.value,
		pull.value,
		repeat.value,
		background.value,
	]);

const site = ref(""),
	profile = ref(""),
	target = ref<any>(),
	saved = ref<any>(),
	cash = ref(""),
	bank = ref(""),
	customer = ref(""),
	error = ref(""),
	busy = ref(false),
	revision = ref(0);
async function run(op: string) {
	if (busy.value) return;
	if (["erpInspect", "erpPush", "erpTrial"].includes(op)) trial.value = null;
	if (["erpPush", "erpAudit", "erpInspect"].includes(op)) audit.value = null;
	error.value = "";
	busy.value = true;
	try {
		const result = await props.host.standalone!({
			op: op === "erpRefresh" ? "erpStatus" : op,
			start: start.value,
			end: end.value,
			automatic: automatic.value,
			background: background.value,
			pull: pull.value,
			site: site.value,
			profile: profile.value,
			cash: cash.value,
			bank: bank.value,
			customer: customer.value,
		});
		if (!result.value || result.error) throw Error(result.error || "ERPNext unavailable.");
		const data = result.value as any;
		if (op === "erpTrial") {
			trial.value = data;
			return;
		}
		if (op === "erpAudit") {
			audit.value = data;
			return;
		}
		if (op === "erpRetry") {
			worker.value.state = "queued";
			return;
		}
		if (op === "erpDisable") {
			background.value = false;
			worker.value = data;
			approved = "";
			return;
		}
		if (op === "erpStatus" || op === "erpRefresh") {
			worker.value = data.background;
			if (op === "erpStatus") {
				background.value = !!data.background?.enabled;
				if (background.value) {
					automatic.value = data.saved?.automatic === true;
					pull.value = data.saved?.pull ?? data.saved?.pulled != null;
				}
			}

			saved.value = data.saved;
			revision.value = data.revision;
			if (op === "erpRefresh") return;
			site.value = data.saved?.site || "";
			profile.value = data.saved?.target.profile || "";
		} else if (op === "erpInspect") {
			target.value = data.target;
			site.value = data.site;
			cash.value = data.previous?.cash || props.settings.cash;
			bank.value = data.previous?.bank || props.settings.bank;
			customer.value = data.previous?.customer || data.target.customer || props.settings.customer;
		} else {
			worker.value = { enabled: background.value, state: background.value ? "waiting" : "off" };
			approved = signature();
			saved.value = data;
			revision.value = data.revision;
		}
	} catch (e) {
		approved = "";
		error.value = (e as Error).message;
	} finally {
		busy.value = false;
	}
}
onMounted(() => {
	void run("erpStatus");
	timer = setInterval(() => {
		if (worker.value?.enabled && !busy.value && !error.value) void run("erpRefresh");
		else if (repeat.value && approved === signature() && !busy.value && navigator.onLine)
			void run("erpPush");
	}, 60000);
});
onUnmounted(() => clearInterval(timer));
</script>
<template>
	<fieldset :disabled="busy">
		<h2>ERPNext connection</h2>
		<div v-if="worker?.enabled">
			<p>
				Background sync · {{ worker.state }}
				<span v-if="worker.lastSuccess"> · {{ new Date(worker.lastSuccess).toLocaleString() }}</span>
			</p>
			<p v-if="worker.state === 'expired'">Session expired. Sign in again and run sync.</p>
			<p v-if="worker.state === 'review'">Check the saved mapping and pending ERPNext records.</p>
			<p v-if="worker.state === 'retrying'">Connection or sync failed. Retrying automatically.</p>
			<button @click="run('erpRetry')">Sync now</button>
			<button @click="run('erpRefresh')">Refresh status</button>
			<button @click="run('erpDisable')">Stop background sync and forget its session</button>
		</div>
		<details v-if="worker?.history?.length">
			<summary>Background sync history</summary>
			<p v-for="(row, i) in worker.history" :key="i">
				{{ new Date(row.checked).toLocaleString() }} · {{ row.state }} · {{ row.uploaded }} uploaded ·
				{{ row.downloaded }} downloaded
			</p>
		</details>
		<p>Records go to POS Standalone Record. Leave posting off for staging only.</p>
		<p v-if="saved">
			{{ saved.complete ? "Last upload" : "Incomplete" }} · {{ saved.accepted }} / {{ saved.total }} ·
			{{ saved.target.company }}
			<span v-if="saved.at"
				>{{ new Date(saved.at).toLocaleString() }} · {{ saved.counts.created }} new ·
				{{ saved.counts.updated }} updated · {{ saved.counts.unchanged }} unchanged</span
			>
		</p>
		<p v-if="saved?.complete && saved.revision !== revision">Register changes pending</p>
		<p v-if="saved?.posted">
			{{ Object.keys(saved.posted).length }} submitted · {{ saved.error || "No posting errors" }}
		</p>
		<p v-if="saved?.pulled != null">{{ saved.pulled }} local changes from ERPNext</p>
		<p v-if="error" role="alert">{{ error }}</p>
		<form @submit.prevent="run('erpInspect')">
			<label
				>ERPNext site<input
					v-model.trim="site"
					required
					type="url"
					:readonly="!!target || !!saved"
					placeholder="https://erp.example.com"
			/></label>
			<label
				>POS Profile<input v-model.trim="profile" required :readonly="!!target || !!saved"
			/></label>
			<button>Sign in and check profile</button>
		</form>
		<section v-if="target && saved">
			<form @submit.prevent="run('erpTrial')" @input="trial = null">
				<h3>Company trial balance · {{ target.company }}</h3>
				<label>From<input required type="date" v-model="start" /></label>
				<label>Through<input required type="date" v-model="end" :min="start" /></label>
				<button>Verify all finance books</button>
			</form>
			<div v-if="trial" class="ledger">
				<p role="status">
					{{
						!trial.accounts.length
							? "No ledger entries"
							: trial.balanced
								? "Balanced"
								: "Review differences"
					}}
					· {{ trial.currency }} · {{ trial.start }} — {{ trial.end }}
				</p>
				<p v-for="issue in trial.issues" :key="issue.kind + issue.document">
					{{ issue.kind }} · {{ issue.document }} · {{ issue.difference }}
				</p>
				<p v-if="trial.more">Showing the first 50 unbalanced vouchers.</p>
				<table>
					<thead>
						<tr>
							<th>Account</th>
							<th
								v-for="title in [
									'Opening Dr',
									'Opening Cr',
									'Period Dr',
									'Period Cr',
									'Closing Dr',
									'Closing Cr',
								]"
								:key="title"
							>
								{{ title }}
							</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<th>Total</th>
							<td v-for="(amount, i) in trial.totals" :key="i">{{ amount }}</td>
						</tr>
						<tr v-for="row in trial.accounts" :key="row.account">
							<th>{{ row.account }}</th>
							<td v-for="(amount, i) in row.amounts" :key="i">{{ amount }}</td>
						</tr>
					</tbody>
				</table>
			</div>
			<button @click="run('erpAudit')">Reconcile accounting</button>
			<template v-if="audit">
				<p>
					{{ new Date(audit.at).toLocaleString() }} · {{ audit.matched }} /
					{{ audit.checked }} local documents matched
					<span v-if="audit.checked">
						·
						{{
							audit.ledger
								? "Voucher and GL checks"
								: "Documents only · update ERPNext server app for GL checks"
						}}
					</span>
				</p>
				<p v-if="audit.stockAudit">Includes local opening stock and adjustments.</p>
				<p v-else>Stock movements excluded. Update the server app for stock checks.</p>
				<p v-for="(issue, i) in audit.issues" :key="i">
					{{ issue.kind }} · {{ issue.supplier }} {{ issue.reference }} · {{ issue.document }} ·
					{{ issue.status }}
				</p>
			</template>
		</section>
		<form v-if="target" @submit.prevent="run('erpPush')">
			<h3>{{ site }} · {{ target.profile }}</h3>
			<p v-for="key in ['company', 'warehouse', 'priceList', 'currency']" :key="key">
				{{ settings[key] }} → {{ target[key] }}
			</p>
			<label
				>{{ settings.customer }} → ERPNext customer ID<input v-model.trim="customer" required
			/></label>
			<label
				>{{ settings.cash }} → Payment method<select v-model="cash" required>
					<option v-for="name in target.payments" :key="name">{{ name }}</option>
				</select></label
			>
			<label v-if="settings.bank"
				>{{ settings.bank }} → Payment method<select v-model="bank" required>
					<option v-for="name in target.payments" :key="name">{{ name }}</option>
				</select></label
			>
			<p>
				Send all saved business records and staff names and roles. PINs and login credentials stay
				local. The first upload binds this store to this site and profile.
			</p>
			<label
				><input type="checkbox" v-model="automatic" /> Submit all unposted invoices, stock and
				expenses, including historical entries</label
			>
			<p v-if="automatic">
				This changes ERPNext stock and accounts. Link masters and check existing history first.
				Expense accounts must use their full ERPNext names.
			</p>
			<label
				><input type="checkbox" v-model="pull" /> Apply ERPNext changes to linked names, disabled
				status and standard prices. With submission enabled, use ERPNext warehouse quantities after
				posting.</label
			>
			<label
				><input type="checkbox" v-model="repeat" :disabled="background" /> Repeat every minute while
				this panel is open after a successful sync</label
			>
			<label
				><input type="checkbox" v-model="background" @change="repeat = false" /> Keep syncing in the
				Windows tray after locking or closing the window</label
			>
			<p v-if="background">
				After a successful sync, Windows saves this ERPNext session and keeps applying the selected
				upload, posting and download options until you stop it or the login expires. Exit POS stops
				work until restart.
			</p>
			<button>{{ automatic ? "Sync and submit" : "Sync standalone records" }}</button>
		</form>
		<p v-if="busy" role="status">Working…</p>
	</fieldset>
</template>
<style scoped>
.ledger {
	overflow: auto;
	max-height: 55vh;
	min-width: 0;
}
section {
	min-width: 0;
}
td,
th {
	padding: 6px;
	white-space: nowrap;
	text-align: right;
	font-variant-numeric: tabular-nums;
}
th:first-child {
	text-align: left;
}
thead {
	position: sticky;
	top: 0;
	background: #183431;
	color: white;
}
fieldset,
form,
label {
	display: grid;
	gap: 10px;
	min-width: 0;
}
fieldset {
	border: 0;
	padding: 0;
}
input,
button,
select {
	color: white;
	background: #183431;
	padding: 10px;
	border: 1px solid #779f92;
	border-radius: 8px;
	font: inherit;
	min-width: 0;
}
button {
	cursor: pointer;
	background: #096a5d;
}
</style>
