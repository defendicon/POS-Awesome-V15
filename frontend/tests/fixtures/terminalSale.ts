import { quote } from "../../src/offline/terminal/checkout";
export function fixture() {
	const meta: any = {
		companyCurrency: "PKR",
		profile: {
			name: "Shop",
			warehouse: "WH",
			company: "Co",
			payments: [{ mode_of_payment: "Till" }],
			selling_price_list: "Standard",
			currency: "PKR",
			taxes_and_charges: "VAT",
			posa_allow_user_to_edit_item_discount: 1,
			posa_max_discount_allowed: 15,
			update_stock: 1,
		},
		bootstrap: {
			checkout: {
				timezone: "Asia/Karachi",
				precision: 2,
				template: "VAT",
				taxes: [
					{
						charge_type: "On Net Total",
						rate: 10,
						account_head: "Tax",
					},
				],
			},
		},
	};
	const price = {
		item_code: "01",
		currency: "PKR",
		price_list: "Retail",
		uom: "Unit",
	};
	const catalog: any = {
		items: [
			{
				item_code: "01",
				stock_uom: "Unit",
				is_stock_item: 1,
				item_uoms: [{ uom: "Box", conversion_factor: 4 }],
			},
		],
		customers: [{ name: "C", default_price_list: "Retail" }],
		prices: [
			{ ...price, price_list_rate: 50 },
			{ ...price, customer: "C", price_list_rate: 20 },
			{
				...price,
				customer: "C",
				valid_from: "2030-01-01",
				price_list_rate: 1,
			},
		],
		stock: [{ item_code: "01", actual_qty: 9 }],
		rules: [],
		payments: [
			{
				mapping: {
					Till: {
						account: "Cash",
						account_type: "Cash",
						account_currency: "PKR",
					},
				},
			},
		],
	};
	const cart = {
		id: "one",
		customer: "C",
		lines: [{ code: "01", qty: 2, uom: "Box", discount: 10 }],
	};
	const reserved = new Map<string, number>();
	const date = new Date("2026-01-01T22:30:00Z");
	const run = () => quote(meta, catalog, cart, reserved, date);
	return { meta, catalog, cart, reserved, run, date };
}
