import { applyRows, inventory } from "./records.mjs";
import { bill } from "./billing.mjs";

// One-click demo dataset for testing: a realistic Pakistani general
// store with two weeks of dated history so the dashboard, khata,
// reports and accounting screens all have something to show.
//
// Everything is seeded through the same applyRows()/bill() paths the
// UI uses, so validation, money math, stock checks and credit limits
// behave exactly like hand-entered data. Dates are relative to today
// in the store time zone. All codes/references carry a DEMO- prefix;
// if any DEMO- record already exists the loader refuses instead of
// duplicating, and it never edits or deletes existing records.

const fail = (msg) => {
	throw Error("Standalone: " + msg);
};

// [suffix, name, category, brand, sale price, cost, reorder level, opening qty]
const ITEMS = [
	["ATTA", "Atta 10kg", "Grocery", "Sunridge", 1450, 1180, 5, 60],
	["RICE", "Basmati Rice 5kg", "Grocery", "Guard", 1890, 1520, 5, 45],
	["CHEENI", "Cheeni 1kg", "Grocery", "", 165, 138, 20, 160],
	["CHAI", "Chai Patti 950g", "Grocery", "Tapal", 1120, 905, 5, 55],
	["OIL", "Cooking Oil 1L", "Grocery", "Dalda", 620, 515, 10, 90],
	["GHEE", "Banaspati Ghee 1kg", "Grocery", "Dalda", 580, 478, 10, 70],
	["DAAL", "Daal Chana 1kg", "Grocery", "", 340, 272, 10, 80],
	["NAMAK", "Namak 800g", "Grocery", "National", 60, 42, 20, 120],
	["MILK", "Fresh Milk 1L", "Dairy", "Olpers", 280, 232, 15, 85],
	["YOGURT", "Yogurt 500g", "Dairy", "Nestle", 170, 132, 12, 9],
	["EGGS", "Eggs Dozen", "Dairy", "", 380, 310, 10, 65],
	["CHEESE", "Cheese Slice 200g", "Dairy", "Adams", 450, 362, 6, 34],
	["DRINK", "Cold Drink 1.5L", "Drinks", "Coca-Cola", 180, 141, 24, 150],
	[
		"JUICE",
		"Mango Juice 1L",
		"Drinks",
		"Nestle Fruita Vitals",
		320,
		258,
		12,
		72,
	],
	[
		"WATER",
		"Mineral Water 1.5L",
		"Drinks",
		"Nestle Pure Life",
		110,
		78,
		24,
		140,
	],
	["BREAD", "Bread Large", "Bakery", "Dawn", 160, 122, 12, 8],
	["BUN", "Burger Bun 4pc", "Bakery", "Dawn", 140, 104, 10, 48],
	["CAKE", "Plain Cake", "Bakery", "Bake Parlour", 420, 330, 5, 26],
	[
		"BISCUIT",
		"Biscuits Family Pack",
		"Snacks",
		"Peek Freans",
		240,
		188,
		15,
		110,
	],
	["CHIPS", "Potato Chips Large", "Snacks", "Lays", 150, 112, 20, 130],
	["CHOC", "Chocolate Bar", "Snacks", "Cadbury", 120, 88, 20, 95],
	["SOAP", "Bath Soap", "Household", "Lux", 130, 96, 15, 88],
	[
		"DETERGENT",
		"Washing Powder 1kg",
		"Household",
		"Surf Excel",
		540,
		438,
		8,
		52,
	],
	["SHAMPOO", "Shampoo 200ml", "Household", "Sunsilk", 460, 368, 8, 44],
];
// Low-opening items are kept out of the random sales pool so stock
// stays non-negative while still showing up as low-stock alerts.
const LOW = new Set(["YOGURT", "BREAD"]);

// [code, name, phone, address, creditLimit, openingBalance, priceList]
const CUSTOMERS = [
	[
		"DEMO-C01",
		"Ali Traders",
		"03011234567",
		"Main Bazaar, Lahore",
		"50000",
		"",
	],
	[
		"DEMO-C02",
		"Ayesha Khan",
		"03219876543",
		"Model Town, Lahore",
		"20000",
		"",
	],
	[
		"DEMO-C03",
		"Bilal Ahmed",
		"03335551234",
		"Johar Town, Lahore",
		"30000",
		"4500",
	],
	["DEMO-C04", "Fatima Noor", "03456667788", "Gulberg, Lahore", "15000", ""],
	[
		"DEMO-C05",
		"Haji Muhammad Ramzan",
		"03007778899",
		"Shah Alam Market",
		"100000",
		"12000",
	],
	[
		"DEMO-C06",
		"Usman Ghani",
		"03124445566",
		"Wapda Town, Lahore",
		"25000",
		"",
	],
	[
		"DEMO-C07",
		"City Canteen",
		"04235771122",
		"Canal Road, Lahore",
		"80000",
		"",
		"Wholesale",
	],
	[
		"DEMO-C08",
		"Zainab Tariq",
		"03039990011",
		"DHA Phase 5, Lahore",
		"10000",
		"",
	],
];

// [code, name, phone, openingBalance]
const SUPPLIERS = [
	["DEMO-S01", "Punjab Wholesale", "04237112233", ""],
	["DEMO-S02", "Al-Madina Distributors", "03018889900", "25000"],
	["DEMO-S03", "Fresh Dairy Co", "03227776655", ""],
	["DEMO-S04", "Beverage Point", "03334443322", ""],
	["DEMO-S05", "Household Goods Ltd", "03455554433", "8500"],
];

const dateOf = (stamp, timezone) =>
	new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(
		new Date(stamp),
	);
function addDays(date, days) {
	const d = new Date(date + "T12:00:00Z");
	d.setUTCDate(d.getUTCDate() + days);
	return d.toISOString().slice(0, 10);
}
// Timestamp whose store-timezone calendar date is `date` (midday, so
// bill() stamps the intended day in any time zone).
function stampFor(date, timezone, minutes = 0) {
	let stamp = Date.parse(date + "T12:00:00Z") + minutes * 60000;
	const seen = dateOf(stamp, timezone);
	if (seen !== date) {
		const diff =
			(Date.parse(date + "T12:00:00Z") -
				Date.parse(seen + "T12:00:00Z")) /
			86400000;
		stamp += diff * 86400000;
	}
	return stamp;
}

export function seedSampleData(book, state, admin, now) {
	const cfg = state.settings;
	const existing = book.entries.some((r) =>
		[String(r.code || ""), String(r.reference || "")].some((v) =>
			v.toUpperCase().startsWith("DEMO"),
		),
	);
	if (existing)
		fail(
			"Sample data is already in this store. Delete the DEMO- records first if you want to load it again.",
		);
	const barcodes = new Set(
		book.entries.filter((r) => r.barcode).map((r) => r.barcode),
	);
	ITEMS.forEach((_, i) => {
		const code = "8964001" + String(100001 + i);
		if (barcodes.has(code))
			fail(
				"A sample barcode already exists in this store (" + code + ").",
			);
	});

	// Seed through the real paths; requireShift would block back-dated
	// demo sales, so it is relaxed for seeding only.
	const seedState = {
		...state,
		settings: { ...cfg, requireShift: false },
	};
	const cash = cfg.cash;
	const bank = cfg.bank || cfg.cash;
	const today = dateOf(now, cfg.timezone);
	const day = (offset) => addDays(today, offset);
	let seq = 0;
	const stamp = (offset) => stampFor(day(offset), cfg.timezone, seq++ % 300);
	let current = book;
	const add = (kind, rows, offset = -21) => {
		current = applyRows(
			current,
			{ kind, rows },
			seedState,
			admin,
			stamp(offset),
		);
	};
	const item = (suffix) => "DEMO-" + suffix;
	const bySuffix = new Map(ITEMS.map((row) => [row[0], row]));

	// Masters.
	add(
		"Items",
		ITEMS.map(([suffix, name, category, brand, , , reorder], i) => ({
			code: item(suffix),
			name,
			category,
			unit: "Each",
			barcode: "8964001" + String(100001 + i),
			reorderLevel: String(reorder),
			brand,
		})),
	);
	add(
		"Customers",
		CUSTOMERS.map(
			([
				code,
				name,
				phone,
				address,
				creditLimit,
				openingBalance,
				list,
			]) => ({
				code,
				name,
				phone,
				list: list || cfg.priceList,
				address,
				creditLimit,
				openingBalance,
			}),
		),
	);
	add(
		"Suppliers",
		SUPPLIERS.map(([code, name, phone, openingBalance]) => ({
			code,
			name,
			phone,
			openingBalance,
		})),
	);
	add("Prices", [
		...ITEMS.map(([suffix, , , , price]) => ({
			list: cfg.priceList,
			item: item(suffix),
			unit: "Each",
			rate: String(price),
		})),
		// Wholesale list for the canteen customer.
		...["ATTA", "RICE", "DRINK", "OIL", "CHEENI", "BISCUIT"].map(
			(suffix) => ({
				list: "Wholesale",
				item: item(suffix),
				unit: "Each",
				rate: String(Math.round(bySuffix.get(suffix)[4] * 0.9)),
			}),
		),
	]);
	add("Promotions", [
		{
			code: "DEMO-PROMO1",
			name: "Weekend 10% off",
			type: "percent",
			value: "10",
			minSubtotal: "2000",
			active: "Yes",
		},
		{
			code: "DEMO-PROMO2",
			name: "Flat 200 off",
			type: "amount",
			value: "200",
			minSubtotal: "5000",
			active: "Yes",
		},
	]);
	add("Accounts", [
		{
			code: "DEMO-ACC-BIKE",
			name: "Delivery Bike",
			type: "Asset",
			group: "Vehicles",
			openingBalance: "85000",
		},
	]);

	// Opening stock, then purchases over the past three weeks.
	add(
		"Opening",
		ITEMS.map(([suffix, , , , , , , opening], i) => ({
			reference: "DEMO-OPEN-" + (i + 1),
			date: day(-21),
			item: item(suffix),
			unit: "Each",
			quantity: String(opening),
		})),
	);
	const purchase = (ref, offset, supplier, lines, paid, method, taxLine) => {
		const total = lines.reduce(
			(sum, [suffix, qty]) => sum + qty * bySuffix.get(suffix)[5],
			0,
		);
		if (paid === "full") paid = total;
		const rows = lines.map(([suffix, qty], i) => ({
			reference: ref,
			date: day(offset),
			supplier,
			item: item(suffix),
			unit: "Each",
			quantity: String(qty),
			rate: String(bySuffix.get(suffix)[5]),
			paid: String(paid),
			method,
			tax:
				taxLine === i
					? String(Math.round(qty * bySuffix.get(suffix)[5] * 0.05))
					: "",
		}));
		add("Purchases", rows, offset);
	};
	// Invoice totals: paid amounts are chosen against these lines.
	purchase(
		"DEMO-PUR-1",
		-20,
		"DEMO-S01",
		[
			["ATTA", 30],
			["RICE", 20],
			["CHEENI", 60],
		],
		"full",
		bank,
	);
	purchase(
		"DEMO-PUR-2",
		-16,
		"DEMO-S03",
		[
			["MILK", 60],
			["EGGS", 40],
			["CHEESE", 20],
		],
		20000,
		cash,
	);
	purchase(
		"DEMO-PUR-3",
		-12,
		"DEMO-S04",
		[
			["DRINK", 72],
			["JUICE", 36],
			["WATER", 60],
		],
		0,
		bank,
		0,
	);
	purchase(
		"DEMO-PUR-4",
		-9,
		"DEMO-S02",
		[
			["CHAI", 24],
			["OIL", 36],
			["GHEE", 24],
			["DAAL", 30],
		],
		30000,
		bank,
	);
	purchase(
		"DEMO-PUR-5",
		-5,
		"DEMO-S05",
		[
			["SOAP", 48],
			["DETERGENT", 24],
			["SHAMPOO", 24],
		],
		15000,
		cash,
	);
	purchase(
		"DEMO-PUR-6",
		-2,
		"DEMO-S01",
		[
			["BISCUIT", 48],
			["CHIPS", 60],
			["CHOC", 40],
		],
		0,
		bank,
	);
	// Capital, drawings and a month of expenses.
	add(
		"Journals",
		[
			{
				reference: "DEMO-JV-1",
				date: day(-25),
				debitAccount: "Cash in Hand",
				creditAccount: "Capital",
				amount: "500000",
				narration: "Capital introduced (sample)",
			},
			{
				reference: "DEMO-JV-2",
				date: day(-6),
				debitAccount: "Drawings",
				creditAccount: "Cash in Hand",
				amount: "15000",
				narration: "Owner drawings (sample)",
			},
		],
		-25,
	);
	const expenses = [
		[-24, "Rent", 45000, bank, "Shop rent"],
		[-18, "Salaries", 60000, bank, "Staff salaries"],
		[-15, "Electricity", 18450, bank, "LESCO bill"],
		[-11, "Transport", 6500, cash, "Delivery fuel"],
		[-8, "Chai Pani", 2400, cash, "Staff chai"],
		[-7, "Internet", 3500, bank, "Monthly internet"],
		[-4, "Packaging", 4200, cash, "Shopping bags"],
		[-1, "Transport", 3800, cash, "Supplier pickup"],
	];
	add(
		"Expenses",
		expenses.map(([offset, account, amount, method, remarks], i) => ({
			reference: "DEMO-EXP-" + (i + 1),
			date: day(offset),
			account,
			amount: String(amount),
			method,
			remarks,
		})),
		-24,
	);

	// Sales history: deterministic baskets over the past 14 days.
	const pool = ITEMS.filter(([suffix]) => !LOW.has(suffix)).map(
		([suffix]) => suffix,
	);
	let rngState = 42;
	const rng = () => {
		rngState = (rngState * 1103515245 + 12345) % 2147483648;
		return rngState / 2147483648;
	};
	const pick = (n) => {
		const chosen = new Set();
		while (chosen.size < n)
			chosen.add(pool[Math.floor(rng() * pool.length)]);
		return [...chosen];
	};
	const saleRefs = [];
	const postSale = (offset, spec) => {
		const before = current.entries.length;
		current = bill(
			current,
			{ revision: current.revision, sale: spec },
			seedState,
			admin,
			stamp(offset),
		);
		saleRefs.push(current.entries[before].reference);
		return current.entries[before];
	};
	const basket = (count) =>
		pick(count).map((suffix) => ({
			item: item(suffix),
			unit: "Each",
			quantity: String(1 + Math.floor(rng() * 3)),
		}));
	const baseSale = {
		customer: "",
		discount: "0",
		percent: false,
		tax: "0",
		cash: "",
		bank: "0",
	};
	let creditSales = 0;
	for (let offset = -13; offset <= 0; offset++) {
		const perDay = offset === 0 ? 4 : 2 + (Math.abs(offset) % 2);
		for (let i = 0; i < perDay; i++) {
			const lines = basket(2 + Math.floor(rng() * 3));
			const spec = { ...baseSale, lines };
			// A few named-customer, bank, discount and tax sales.
			if ((offset + i) % 5 === 0)
				spec.customer = CUSTOMERS[Math.abs(offset + i) % 6][0];
			if ((offset + i) % 7 === 0 && cfg.bank) spec.bank = "500";
			if ((offset + i) % 6 === 0) {
				spec.discount = "5";
				spec.percent = true;
			}
			if ((offset + i) % 4 === 0)
				spec.tax = String(cfg.defaultTaxRate || 5);
			// Four udhaar sales spread across the fortnight.
			if (
				creditSales < 4 &&
				[-11, -8, -4, -1].includes(offset) &&
				i === 0
			) {
				spec.customer = [
					"DEMO-C02",
					"DEMO-C04",
					"DEMO-C06",
					"DEMO-C01",
				][creditSales];
				spec.cash = "500";
				spec.bank = "0";
				spec.credit = true;
				creditSales++;
			}
			postSale(offset, spec);
		}
	}
	// One wholesale-list sale and one promotion sale.
	postSale(-3, {
		...baseSale,
		customer: "DEMO-C07",
		lines: [
			{ item: item("ATTA"), unit: "Each", quantity: "4" },
			{ item: item("DRINK"), unit: "Each", quantity: "12" },
			{ item: item("BISCUIT"), unit: "Each", quantity: "10" },
			{ item: item("CHEENI"), unit: "Each", quantity: "10" },
		],
		bank: cfg.bank ? "2000" : "0",
	});
	postSale(-2, {
		...baseSale,
		lines: [
			{ item: item("ATTA"), unit: "Each", quantity: "2" },
			{ item: item("RICE"), unit: "Each", quantity: "1" },
		],
		promotion: "DEMO-PROMO1",
	});
	// Two returns against earlier sales.
	for (const [index, offset] of [
		[3, -9],
		[20, -3],
	]) {
		const original = current.entries.find(
			(r) => r.kind === "Sale" && r.reference === saleRefs[index],
		);
		if (!original) continue;
		current = bill(
			current,
			{
				revision: current.revision,
				refund: {
					original: original.reference,
					reason: "Customer changed mind (sample)",
					quantities: original.lines.map((_, i) =>
						i === 0 ? "1" : "0",
					),
				},
			},
			seedState,
			admin,
			stamp(offset),
		);
	}

	// Khata settlements.
	add(
		"Payments",
		[
			{
				reference: "DEMO-PAY-1",
				date: day(-7),
				partyType: "Customer",
				party: "DEMO-C03",
				amount: "2000",
				method: cash,
				remarks: "Part payment (sample)",
			},
			{
				reference: "DEMO-PAY-2",
				date: day(-2),
				partyType: "Customer",
				party: "DEMO-C02",
				amount: "1000",
				method: bank,
				remarks: "Udhaar received (sample)",
			},
			{
				reference: "DEMO-PAY-3",
				date: day(-10),
				partyType: "Supplier",
				party: "DEMO-S02",
				amount: "10000",
				method: bank,
				remarks: "Against opening balance (sample)",
			},
			{
				reference: "DEMO-PAY-4",
				date: day(-3),
				partyType: "Supplier",
				party: "DEMO-S01",
				amount: "25000",
				method: bank,
				remarks: "Part payment (sample)",
			},
		],
		-10,
	);

	// Cheques, quotes and orders.
	add(
		"Cheques",
		[
			{
				reference: "DEMO-CHQ-1",
				date: day(-4),
				partyType: "Customer",
				party: "DEMO-C05",
				bank: "Meezan Bank",
				chequeNumber: "100234",
				amount: "12000",
				dueDate: day(3),
				status: "Pending",
				remarks: "Against opening balance (sample)",
			},
			{
				reference: "DEMO-CHQ-2",
				date: day(-6),
				partyType: "Supplier",
				party: "DEMO-S01",
				bank: "HBL",
				chequeNumber: "778899",
				amount: "30000",
				dueDate: day(1),
				status: "Deposited",
				remarks: "Supplier payment (sample)",
			},
			{
				reference: "DEMO-CHQ-3",
				date: day(-14),
				partyType: "Customer",
				party: "DEMO-C01",
				bank: "UBL",
				chequeNumber: "445566",
				amount: "8500",
				dueDate: day(-10),
				status: "Cleared",
				remarks: "Cleared (sample)",
			},
		],
		-14,
	);
	for (const [offset, customer, lines] of [
		[
			-2,
			"DEMO-C01",
			[
				{ item: item("ATTA"), unit: "Each", quantity: "5" },
				{ item: item("OIL"), unit: "Each", quantity: "6" },
			],
		],
		[
			-1,
			"DEMO-C07",
			[
				{ item: item("DRINK"), unit: "Each", quantity: "24" },
				{ item: item("BISCUIT"), unit: "Each", quantity: "12" },
			],
		],
	]) {
		current = bill(
			current,
			{
				revision: current.revision,
				quote: {
					customer,
					lines,
					discount: "0",
					percent: false,
					tax: "0",
				},
			},
			seedState,
			admin,
			stamp(offset),
		);
	}
	add(
		"Orders",
		[
			{
				reference: "DEMO-ORD-1",
				date: day(-1),
				supplier: "DEMO-S03",
				item: item("MILK"),
				unit: "Each",
				quantity: "60",
				rate: String(bySuffix.get("MILK")[5]),
				status: "Open",
			},
			{
				reference: "DEMO-ORD-1",
				date: day(-1),
				supplier: "DEMO-S03",
				item: item("EGGS"),
				unit: "Each",
				quantity: "30",
				rate: String(bySuffix.get("EGGS")[5]),
				status: "Open",
			},
			{
				reference: "DEMO-ORD-2",
				date: day(-8),
				supplier: "DEMO-S04",
				item: item("DRINK"),
				unit: "Each",
				quantity: "48",
				rate: String(bySuffix.get("DRINK")[5]),
				status: "Received",
			},
		],
		-8,
	);

	// Phase 4 registers, seeded through the same real paths so every
	// module page has demo content: warehouse + transfer, batch/expiry
	// lots, employees + attendance, a fixed asset, budgets, a gift
	// card, a delivery, a repair job, a rental and a recurring plan.
	add("Warehouses", [{ code: "DEMO-WH1", name: "Demo Godown" }], -6);
	add(
		"Transfers",
		[
			{
				reference: "DEMO-TRF-1",
				date: day(-3),
				item: item("ATTA"),
				unit: "Each",
				quantity: "10",
				fromWarehouse: "Main",
				toWarehouse: "DEMO-WH1",
			},
		],
		-3,
	);
	// Batch lots after the sales history so FEFO has not spent them:
	// one expiring soon, one already expired (dashboard alerts).
	add(
		"Purchases",
		[
			{
				reference: "DEMO-PUR-B1",
				date: day(-1),
				supplier: "DEMO-S03",
				item: item("MILK"),
				unit: "Each",
				quantity: "24",
				rate: String(bySuffix.get("MILK")[5]),
				paid: String(24 * bySuffix.get("MILK")[5]),
				method: cash,
				batch: "DEMO-B1",
				expiry: day(6),
			},
			{
				reference: "DEMO-PUR-B2",
				date: day(-3),
				supplier: "DEMO-S03",
				item: item("YOGURT"),
				unit: "Each",
				quantity: "3",
				rate: String(bySuffix.get("YOGURT")[5]),
				paid: String(3 * bySuffix.get("YOGURT")[5]),
				method: cash,
				batch: "DEMO-B2",
				expiry: day(-1),
			},
		],
		-1,
	);
	add(
		"Employees",
		[
			{
				code: "DEMO-E1",
				name: "Imran Shahid",
				phone: "03005556677",
				designation: "Cashier",
				salary: "45000",
				joinDate: day(-180),
				status: "Active",
			},
			{
				code: "DEMO-E2",
				name: "Shazia Bibi",
				phone: "03216667788",
				designation: "Sales Assistant",
				salary: "38000",
				joinDate: day(-90),
				status: "Active",
			},
		],
		-7,
	);
	add(
		"Attendance",
		[
			{
				reference: "DEMO-ATT-1",
				date: day(-2),
				employee: "DEMO-E1",
				status: "Present",
			},
			{
				reference: "DEMO-ATT-2",
				date: day(-2),
				employee: "DEMO-E2",
				status: "Present",
			},
			{
				reference: "DEMO-ATT-3",
				date: day(-1),
				employee: "DEMO-E1",
				status: "Present",
			},
			{
				reference: "DEMO-ATT-4",
				date: day(-1),
				employee: "DEMO-E2",
				status: "Leave",
			},
			{
				reference: "DEMO-ATT-5",
				date: today,
				employee: "DEMO-E1",
				status: "Present",
			},
			{
				reference: "DEMO-ATT-6",
				date: today,
				employee: "DEMO-E2",
				status: "Half",
			},
		],
		-2,
	);
	add(
		"Assets",
		[
			{
				code: "DEMO-AST1",
				name: "Deep Freezer (sample)",
				purchaseDate: day(-20),
				cost: "145000",
				salvage: "15000",
				lifeMonths: "60",
				account: "Fixed Assets",
				method: bank,
				status: "Active",
			},
		],
		-20,
	);
	add(
		"Budgets",
		[
			{
				reference: "DEMO-BUD-1",
				month: today.slice(0, 7),
				account: "Rent",
				amount: "45000",
			},
			{
				reference: "DEMO-BUD-2",
				month: today.slice(0, 7),
				account: "Electricity",
				amount: "20000",
			},
		],
		-7,
	);
	current = bill(
		current,
		{
			revision: current.revision,
			giftIssue: {
				code: "DEMO-GC1",
				amount: "2000",
				method: cash,
				customer: "DEMO-C02",
				expiry: day(90),
			},
		},
		seedState,
		admin,
		stamp(-1),
	);
	current = bill(
		current,
		{
			revision: current.revision,
			deliveryCreate: {
				saleRef: saleRefs[saleRefs.length - 1],
				address: "Model Town, Lahore (sample)",
				rider: "Rashid",
				charges: "200",
				method: cash,
			},
		},
		seedState,
		admin,
		stamp(0),
	);
	add(
		"JobCards",
		[
			{
				reference: "DEMO-JOB-1",
				date: day(-2),
				customer: "DEMO-C04",
				device: "Samsung A54",
				issue: "Cracked screen (sample)",
				estimate: "6500",
				status: "In Progress",
				statusDate: day(-1),
			},
		],
		-2,
	);
	add(
		"RentalItems",
		[
			{
				code: "DEMO-RENT-GEN",
				name: "Generator 5kVA (sample)",
				dailyRate: "2500",
				deposit: "15000",
				quantity: "2",
				status: "Active",
			},
		],
		-7,
	);
	add(
		"Rentals",
		[
			{
				reference: "DEMO-RNT-1",
				date: day(-1),
				customer: "DEMO-C01",
				rentalItem: "DEMO-RENT-GEN",
				quantity: "1",
				startDate: day(-1),
				dueDate: day(2),
				deposit: "15000",
				depositMethod: cash,
				status: "Out",
			},
		],
		-1,
	);
	add(
		"Recurring",
		[
			{
				reference: "DEMO-SUB-1",
				date: day(-28),
				customer: "DEMO-C07",
				description: "Monthly canteen supplies (sample)",
				amount: "25000",
				cycle: "Monthly",
				nextDue: day(1),
				status: "Active",
				data: "",
			},
		],
		-28,
	);

	// Final guard: seeded stock must never be negative, whatever the
	// store already held.
	const negative = inventory(current.entries).Inventory.filter(
		(row) => row.quantity < 0 && String(row.item).startsWith("DEMO-"),
	);
	if (negative.length)
		fail("Sample data would make stock negative; nothing was added.");

	const counts = {};
	for (const row of current.entries.slice(book.entries.length))
		counts[row.kind] = (counts[row.kind] || 0) + 1;
	return {
		company: state.id,
		// One host write for the whole seed: revision advances by one,
		// however many internal applyRows/bill steps built the entries.
		revision: book.revision + 1,
		entries: current.entries,
		counts,
		total: current.entries.length - book.entries.length,
	};
}
