<template>
	<section :aria-label="translate('Find customers to enroll')">
		<v-btn variant="text" @click="toggle">{{ translate(open ? "Close discovery" : "Find customers to enroll") }}</v-btn>
		<template v-if="open">
			<form @submit.prevent="load()">
				<v-text-field v-model="search" :label="translate('Customer name or ID')" density="compact" />
				<v-btn type="submit" :loading="loading" :disabled="!online || enrolling !== null">
					{{ translate("Search eligible customers") }}
				</v-btn>
			</form>
			<v-alert v-if="message" :type="failed ? 'error' : 'success'" variant="tonal">{{ message }}</v-alert>
			<v-list density="compact">
				<v-list-item v-for="customer in customers" :key="customer.name" :title="customer.customer_name"
					:subtitle="`${customer.customer_group} · ${customer.outstanding} ${customer.currency}`">
					<template #append>
						<v-btn variant="text" :disabled="!online || enrolling !== null || loading"
							:loading="enrolling === customer.name" @click="enroll(customer.name)">{{ translate("Enroll") }}</v-btn>
					</template>
				</v-list-item>
			</v-list>
			<p v-if="!loading && !customers.length && nextStart === null && !message">{{ translate("No eligible customers found.") }}</p>
			<v-btn v-if="nextStart !== null" variant="text" :loading="loading"
				:disabled="!online || enrolling !== null" @click="load(nextStart)">{{ translate("Search next page") }}</v-btn>
		</template>
	</section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Candidate {
	name: string;
	customer_name: string;
	customer_group: string;
	outstanding: number;
	currency: string;
}
const props = defineProps<{ company: string; online: boolean }>();
const emit = defineEmits<{ enrolled: [] }>();
const open = ref(false);
const search = ref("");
const activeSearch = ref("");
const customers = ref<Candidate[]>([]);
const nextStart = ref<number | null>(null);
const loading = ref(false);
const enrolling = ref<string | null>(null);
const message = ref("");
const failed = ref(false);

function toggle() {
	open.value = !open.value;
	if (open.value) void load();
}

async function load(start: number | null = 0) {
	if (loading.value || enrolling.value || !props.online || start === null) return;
	if (!start) activeSearch.value = search.value.trim();
	loading.value = true;
	message.value = "";
	try {
		const result = await api.call<{ customers: Candidate[]; next_start: number | null }>(
			"posawesome.posawesome.api.recovery_receivables.discover_customers",
			{ company: props.company, search: activeSearch.value, start }, { type: "GET", freeze: false },
		);
		customers.value = result.customers;
		nextStart.value = result.next_start;
	} catch {
		customers.value = [];
		nextStart.value = null;
		failed.value = true;
		message.value = translate("Eligible customers could not be loaded.");
	} finally {
		loading.value = false;
	}
}

async function enroll(customer: string) {
	if (!props.online || enrolling.value || loading.value) return;
	enrolling.value = customer;
	message.value = "";
	try {
		await api.call("posawesome.posawesome.api.recovery.enroll_customer",
			{ company: props.company, customer }, { type: "POST", freeze: false });
		customers.value = customers.value.filter((row) => row.name !== customer);
		failed.value = false;
		message.value = translate("Customer enrolled.");
		emit("enrolled");
	} catch {
		failed.value = true;
		message.value = translate("Enrollment could not be confirmed. Review the queue before retrying.");
	} finally {
		enrolling.value = null;
	}
}
</script>
