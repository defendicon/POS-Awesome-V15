<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { TerminalHost } from "./terminalHost";
import { attendanceStatuses, employees, payrollPreview, payslips } from "../offline/terminal/backoffice.mjs";
import { formatMinor } from "../offline/terminal/operations.mjs";

// HR module: employees register, daily attendance and the monthly
// payroll run. Payslips are append-only Payroll records posting
// Dr Salaries Expense / Cr Cash, Bank or Salaries Payable.
const props = defineProps<{
	host: TerminalHost;
	settings: Record<string, any>;
	title?: string;
	icon?: string;
}>();

const tab = ref("Employees");
const tabs = ["Employees", "Attendance", "Payroll"];
const entries = ref<any[]>([]);
const revision = ref(-1);
const busy = ref(false);
const message = ref("");
const query = ref("");
const today = () =>
	new Intl.DateTimeFormat("sv-SE", { timeZone: props.settings.timezone }).format(new Date());
const money = (n: number) => Number(n || 0).toFixed(props.settings.precision);
const staff = computed(() => employees(entries.value));
const filtered = (rows: any[]) =>
	rows.filter((r) => JSON.stringify(r).toLowerCase().includes(query.value.toLowerCase()));

async function act(fn: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		await fn();
	} catch (e) {
		message.value = e instanceof Error ? e.message : "Unable to save.";
	} finally {
		busy.value = false;
	}
}
async function load() {
	const result = await props.host.standalone!({ op: "records" });
	if (result.error || !result.value) throw Error(result.error || "Unable to open HR.");
	const book = result.value as any;
	entries.value = book.entries;
	revision.value = book.revision;
}
async function save(kind: string, rows: any[], update = false) {
	const result = await props.host.standalone!({
		op: "records",
		kind,
		revision: revision.value,
		rows: JSON.parse(JSON.stringify(rows)),
		update,
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to save.");
	const book = result.value as any;
	entries.value = book.entries;
	revision.value = book.revision;
}

// Employees
const blankEmployee = () => ({
	code: "",
	name: "",
	phone: "",
	cnic: "",
	designation: "",
	salary: "",
	joinDate: today(),
	status: "Active",
});
const employeeForm = ref(blankEmployee());
const editingEmployee = ref(false);
async function saveEmployee() {
	const row = { ...employeeForm.value };
	if (!row.code.trim()) row.code = "EMP-" + (revision.value + 1);
	await save("Employees", [row], editingEmployee.value);
	message.value = "Employee " + row.name + " saved.";
	employeeForm.value = blankEmployee();
	editingEmployee.value = false;
}
function editEmployee(row: any) {
	employeeForm.value = { ...blankEmployee(), ...row };
	editingEmployee.value = true;
	tab.value = "Employees";
}

// Attendance
const attendanceDate = ref(today());
const attendanceRows = computed(() =>
	entries.value
		.filter((r) => r.kind === "Attendance" && r.date === attendanceDate.value)
		.map((r) => ({
			...r,
			name: staff.value.find((e: any) => e.code === r.employee)?.name || r.employee,
		})),
);
const attendanceForm = ref({ employee: "", status: "Present", remarks: "" });
async function markAttendance() {
	await save(
		"Attendance",
		[
			{
				reference: "ATT-" + attendanceDate.value + "-" + attendanceForm.value.employee,
				date: attendanceDate.value,
				employee: attendanceForm.value.employee,
				status: attendanceForm.value.status,
				remarks: attendanceForm.value.remarks,
			},
		],
		attendanceRows.value.some((r: any) => r.employee === attendanceForm.value.employee),
	);
	message.value = "Attendance marked for " + attendanceDate.value + ".";
	attendanceForm.value.remarks = "";
}
async function markAllPresent() {
	const rows = staff.value
		.filter((e: any) => e.status !== "Inactive")
		.map((e: any) => ({
			reference: "ATT-" + attendanceDate.value + "-" + e.code,
			date: attendanceDate.value,
			employee: e.code,
			status: "Present",
			remarks: "",
		}));
	if (!rows.length) throw Error("Add an active employee first.");
	// Upsert: rows that already exist for the date are corrected.
	const existing = new Set(attendanceRows.value.map((r: any) => r.employee));
	const fresh = rows.filter((r: any) => !existing.has(r.employee));
	const updates = rows.filter((r: any) => existing.has(r.employee));
	if (fresh.length) await save("Attendance", fresh);
	if (updates.length) await save("Attendance", updates, true);
	message.value = rows.length + " employee(s) marked Present on " + attendanceDate.value + ".";
}

// Payroll
const payrollMonth = ref(today().slice(0, 7));
const payrollDate = ref(today());
const payrollMethod = ref(props.settings.cash);
const extras = ref<Record<string, { overtime: string; bonus: string }>>({});
const preview = computed(() =>
	payrollPreview(entries.value, payrollMonth.value, props.settings.precision, extras.value),
);
const previewTotal = computed(() =>
	preview.value.filter((r: any) => !r.alreadyPaid).reduce((sum: number, r: any) => sum + r.net, 0),
);
const slips = computed(() => payslips(entries.value, props.settings.precision));
const selectedSlip = ref<any>();
async function runPayroll() {
	const due = preview.value.filter((r: any) => !r.alreadyPaid);
	if (!due.length) throw Error("Payroll for " + payrollMonth.value + " is already run.");
	if (
		!window.confirm(
			"Run payroll for " +
				payrollMonth.value +
				"? " +
				due.length +
				" payslip(s), net " +
				money(previewTotal.value) +
				" via " +
				payrollMethod.value +
				". Payslips cannot be edited afterwards.",
		)
	)
		return;
	const precision = props.settings.precision;
	await save(
		"Payroll",
		due.map((r: any) => ({
			reference: "PAYROLL-" + payrollMonth.value + "-" + r.employee,
			date: payrollDate.value,
			employee: r.employee,
			month: payrollMonth.value,
			salary: formatMinor(r.salaryMinor, precision),
			absentDays: String(r.absentDays),
			deduction: formatMinor(r.deductionMinor, precision),
			overtime: formatMinor(r.overtimeMinor, precision),
			bonus: formatMinor(r.bonusMinor, precision),
			net: formatMinor(r.netMinor, precision),
			method: payrollMethod.value,
			status: payrollMethod.value === "Payable" ? "Payable" : "Paid",
		})),
	);
	message.value = "Payroll run for " + payrollMonth.value + ": " + due.length + " payslip(s) saved.";
	extras.value = {};
}
function printPayslip(slip: any) {
	selectedSlip.value = slip;
	// Let the payslip card render, then open the print dialog; the
	// print stylesheet shows only the payslip.
	setTimeout(() => window.print(), 50);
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
							<v-icon :icon="icon || 'mdi-account-tie-outline'" />{{ title || "HR" }}
						</h2>
						<p class="sa-help" style="margin-top: 6px">
							Employees, attendance and monthly payroll with printable payslips.
						</p>
					</div>
					<button class="sa-btn sa-btn--ghost" @click="act(load)">
						<v-icon icon="mdi-refresh" />Refresh
					</button>
				</div>
				<nav class="sa-settings-nav sa-ops-tabs" aria-label="HR sections" style="margin-top: 12px">
					<button
						v-for="name in tabs"
						:key="name"
						type="button"
						class="sa-settings-tab"
						:class="{ active: tab === name }"
						@click="tab = name"
					>
						{{ name }}
					</button>
				</nav>
				<p v-if="busy || message" role="status" class="sa-help" style="margin-top: 10px">
					{{ busy ? "Working…" : message }}
				</p>
				<div class="sa-search-inline" style="margin-top: 10px">
					<v-icon icon="mdi-magnify" />
					<input v-model="query" placeholder="Search list" type="search" aria-label="Search list" />
				</div>
			</div>

			<template v-if="revision >= 0 && tab === 'Employees'">
				<form class="sa-card sa-form" @submit.prevent="act(saveEmployee)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-account-plus-outline" />{{
							editingEmployee ? "Edit employee" : "New employee"
						}}
					</h3>
					<div class="sa-grid">
						<label class="sa-field"
							>Code (optional)<input
								v-model="employeeForm.code"
								:disabled="editingEmployee"
								placeholder="EMP-…"
						/></label>
						<label class="sa-field"
							>Name<input v-model="employeeForm.name" required maxlength="80"
						/></label>
						<label class="sa-field"
							>Phone<input v-model="employeeForm.phone" maxlength="40"
						/></label>
						<label class="sa-field"
							>CNIC (optional)<input v-model="employeeForm.cnic" maxlength="20"
						/></label>
						<label class="sa-field"
							>Designation<input v-model="employeeForm.designation" maxlength="80"
						/></label>
						<label class="sa-field"
							>Monthly salary<input v-model="employeeForm.salary" inputmode="decimal" required
						/></label>
						<label class="sa-field"
							>Join date<input v-model="employeeForm.joinDate" type="date" required
						/></label>
						<label class="sa-field"
							>Status<select v-model="employeeForm.status">
								<option>Active</option>
								<option>Inactive</option>
							</select></label
						>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn">
							<v-icon icon="mdi-content-save-outline" />Save employee
						</button>
						<button
							v-if="editingEmployee"
							type="button"
							class="sa-btn sa-btn--ghost"
							@click="
								employeeForm = blankEmployee();
								editingEmployee = false;
							"
						>
							Cancel
						</button>
					</div>
				</form>
				<section class="sa-card">
					<div v-if="filtered(staff).length" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Action</th>
									<th>Code</th>
									<th>Name</th>
									<th>Designation</th>
									<th>Phone</th>
									<th>Salary</th>
									<th>Joined</th>
									<th>Status</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="row in filtered(staff)" :key="row.code">
									<td>
										<button
											class="sa-btn sa-btn--soft sa-btn--sm"
											@click="editEmployee(row)"
										>
											Edit
										</button>
									</td>
									<td>{{ row.code }}</td>
									<td>{{ row.name }}</td>
									<td>{{ row.designation || "—" }}</td>
									<td>{{ row.phone || "—" }}</td>
									<td>{{ money(Number(row.salary)) }}</td>
									<td>{{ row.joinDate }}</td>
									<td>{{ row.status }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p v-else class="sa-help">No employees yet. Add your staff above.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'Attendance'">
				<form class="sa-card sa-form" @submit.prevent="act(markAttendance)">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-calendar-check-outline" />Mark attendance
					</h3>
					<p class="sa-help">
						Leave is paid. Absent deducts a full day and Half deducts half a day in payroll.
						Marking the same employee and date again corrects the entry.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Date<input v-model="attendanceDate" type="date" required
						/></label>
						<label class="sa-field"
							>Employee<select v-model="attendanceForm.employee" required>
								<option value="">Select employee</option>
								<option v-for="e in staff" :key="e.code" :value="e.code">
									{{ e.name }} · {{ e.code }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Status<select v-model="attendanceForm.status">
								<option v-for="status in attendanceStatuses" :key="status">
									{{ status }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Remarks<input v-model="attendanceForm.remarks" maxlength="120"
						/></label>
					</div>
					<div class="sa-btn-row">
						<button class="sa-btn"><v-icon icon="mdi-check" />Mark attendance</button>
						<button type="button" class="sa-btn sa-btn--soft" @click="act(markAllPresent)">
							Mark all present
						</button>
					</div>
				</form>
				<section class="sa-card">
					<h3 class="sa-section-title">Attendance · {{ attendanceDate }}</h3>
					<div v-if="attendanceRows.length" class="sa-rows">
						<div v-for="row in attendanceRows" :key="row.reference" class="sa-row-item">
							<span>
								{{ row.name }} · {{ row.employee }}
								<small v-if="row.remarks">{{ row.remarks }}</small>
							</span>
							<strong>{{ row.status }}</strong>
						</div>
					</div>
					<p v-else class="sa-help">No attendance marked for this date yet.</p>
				</section>
			</template>

			<template v-else-if="revision >= 0 && tab === 'Payroll'">
				<form class="sa-card sa-form" @submit.prevent="act(runPayroll)">
					<h3 class="sa-section-title"><v-icon icon="mdi-cash-multiple" />Monthly payroll run</h3>
					<p class="sa-help">
						Net = salary − absent deduction + overtime + bonus. Posting: Dr Salaries Expense, Cr
						Cash/Bank — or Salaries Payable when method is Payable (pay it later with a manual
						journal). Payslips are append-only, one per employee and month.
					</p>
					<div class="sa-grid">
						<label class="sa-field"
							>Month<input v-model="payrollMonth" type="month" required
						/></label>
						<label class="sa-field"
							>Pay date<input v-model="payrollDate" type="date" required
						/></label>
						<label class="sa-field"
							>Method<select v-model="payrollMethod">
								<option>{{ settings.cash }}</option>
								<option v-if="settings.bank">{{ settings.bank }}</option>
								<option>Payable</option>
							</select></label
						>
					</div>
					<div v-if="preview.length" class="sa-table-wrap">
						<table class="sa-table">
							<thead>
								<tr>
									<th>Employee</th>
									<th>Salary</th>
									<th>Absent days</th>
									<th>Deduction</th>
									<th>Overtime</th>
									<th>Bonus</th>
									<th>Net pay</th>
									<th>Status</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="row in preview" :key="row.employee">
									<td>{{ row.name }} · {{ row.employee }}</td>
									<td>{{ money(row.salary) }}</td>
									<td>{{ row.absentDays }}</td>
									<td>{{ money(row.deduction) }}</td>
									<td>
										<input
											:value="extras[row.employee]?.overtime || ''"
											inputmode="decimal"
											placeholder="0"
											:disabled="row.alreadyPaid"
											:aria-label="'Overtime for ' + row.name"
											style="width: 90px"
											@input="
												extras[row.employee] = {
													overtime: ($event.target as HTMLInputElement).value,
													bonus: extras[row.employee]?.bonus || '',
												}
											"
										/>
									</td>
									<td>
										<input
											:value="extras[row.employee]?.bonus || ''"
											inputmode="decimal"
											placeholder="0"
											:disabled="row.alreadyPaid"
											:aria-label="'Bonus for ' + row.name"
											style="width: 90px"
											@input="
												extras[row.employee] = {
													overtime: extras[row.employee]?.overtime || '',
													bonus: ($event.target as HTMLInputElement).value,
												}
											"
										/>
									</td>
									<td>
										<strong>{{ money(row.net) }}</strong>
									</td>
									<td>{{ row.alreadyPaid ? "Already paid" : "Due" }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p v-else class="sa-help">No active employees for this month yet.</p>
					<div class="sa-btn-row">
						<button class="sa-btn" :disabled="!preview.some((r: any) => !r.alreadyPaid)">
							<v-icon icon="mdi-cash-multiple" />Run payroll · {{ money(previewTotal) }}
						</button>
					</div>
				</form>

				<section v-if="selectedSlip" class="sa-card sa-payslip">
					<h3 class="sa-section-title">
						<v-icon icon="mdi-file-document-outline" />Payslip · {{ selectedSlip.month }}
					</h3>
					<p class="sa-help">{{ settings.company }} · {{ selectedSlip.reference }}</p>
					<div class="sa-rows">
						<div class="sa-row-item">
							<span>Employee</span
							><strong
								>{{ selectedSlip.name }} · {{ selectedSlip.employee
								}}{{
									selectedSlip.designation ? " · " + selectedSlip.designation : ""
								}}</strong
							>
						</div>
						<div class="sa-row-item">
							<span>Monthly salary</span
							><strong>{{ money(Number(selectedSlip.salary)) }}</strong>
						</div>
						<div class="sa-row-item">
							<span>Absent days</span><strong>{{ selectedSlip.absentDays }}</strong>
						</div>
						<div class="sa-row-item">
							<span>Less: deduction</span
							><strong>-{{ money(Number(selectedSlip.deduction)) }}</strong>
						</div>
						<div class="sa-row-item">
							<span>Add: overtime</span
							><strong>{{ money(Number(selectedSlip.overtime)) }}</strong>
						</div>
						<div class="sa-row-item">
							<span>Add: bonus</span><strong>{{ money(Number(selectedSlip.bonus)) }}</strong>
						</div>
						<div class="sa-row-item">
							<span>Net pay ({{ selectedSlip.method }} · {{ selectedSlip.date }})</span
							><strong>{{ money(Number(selectedSlip.net)) }}</strong>
						</div>
					</div>
				</section>

				<section class="sa-card">
					<h3 class="sa-section-title">Payslips</h3>
					<div v-if="filtered(slips).length" class="sa-rows">
						<div v-for="slip in filtered(slips)" :key="slip.reference" class="sa-row-item">
							<span>
								{{ slip.name }} · {{ slip.month }}
								<small
									>salary {{ money(Number(slip.salary)) }} · deduction
									{{ money(Number(slip.deduction)) }} · {{ slip.method }} ·
									{{ slip.status }}</small
								>
							</span>
							<strong>{{ money(Number(slip.net)) }}</strong>
							<button class="sa-btn sa-btn--soft sa-btn--sm" @click="printPayslip(slip)">
								Print payslip
							</button>
						</div>
					</div>
					<p v-else class="sa-help">No payslips yet. Run payroll above.</p>
				</section>
			</template>
		</fieldset>
	</section>
</template>
<style scoped>
section,
fieldset {
	min-width: 0;
}
@media print {
	.sa-card:not(.sa-payslip) {
		display: none;
	}
}
</style>
