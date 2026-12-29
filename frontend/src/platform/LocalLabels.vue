<script setup lang="ts">
import { computed, ref } from "vue";
import { encodeCode39 } from "../offline/terminal/code39.mjs";
const props = defineProps<{ entries: Record<string, any>[]; settings: Record<string, any> }>();
const query = ref("");
const size = ref(props.settings.labelSize || "50x30");
const showStore = ref(true);
const selected = ref<Record<string, number>>({});
const items = computed(() => {
	const prices = new Map(
		props.entries
			.filter((r) => r.kind === "Prices" && r.list === props.settings.priceList)
			.map((r) => [`${r.item}|${r.unit}`, r.rate]),
	);
	const term = query.value.trim().toLowerCase();
	return props.entries
		.filter((r) => r.kind === "Items" && !r.erpDisabled)
		.map((r) => ({
			code: r.code,
			name: r.name,
			unit: r.unit,
			barcode: r.barcode || r.code,
			price: prices.get(`${r.code}|${r.unit}`) || "",
		}))
		.filter(
			(r) => !term || [r.code, r.name, r.barcode].some((x) => String(x).toLowerCase().includes(term)),
		)
		.slice(0, 100);
});
const labels = computed(() =>
	items.value.flatMap((item) =>
		Array.from({ length: Math.max(0, Math.min(100, selected.value[item.code] || 0)) }, () => item),
	),
);
function toggle(code: string, checked: boolean) {
	selected.value = { ...selected.value, [code]: checked ? selected.value[code] || 1 : 0 };
}
function printLabels() {
	window.print();
}
function bars(value: string) {
	return encodeCode39(value);
}
</script>
<template>
	<section class="sa-form">
		<div class="sa-card">
			<div class="sa-card-head">
				<div>
					<h2 class="sa-section-title"><v-icon icon="mdi-barcode" />Barcode labels</h2>
					<p class="sa-help" style="margin-top: 6px">
						Select items and copies, then print. Barcode uses the item barcode, or its code when
						no barcode is set (Code 39).
					</p>
				</div>
				<span class="sa-chip">{{ labels.length }} labels</span>
			</div>
			<div class="sa-grid">
				<label class="sa-field"
					>Search items<input v-model="query" type="search" placeholder="Code, name or barcode"
				/></label>
				<label class="sa-field"
					>Label size<select v-model="size" aria-label="Label size">
						<option value="38x25">38 × 25 mm</option>
						<option value="50x30">50 × 30 mm</option>
						<option value="A4">A4 sheet grid</option>
					</select></label
				>
				<label class="sa-check sa-check--plain">
					<input v-model="showStore" type="checkbox" /> Show store name on label
				</label>
			</div>
			<div v-if="items.length" class="sa-table-wrap">
				<table class="sa-table">
					<thead>
						<tr>
							<th>Print</th>
							<th>Item</th>
							<th>Barcode</th>
							<th>Price</th>
							<th>Copies</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="item in items" :key="item.code">
							<td>
								<input
									type="checkbox"
									:aria-label="'Print label for ' + item.name"
									:checked="(selected[item.code] || 0) > 0"
									@change="toggle(item.code, ($event.target as HTMLInputElement).checked)"
								/>
							</td>
							<td>{{ item.name }} · {{ item.code }}</td>
							<td>{{ item.barcode }}</td>
							<td>{{ item.price }}</td>
							<td>
								<input
									v-model.number="selected[item.code]"
									type="number"
									min="0"
									max="100"
									aria-label="Copies"
									style="width: 80px"
								/>
							</td>
						</tr>
					</tbody>
				</table>
			</div>
			<div v-else class="sa-empty">
				<v-icon icon="mdi-barcode" />
				<p style="margin: 0">No items yet. Add items in Records first.</p>
			</div>
			<div class="sa-btn-row">
				<button class="sa-btn" :disabled="!labels.length" @click="printLabels">
					<v-icon icon="mdi-printer-outline" />Print labels
				</button>
			</div>
		</div>

		<div v-if="labels.length" class="sa-card">
			<h3 class="sa-section-title"><v-icon icon="mdi-eye-outline" />Label preview</h3>
			<div class="sa-label-sheet" :class="'sa-label-sheet--' + size">
				<div v-for="(label, i) in labels" :key="i" class="sa-label">
					<small v-if="showStore">{{ settings.company }}</small>
					<strong>{{ label.name }}</strong>
					<svg
						:viewBox="`0 0 ${bars(label.barcode).width} 24`"
						preserveAspectRatio="none"
						role="img"
						:aria-label="'Barcode ' + label.barcode"
					>
						<rect
							v-for="(bar, j) in bars(label.barcode).bars"
							:key="j"
							:x="bar.x"
							y="0"
							:width="bar.width"
							height="24"
							fill="currentColor"
						/>
					</svg>
					<span class="sa-label-meta">
						<span>{{ label.barcode }}</span>
						<strong v-if="label.price">
							{{ settings.currencySymbol || settings.currency }} {{ label.price }}
						</strong>
					</span>
				</div>
			</div>
		</div>
	</section>
</template>
<style scoped>
.sa-label-sheet {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
}
.sa-label {
	border: 1px dashed var(--sa-border);
	border-radius: 6px;
	padding: 4px 6px;
	display: grid;
	gap: 1px;
	align-content: center;
	color: #111;
	background: #fff;
	overflow: hidden;
}
.sa-label small {
	font-size: 8px;
	text-transform: uppercase;
	letter-spacing: 0.04em;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.sa-label strong {
	font-size: 11px;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.sa-label svg {
	width: 100%;
	height: 22px;
}
.sa-label-meta {
	display: flex;
	justify-content: space-between;
	gap: 6px;
	font-size: 9px;
	font-variant-numeric: tabular-nums;
}
.sa-label-sheet--38x25 .sa-label {
	width: 38mm;
	height: 25mm;
}
.sa-label-sheet--50x30 .sa-label {
	width: 50mm;
	height: 30mm;
}
.sa-label-sheet--A4 .sa-label {
	width: 63mm;
	height: 38mm;
}
@media print {
	:global(body:has(.sa-label-sheet) *) {
		visibility: hidden;
	}
	.sa-label-sheet,
	.sa-label-sheet * {
		visibility: visible !important;
	}
	.sa-label-sheet {
		position: absolute;
		top: 0;
		left: 0;
		gap: 2mm;
	}
	.sa-label {
		border: 0;
		page-break-inside: avoid;
	}
}
</style>
