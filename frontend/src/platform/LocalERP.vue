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
	<fieldset :disabled="busy" class="sa-form">
		<section class="sa-card">
			<div class="sa-card-head">
				<div>
					<h2 class="sa-section-title"><v-icon icon="mdi-sync" />ERPNext connection</h2>
					<p class="sa-help" style="margin-top: 6px">
						Records go to POS Standalone Record. Leave posting off for staging only.
					</p>
				</div>
				<span v-if="worker?.enabled" class="sa-chip sa-chip--ok">
					<v-icon icon="mdi-sync" />Background sync · {{ worker.state }}
				</span>
				<span v-else class="sa-chip"><v-icon icon="mdi-link-variant" />Optional</span>
			</div>

			<template v-if="worker?.enabled">
				<p class="sa-help">
					Background sync · {{ worker.state }}
					<span v-if="worker.lastSuccess">
						· {{ new Date(worker.lastSuccess).toLocaleString() }}</span
					>
				</p>
				<p v-if="worker.state === 'expired'" class="sa-alert" role="alert">
					Session expired. Sign in again and run sync.
				</p>
				<p v-if="worker.state === 'review'" class="sa-alert" role="alert">
					Check the saved mapping and pending ERPNext records.
				</p>
				<p v-if="worker.state === 'retrying'" class="sa-help">
					Connection or sync failed. Retrying automatically.
				</p>
				<div class="sa-btn-row">
					<button class="sa-btn" @click="run('erpRetry')">
						<v-icon icon="mdi-sync" />Sync now
					</button>
					<button class="sa-btn sa-btn--ghost" @click="run('erpRefresh')">Refresh status</button>
					<button class="sa-btn sa-btn--danger" @click="run('erpDisable')">
						Stop background sync and forget its session
					</button>
				</div>
			</template>

			<details v-if="worker?.history?.length" class="sa-details">
				<summary><v-icon icon="mdi-history" />Background sync history</summary>
				<div class="sa-details-body">
					<div class="sa-rows">
						<p class="sa-row-item" v-for="(row, i) in worker.history" :key="i">
							{{ new Date(row.checked).toLocaleString() }} · {{ row.state }} ·
							{{ row.uploaded }} uploaded · {{ row.downloaded }} downloaded
						</p>
					</div>
				</div>
			</details>

			<div v-if="saved" class="sa-rows">
				<p class="sa-row-item">
					<span>
						{{ saved.complete ? "Last upload" : "Incomplete" }} · {{ saved.accepted }} /
						{{ saved.total }} · {{ saved.target.company }}
						<span v-if="saved.at">
							{{ new Date(saved.at).toLocaleString() }} · {{ saved.counts.created }} new ·
							{{ saved.counts.updated }} updated · {{ saved.counts.unchanged }} unchanged</span
						>
					</span>
					<span class="sa-chip" :class="{ 'sa-chip--ok': saved.complete }">
						{{ saved.complete ? "Complete" : "Incomplete" }}
					</span>
				</p>
				<p v-if="saved?.complete && saved.revision !== revision" class="sa-row-item">
					Register changes pending
				</p>
				<p v-if="saved?.posted" class="sa-row-item">
					{{ Object.keys(saved.posted).length }} submitted ·
					{{ saved.error || "No posting errors" }}
				</p>
				<p v-if="saved?.pulled != null" class="sa-row-item">
					{{ saved.pulled }} local changes from ERPNext
				</p>
			</div>

			<p v-if="error" class="sa-alert" role="alert">
				<v-icon icon="mdi-alert-circle-outline" />{{ error }}
			</p>

			<form class="sa-form" @submit.prevent="run('erpInspect')">
				<div class="sa-grid">
					<label class="sa-field"
						>ERPNext site<input
							v-model.trim="site"
							required
							type="url"
							:readonly="!!target || !!saved"
							placeholder="https://erp.example.com"
					/></label>
					<label class="sa-field"
						>POS Profile<input v-model.trim="profile" required :readonly="!!target || !!saved"
					/></label>
				</div>
				<div class="sa-btn-row">
					<button class="sa-btn"><v-icon icon="mdi-login" />Sign in and check profile</button>
				</div>
			</form>
			<p v-if="busy" class="sa-loading" role="status"><span class="sa-spinner" />Working…</p>
		</section>

		<section v-if="target && saved" class="sa-card">
			<form class="sa-form" @submit.prevent="run('erpTrial')" @input="trial = null">
				<h3 class="sa-section-title">
					<v-icon icon="mdi-scale-balance" />Company trial balance · {{ target.company }}
				</h3>
				<div class="sa-grid">
					<label class="sa-field">From<input required type="date" v-model="start" /></label>
					<label class="sa-field"
						>Through<input required type="date" v-model="end" :min="start"
					/></label>
				</div>
				<div class="sa-btn-row">
					<button class="sa-btn sa-btn--ghost">Verify all finance books</button>
					<button type="button" class="sa-btn sa-btn--ghost" @click="run('erpAudit')">
						Reconcile accounting
					</button>
				</div>
			</form>

			<div v-if="trial" class="sa-form">
				<p role="status" class="sa-notice">
					{{
						!trial.accounts.length
							? "No ledger entries"
							: trial.balanced
								? "Balanced"
								: "Review differences"
					}}
					· {{ trial.currency }} · {{ trial.start }} — {{ trial.end }}
				</p>
				<p v-for="issue in trial.issues" :key="issue.kind + issue.document" class="sa-help">
					{{ issue.kind }} · {{ issue.document }} · {{ issue.difference }}
				</p>
				<p v-if="trial.more" class="sa-help">Showing the first 50 unbalanced vouchers.</p>
				<div class="sa-table-wrap ledger">
					<table class="sa-table">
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
			</div>

			<template v-if="audit">
				<hr class="sa-divider" />
				<p class="sa-help">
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
				<p v-if="audit.stockAudit" class="sa-help">Includes local opening stock and adjustments.</p>
				<p v-else class="sa-help">
					Stock movements excluded. Update the server app for stock checks.
				</p>
				<div class="sa-rows">
					<p class="sa-row-item" v-for="(issue, i) in audit.issues" :key="i">
						{{ issue.kind }} · {{ issue.supplier }} {{ issue.reference }} · {{ issue.document }} ·
						{{ issue.status }}
					</p>
				</div>
			</template>
		</section>

		<form v-if="target" class="sa-card sa-form" @submit.prevent="run('erpPush')">
			<div class="sa-card-head">
				<h3 class="sa-section-title">
					<v-icon icon="mdi-link-variant" />{{ site }} · {{ target.profile }}
				</h3>
				<span class="sa-chip">Mapping</span>
			</div>
			<div class="sa-stats">
				<div
					class="sa-stat"
					v-for="key in ['company', 'warehouse', 'priceList', 'currency']"
					:key="key"
				>
					<small>{{ key }}</small>
					<strong style="font-size: 16px">{{ settings[key] }} → {{ target[key] }}</strong>
				</div>
			</div>
			<div class="sa-grid">
				<label class="sa-field"
					>{{ settings.customer }} → ERPNext customer ID<input v-model.trim="customer" required
				/></label>
				<label class="sa-field"
					>{{ settings.cash }} → Payment method<select v-model="cash" required>
						<option v-for="name in target.payments" :key="name">{{ name }}</option>
					</select></label
				>
				<label v-if="settings.bank" class="sa-field"
					>{{ settings.bank }} → Payment method<select v-model="bank" required>
						<option v-for="name in target.payments" :key="name">{{ name }}</option>
					</select></label
				>
			</div>
			<p class="sa-help">
				Send all saved business records and staff names and roles. PINs and login credentials stay
				local. The first upload binds this store to this site and profile.
			</p>
			<label class="sa-check">
				<input type="checkbox" v-model="automatic" />
				<span> Submit all unposted invoices, stock and expenses, including historical entries </span>
			</label>
			<p v-if="automatic" class="sa-alert" role="alert">
				This changes ERPNext stock and accounts. Link masters and check existing history first.
				Expense accounts must use their full ERPNext names.
			</p>
			<label class="sa-check">
				<input type="checkbox" v-model="pull" />
				<span>
					Apply ERPNext changes to linked names, disabled status and standard prices. With
					submission enabled, use ERPNext warehouse quantities after posting.
				</span>
			</label>
			<label class="sa-check">
				<input type="checkbox" v-model="repeat" :disabled="background" />
				<span>Repeat every minute while this panel is open after a successful sync</span>
			</label>
			<label class="sa-check">
				<input type="checkbox" v-model="background" @change="repeat = false" />
				<span>Keep syncing in the Windows tray after locking or closing the window</span>
			</label>
			<p v-if="background" class="sa-help">
				After a successful sync, Windows saves this ERPNext session and keeps applying the selected
				upload, posting and download options until you stop it or the login expires. Exit POS stops
				work until restart.
			</p>
			<div class="sa-btn-row">
				<button class="sa-btn sa-btn--lg">
					<v-icon icon="mdi-sync" />{{ automatic ? "Sync and submit" : "Sync standalone records" }}
				</button>
			</div>
		</form>
	</fieldset>
</template>
<style scoped>
.ledger {
	max-height: 55vh;
}
.ledger td,
.ledger th {
	text-align: right;
}
.ledger th:first-child {
	text-align: left;
	text-transform: none;
	letter-spacing: 0;
	font-size: 14px;
}
fieldset {
	border: 0;
	padding: 0;
	margin: 0;
	min-width: 0;
}
</style>
