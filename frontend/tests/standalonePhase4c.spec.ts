import { describe, expect, it } from "vitest";
import { applyRows } from "../src/offline/terminal/records.mjs";
import {
	bill,
	customerBalances,
	drawer,
	receiptText,
	summary,
} from "../src/offline/terminal/billing.mjs";
import {
	accountBalances,
	balanceSheet,
	trialBalance,
} from "../src/offline/terminal/accounting.mjs";
import {
	giftCards,
	installmentSchedule,
	installments,
	layaways,
	overdueInstallments,
	pendingDeliveries,
} from "../src/offline/terminal/operations.mjs";
import {
	digitalEndpoint,
	digitalQrText,
	fbrPayload,
	praPayload,
	submitDigitalInvoice,
} from "../src/offline/terminal/fbr.mjs";
import { qrMatrix, qrSvgPath } from "../src/offline/terminal/qr.mjs";
import { recordsForERP } from "../src/offline/terminal/erpLink.mjs";
import { partyBalances } from "../src/offline/terminal/reports.mjs";

// Phase 4C: customer typeahead save path, FBR/PRA digital invoicing,
// gift cards, installments/layaway and delivery. Money is checked
// three ways per feature: derived balance, summary/drawer cash and
// the double-entry journal (trial balance + balance sheet).
const settings: Record<string, any> = {
	company: "Test Store",
	warehouse: "Main Store",
	priceList: "Retail",
	customer: "Walk-In",
	currency: "PKR",
	precision: 2,
	timezone: "Asia/Karachi",
	cash: "Cash",
	bank: "Bank transfer",
	taxId: "1234567-8",
	address: "Main Bazaar, Lahore",
	invoicePrefix: "S",
	paperWidth: "80",
	digitalMode: "off",
};
const admin = { id: "a1", name: "Admin", role: "admin" };
const cashier = { id: "c1", name: "Cashier", role: "cashier" };
const at = (day: number, hour = 10) => Date.UTC(2026, 0, day, hour);
const options = { cashMethod: "Cash", bankMethod: "Bank transfer" };

function freshBook(extraSettings: Record<string, any> = {}) {
	const cfg = { ...settings, ...extraSettings };
	const localState = { id: "co1", settings: cfg };
	let book: any = { company: "co1", revision: 0, entries: [] };
	const add = (kind: string, rows: any[], update = false) => {
		book = applyRows(
			book,
			{ kind, rows, update },
			localState,
			admin,
			at(1),
		);
		return book;
	};
	const act = (data: any, user: any = admin, when = at(5)) => {
		const result: any = bill(
			book,
			{ revision: book.revision, ...data },
			localState,
			user,
			when,
		);
		book = {
			company: "co1",
			revision: result.revision,
			entries: result.entries,
		};
		return result;
	};
	add("Items", [
		{ code: "TEA", name: "Tea", unit: "Pc", hsCode: "0902.3000" },
		{ code: "MILK", name: "Milk", unit: "Pc" },
	]);
	add("Prices", [
		{ list: "Retail", item: "TEA", unit: "Pc", rate: "1000" },
		{ list: "Retail", item: "MILK", unit: "Pc", rate: "500" },
	]);
	add("Customers", [
		{
			code: "C1",
			name: "Ali",
			phone: "03001234567",
			creditLimit: "10000",
			taxId: "35202-1234567-1",
		},
	]);
	add("Opening", [
		{
			reference: "O1",
			date: "2026-01-01",
			item: "TEA",
			unit: "Pc",
			quantity: "50",
		},
		{
			reference: "O2",
			date: "2026-01-01",
			item: "MILK",
			unit: "Pc",
			quantity: "50",
		},
	]);
	const sale = (overrides: any = {}) => ({
		customer: "C1",
		lines: [{ item: "TEA", unit: "Pc", quantity: "1" }],
		discount: "0",
		percent: false,
		tax: "0",
		cash: "1000",
		bank: "0",
		credit: false,
		...overrides,
	});
	return { cfg, localState, add, act, sale, book: () => book };
}
const balanced = (entries: any[]) => {
	expect(trialBalance(entries, 2, options).balanced).toBe(true);
	expect(balanceSheet(entries, 2, options).balanced).toBe(true);
};
const account = (entries: any[], name: string) =>
	accountBalances(entries, 2, options).find((row: any) => row.name === name)
		?.balance;

describe("customer quick add/edit (typeahead save path)", () => {
	it("lets a cashier add and auto-select a customer, preserving admin fields on edit", () => {
		const { act, book } = freshBook();
		const created = act(
			{ customerSave: { name: "Bilal", phone: "03219876543" } },
			cashier,
		);
		expect(created.customer.code).toMatch(/^CUST-/);
		expect(created.customer.list).toBe("Retail");
		// Edit cannot touch credit limit / opening balance / tax ID.
		const edited = act(
			{
				customerSave: {
					code: "C1",
					name: "Ali Raza",
					phone: "03000000000",
					creditLimit: "999999",
				},
			},
			cashier,
		);
		expect(edited.customer.name).toBe("Ali Raza");
		expect(edited.customer.creditLimit).toBe("10000");
		expect(edited.customer.taxId).toBe("35202-1234567-1");
		expect(
			book().entries.filter((r: any) => r.kind === "Customers"),
		).toHaveLength(2);
	});
});

describe("gift cards", () => {
	it("issues as liability, redeems partially, refund restores, journal + summary agree", () => {
		const { act, sale, book } = freshBook();
		const issued = act(
			{ giftIssue: { amount: "1500", method: "Cash", customer: "C1" } },
			cashier,
		);
		const code = issued.giftCard.code;
		expect(account(book().entries, "Gift Card Liability")).toBe(-1500);

		const sold = act({
			sale: sale({ cash: "300", giftCard: code, gift: "700" }),
		});
		expect(sold.receipt.gift).toBe(700);
		let card = giftCards(book().entries, 2, "2026-01-06")[0];
		expect(card.balance).toBe(800);
		expect(card.status).toBe("Active");
		expect(account(book().entries, "Gift Card Liability")).toBe(-800);
		const totals = summary(book().entries, 2).totals;
		expect(totals["Gift cards issued"]).toBe(1500);
		expect(totals["Gift cards redeemed"]).toBe(700);
		// Cash in drawer: 1500 issue + 300 tendered.
		expect(summary(book().entries, 2).methods).toEqual([
			{ method: "Cash", amount: 1800 },
		]);
		expect(receiptText(sold.receipt)).toContain("Gift card " + code);
		expect(receiptText(sold.receipt)).toContain("TOTAL 1000.00");

		// Over-redemption and blocked cards are refused.
		expect(() =>
			act({ sale: sale({ cash: "100", giftCard: code, gift: "900" }) }),
		).toThrow(/Gift card balance is only/);

		// Full refund restores the redeemed 700 to the card.
		const refunded = act(
			{
				refund: {
					original: sold.receipt.reference,
					quantities: ["1"],
					reason: "Changed mind",
				},
			},
			admin,
			at(6),
		);
		expect(refunded.receipt.gift).toBe(700);
		expect(refunded.receipt.cash).toBe(300);
		card = giftCards(book().entries, 2, "2026-01-07")[0];
		expect(card.balance).toBe(1500);
		expect(account(book().entries, "Gift Card Liability")).toBe(-1500);
		balanced(book().entries);
	});

	it("derives Exhausted/Expired/Blocked status and locks amount after issue", () => {
		const { act, add, sale, book } = freshBook();
		const issued = act({
			giftIssue: {
				code: "GC-X",
				amount: "100",
				method: "Cash",
				expiry: "2026-01-31",
			},
		});
		expect(giftCards(book().entries, 2, "2026-02-01")[0].status).toBe(
			"Expired",
		);
		expect(() =>
			act(
				{ sale: sale({ cash: "900", giftCard: "GC-X", gift: "100" }) },
				admin,
				at(5),
			),
		).not.toThrow();
		expect(giftCards(book().entries, 2, "2026-01-06")[0].status).toBe(
			"Exhausted",
		);
		const row = book().entries.find((r: any) => r.kind === "GiftCards");
		expect(() =>
			add("GiftCards", [{ ...row, amount: "999" }], true),
		).toThrow(/Only status can change/);
		expect(issued.giftCard.code).toBe("GC-X");
	});
});

describe("installments (qist)", () => {
	it("generates an exact schedule, allocates payments FIFO and flags overdue", () => {
		const schedule = installmentSchedule(
			100000n,
			3,
			"Monthly",
			"2026-01-31",
			2,
		);
		expect(schedule.map((r: any) => r.amount)).toEqual([
			"333.33",
			"333.33",
			"333.34",
		]);
		expect(schedule.map((r: any) => r.due)).toEqual([
			"2026-01-31",
			"2026-02-28",
			"2026-03-31",
		]);

		const { act, add, sale, book } = freshBook();
		const sold = act({
			sale: sale({
				cash: "0",
				credit: true,
				installment: {
					count: 2,
					frequency: "Monthly",
					firstDue: "2026-02-05",
				},
			}),
		});
		expect(sold.receipt.balance).toBe(1000);
		let plan = installments(book().entries, 2, "2026-01-06")[0];
		expect(plan.total).toBe("1000.00");
		expect(plan.schedule.map((r: any) => r.amount)).toEqual([500, 500]);
		expect(plan.status).toBe("Active");

		add("Payments", [
			{
				reference: "PAY-1",
				date: "2026-02-05",
				partyType: "Customer",
				party: "C1",
				amount: "500",
				method: "Cash",
				remarks: "Qist 1",
				plan: plan.reference,
			},
		]);
		plan = installments(book().entries, 2, "2026-03-10")[0];
		expect(plan.paid).toBe(500);
		expect(plan.remaining).toBe(500);
		expect(plan.overdueCount).toBe(1);
		expect(plan.overdueAmount).toBe(500);
		expect(plan.status).toBe("Overdue");
		expect(
			overdueInstallments(book().entries, 2, "2026-03-10"),
		).toHaveLength(1);
		expect(customerBalances(book().entries, 2).C1).toBe(500);
		balanced(book().entries);
	});

	it("refuses plans beyond the sale balance and wrong-party payments", () => {
		const { act, add, sale, book } = freshBook();
		const sold = act({ sale: sale({ cash: "400", credit: true }) });
		expect(() =>
			add("Installments", [
				{
					reference: "QIST-X",
					date: "2026-01-05",
					customer: "C1",
					saleRef: sold.receipt.reference,
					total: "700",
					count: "2",
					frequency: "Monthly",
					firstDue: "2026-02-05",
					status: "Active",
					data: "",
				},
			]),
		).toThrow(/cannot exceed the sale udhaar balance/);
		const plan = act({
			installmentCreate: {
				saleRef: sold.receipt.reference,
				count: 2,
				frequency: "Weekly",
				firstDue: "2026-01-12",
			},
		});
		expect(plan.plan.total).toBe("600.00");
		add("Customers", [{ code: "C2", name: "Other" }]);
		expect(() =>
			add("Payments", [
				{
					reference: "PAY-X",
					date: "2026-01-12",
					partyType: "Customer",
					party: "C2",
					amount: "100",
					method: "Cash",
					plan: plan.plan.reference,
				},
			]),
		).toThrow(/plan customer/);
		expect(book().entries.some((r: any) => r.kind === "Installments")).toBe(
			true,
		);
	});
});

describe("layaway", () => {
	it("holds with deposit liability and completes into a sale", () => {
		const { act, sale, book } = freshBook();
		expect(() =>
			act({
				layawayCreate: {
					customer: "C1",
					lines: [{ item: "TEA", unit: "Pc", quantity: "1" }],
					deposit: "1200",
					method: "Cash",
				},
			}),
		).toThrow(/Deposit cannot exceed/);
		const held = act({
			layawayCreate: {
				customer: "C1",
				lines: [{ item: "TEA", unit: "Pc", quantity: "1" }],
				discount: "0",
				percent: false,
				tax: "0",
				deposit: "400",
				method: "Cash",
			},
		});
		const ref = held.layaway.reference;
		expect(account(book().entries, "Layaway Deposits")).toBe(-400);
		expect(summary(book().entries, 2).totals["Layaway deposits"]).toBe(400);

		const sold = act({
			sale: sale({ cash: "600", layawayRef: ref, layawayAmount: "400" }),
		});
		expect(sold.receipt.layawayAmount).toBe(400);
		const row = layaways(book().entries, 2)[0];
		expect(row.status).toBe("Completed");
		expect(row.depositBalance).toBe(0);
		expect(account(book().entries, "Layaway Deposits")).toBe(0);
		// Cash: 400 deposit + 600 at completion.
		expect(summary(book().entries, 2).methods).toEqual([
			{ method: "Cash", amount: 1000 },
		]);
		balanced(book().entries);
	});

	it("cancel refunds cash or converts deposit to khata credit (admin only)", () => {
		const { act, sale, book } = freshBook();
		const held = act({
			layawayCreate: {
				customer: "C1",
				lines: [{ item: "MILK", unit: "Pc", quantity: "1" }],
				deposit: "200",
				method: "Cash",
			},
		});
		expect(() =>
			act(
				{
					layawayCancel: {
						reference: held.layaway.reference,
						resolution: "Refund",
					},
				},
				cashier,
			),
		).toThrow(/Administrator access/);
		act({
			layawayCancel: {
				reference: held.layaway.reference,
				resolution: "Refund",
				method: "Cash",
			},
		});
		expect(account(book().entries, "Layaway Deposits")).toBe(0);
		expect(summary(book().entries, 2).totals["Layaway refunds"]).toBe(200);
		expect(summary(book().entries, 2).methods).toEqual([
			{ method: "Cash", amount: 0 },
		]);

		// Credit conversion reduces the customer's khata balance.
		act({ sale: sale({ cash: "0", credit: true }) });
		const held2 = act({
			layawayCreate: {
				customer: "C1",
				lines: [{ item: "MILK", unit: "Pc", quantity: "1" }],
				deposit: "300",
				method: "Cash",
			},
		});
		act({
			layawayCancel: {
				reference: held2.layaway.reference,
				resolution: "Credit",
			},
		});
		expect(customerBalances(book().entries, 2).C1).toBe(700);
		expect(
			partyBalances(book().entries, 2, "2026-01-10").customers[0].balance,
		).toBe(700);
		expect(account(book().entries, "Layaway Deposits")).toBe(0);
		balanced(book().entries);
	});
});

describe("delivery", () => {
	it("books charges as income, tracks status, cancel reverses", () => {
		const { act, add, sale, book } = freshBook();
		const sold = act({
			sale: sale({
				delivery: {
					address: "Street 1, Lahore",
					rider: "Bilal",
					charges: "200",
					method: "Cash",
				},
			}),
		});
		expect(pendingDeliveries(book().entries)).toHaveLength(1);
		expect(account(book().entries, "Delivery Income")).toBe(-200);
		expect(summary(book().entries, 2).totals["Delivery charges"]).toBe(200);
		// Cash: 1000 sale + 200 charges.
		expect(summary(book().entries, 2).methods).toEqual([
			{ method: "Cash", amount: 1200 },
		]);
		const order = book().entries.find((r: any) => r.kind === "Delivery");
		add(
			"Delivery",
			[{ ...order, status: "Dispatched", statusDate: "2026-01-05" }],
			true,
		);
		add(
			"Delivery",
			[{ ...order, status: "Cancelled", statusDate: "2026-01-06" }],
			true,
		);
		expect(pendingDeliveries(book().entries)).toHaveLength(0);
		expect(account(book().entries, "Delivery Income")).toBe(0);
		expect(summary(book().entries, 2).totals["Delivery charges"]).toBe(0);
		// Delivery from the receipt after the sale.
		const again = act({
			deliveryCreate: {
				saleRef: sold.receipt.reference,
				address: "Street 2",
				rider: "",
				charges: "0",
				method: "Cash",
			},
		});
		expect(again.delivery.status).toBe("Pending");
		balanced(book().entries);
	});
});

describe("FBR/PRA digital invoicing", () => {
	it("queues every sale with payload + QR text and never blocks the sale", () => {
		const { act, sale, book, cfg } = freshBook({
			digitalMode: "FBR",
			digitalPosId: "POS-42",
			digitalEnvironment: "sandbox",
			digitalProvince: "PUNJAB",
		});
		const sold = act({ sale: sale({ tax: "18", cash: "1180" }) });
		const queue = book().entries.filter(
			(r: any) => r.kind === "DigitalInvoices",
		);
		expect(queue).toHaveLength(1);
		expect(queue[0].status).toBe("Pending");
		const payload = JSON.parse(queue[0].data);
		expect(payload.sellerNTNCNIC).toBe("1234567-8");
		expect(payload.buyerNTNCNIC).toBe("35202-1234567-1");
		expect(payload.buyerRegistrationType).toBe("Registered");
		expect(payload.invoiceRefNo).toBe(sold.receipt.reference);
		expect(payload.scenarioId).toBe("SN001");
		expect(payload.items[0].hsCode).toBe("0902.3000");
		expect(payload.items[0].salesTaxApplicable).toBe(180);
		expect(payload.items[0].totalValues).toBe(1180);
		const text = receiptText(sold.receipt);
		expect(text).toContain("FBR Digital Invoice");
		expect(text).toContain("POS ID POS-42");
		expect(text).toContain("TOTAL 1180.00");
		expect(text).not.toContain("digitalToken");
		expect(digitalQrText(sold.receipt, cfg)).toContain(
			"FBR|" + sold.receipt.reference,
		);
		expect(digitalEndpoint(cfg)).toBe(
			"https://gw.fbr.gov.pk/di_data/v1/di/postinvoicedata_sb",
		);
		balanced(book().entries);
	});

	it("builds PRA IMS payloads and submits gracefully without credentials/network", async () => {
		const { act, sale, cfg } = freshBook({
			digitalMode: "PRA",
			digitalPosId: "818383",
			digitalEnvironment: "production",
		});
		const sold = act({ sale: sale({ tax: "16", cash: "1160" }) });
		const payload = praPayload(sold.receipt, cfg, { phone: "0300" }, {});
		expect(payload.POSID).toBe("818383");
		expect(payload.USIN).toBe(sold.receipt.reference);
		expect(payload.TotalBillAmount).toBe(1160);
		expect(payload.TotalTaxCharged).toBe(160);
		expect(digitalEndpoint(cfg)).toBe(
			"https://ims.pral.com.pk/ims/production/api/Live/PostData",
		);
		// No token: clear message, no throw.
		const noToken = await submitDigitalInvoice({ settings: cfg, payload });
		expect(noToken.ok).toBe(false);
		expect(noToken.message).toMatch(/No PRA API token/);
		// Network failure: stays queued with a retry message.
		const offline = await submitDigitalInvoice({
			settings: { ...cfg, digitalToken: "secret-token" },
			payload,
			fetchImpl: async () => {
				throw Error("fetch failed");
			},
		});
		expect(offline.ok).toBe(false);
		expect(offline.message).toMatch(/stays queued/);
		// Authority success returns the invoice number.
		const ok = await submitDigitalInvoice({
			settings: { ...cfg, digitalToken: "secret-token" },
			payload,
			fetchImpl: async () =>
				({
					ok: true,
					status: 200,
					text: async () =>
						JSON.stringify({ Code: 100, InvoiceNumber: "PRA-123" }),
				}) as any,
		});
		expect(ok).toEqual({
			ok: true,
			authorityNumber: "PRA-123",
			message: "Submitted.",
		});
		const fbr = fbrPayload(
			sold.receipt,
			{ ...cfg, digitalMode: "FBR" },
			{},
			{},
		);
		expect(fbr.items[0].hsCode).toBe("0000.0000");
	});
});

describe("QR encoder", () => {
	it("produces a stable real QR matrix (decode-verified against zxing in development)", () => {
		const payload =
			"FBR|S-101|1234567-8|2026-12-29|1180.00|180.00|POS POS-42";
		const matrix = qrMatrix(payload);
		expect(matrix).toHaveLength(33);
		// Finder patterns in three corners.
		expect(matrix[0].slice(0, 7)).toEqual([
			true,
			true,
			true,
			true,
			true,
			true,
			true,
		]);
		expect(matrix[0].slice(-7)).toEqual([
			true,
			true,
			true,
			true,
			true,
			true,
			true,
		]);
		expect(matrix[32].slice(0, 7)).toEqual([
			true,
			true,
			true,
			true,
			true,
			true,
			true,
		]);
		const text = matrix
			.map((row) => row.map((v) => (v ? "1" : "0")).join(""))
			.join("/");
		let hash = 0;
		for (const ch of text) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
		expect(hash).toBe(1573952751);
		const svg = qrSvgPath(payload);
		expect(svg.size).toBe(41);
		expect(svg.path).toContain("M4 4h1v1h-1z");
		expect(() => qrMatrix("x".repeat(300))).toThrow(/too long/);
	});
});

describe("ERP filter + drawer", () => {
	it("keeps Phase 4C registers out of ERPNext and drawer cash correct", () => {
		const { act, sale, book } = freshBook({ digitalMode: "FBR" });
		act({ giftIssue: { amount: "500", method: "Cash" } });
		act({
			sale: sale({
				cash: "500",
				giftCard: book().entries.find(
					(r: any) => r.kind === "GiftCards",
				).code,
				gift: "500",
				delivery: {
					address: "Street 1",
					charges: "100",
					method: "Cash",
				},
			}),
		});
		const kinds = recordsForERP(book(), []).map((r: any) => r.kind);
		for (const kind of [
			"GiftCards",
			"Installments",
			"Layaway",
			"Delivery",
			"DigitalInvoices",
		])
			expect(kinds).not.toContain(kind);
		expect(kinds).toContain("Sale");
		// Drawer: open with 1000 float before the entries, expect
		// float + 500 gift issue + 500 cash + 100 delivery charges.
		const withShift = {
			...book(),
			entries: [
				{
					kind: "Open",
					reference: "D-0",
					date: "2026-01-05",
					method: "Cash",
					opening: 1000,
					by: "a1",
					created: at(5, 9),
				},
				...book().entries,
			],
		};
		expect(drawer(withShift, settings).expected).toBe(2100);
		balanced(book().entries);
	});
});
