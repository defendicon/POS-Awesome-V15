import { describe, expect, it } from "vitest";
import { applyRows, inventory } from "../src/offline/terminal/records.mjs";
import { bill } from "../src/offline/terminal/billing.mjs";
import {
	batchStock,
	expiryAlerts,
	serialRegister,
	warehouseStock,
} from "../src/offline/terminal/inventoryCore.mjs";
import { branchSales, stockReport } from "../src/offline/terminal/reports.mjs";
import { journalEntries } from "../src/offline/terminal/accounting.mjs";
import { recordsForERP } from "../src/offline/terminal/erpLink.mjs";

// Phase 4 slice 2: batch/expiry FEFO, serial numbers, multi-warehouse
// transfers, multi-branch tags and manufacturing/BOM. Everything is
// optional; the regression test at the end pins the old behaviour.
const state: any = {
	id: "company-1",
	settings: {
		precision: 2,
		cash: "Cash",
		bank: "Bank transfer",
		priceList: "Retail",
		customer: "Walk-in",
		company: "Test Store",
		warehouse: "Main Store",
		currency: "PKR",
		timezone: "Asia/Karachi",
		allowNegativeStock: false,
		defaultWarehouse: "Main",
		defaultBranch: "",
	},
};
const admin: any = { id: "admin", name: "Admin", role: "admin" };
const at = (day: number) => Date.UTC(2026, 0, day, 12);

function makeBook() {
	let book: any = { company: state.id, revision: 0, entries: [] };
	const add = (kind: string, rows: any[], update = false) => {
		book = applyRows(book, { kind, rows, update }, state, admin, at(1));
		return book;
	};
	const sell = (sale: any, day = 10) => {
		const result: any = bill(
			book,
			{ revision: book.revision, sale },
			state,
			admin,
			at(day),
		);
		book = { company: state.id, revision: result.revision, entries: result.entries };
		return book.entries.at(-1);
	};
	add("Items", [
		{ code: "MILK", name: "Milk", unit: "Pc" },
		{
			code: "PHONE",
			name: "Phone",
			unit: "Pc",
			serialTracked: "Yes",
			warrantyMonths: "12",
		},
		{ code: "FLOUR", name: "Flour", unit: "Kg" },
		{ code: "BREAD", name: "Bread", unit: "Pc" },
		{ code: "TEA", name: "Tea", unit: "Pc" },
	]);
	add("Suppliers", [{ code: "SUP", name: "Supplier" }]);
	add("Warehouses", [{ code: "GODOWN", name: "Godown" }]);
	add("Branches", [
		{ code: "NORTH", name: "North" },
		{ code: "SOUTH", name: "South" },
	]);
	add("Prices", [
		{ item: "MILK", unit: "Pc", rate: "100" },
		{ item: "PHONE", unit: "Pc", rate: "5000" },
		{ item: "BREAD", unit: "Pc", rate: "200" },
		{ item: "TEA", unit: "Pc", rate: "50" },
	]);
	return { add, sell, book: () => book };
}
const purchase = (over: any) => ({
	reference: "P1",
	date: "2026-01-01",
	supplier: "SUP",
	item: "MILK",
	unit: "Pc",
	quantity: "10",
	rate: "60",
	paid: "0",
	method: "Cash",
	...over,
});
const saleInput = (lines: any[], over: any = {}) => ({
	customer: "",
	lines,
	discount: "0",
	percent: false,
	tax: "0",
	cash: "",
	bank: "0",
	...over,
});

describe("batch/expiry FEFO", () => {
	it("allocates earliest expiry first and records consumption on the sale line", () => {
		const { add, sell, book } = makeBook();
		add("Purchases", [
			purchase({ batch: "B-LATE", expiry: "2026-03-01" }),
		]);
		add("Purchases", [
			purchase({
				reference: "P2",
				date: "2026-01-02",
				batch: "B-EARLY",
				expiry: "2026-01-20",
			}),
		]);
		add("Purchases", [
			purchase({ reference: "P3", date: "2026-01-02", quantity: "5" }),
		]);
		const receipt = sell(
			saleInput([{ item: "MILK", unit: "Pc", quantity: "22" }]),
		);
		expect(receipt.lines[0].batches).toEqual([
			{ batch: "B-EARLY", expiry: "2026-01-20", quantity: 10 },
			{ batch: "B-LATE", expiry: "2026-03-01", quantity: 10 },
			{ batch: "", expiry: "", quantity: 2 },
		]);
		// Unbatched remainder (5 - 2) is not a batch row; total is 3.
		expect(batchStock(book().entries, "2026-01-10")).toEqual([]);
		expect(
			inventory(book().entries).Inventory.find((r: any) => r.item === "MILK")
				.quantity,
		).toBe(3);
	});

	it("buckets expiry alerts: expired and expiring within 30 days", () => {
		const { add, book } = makeBook();
		add("Opening", [
			{
				reference: "O1",
				date: "2026-01-01",
				item: "MILK",
				unit: "Pc",
				quantity: "4",
				batch: "OLD",
				expiry: "2026-01-05",
			},
			{
				reference: "O2",
				date: "2026-01-01",
				item: "TEA",
				unit: "Pc",
				quantity: "6",
				batch: "SOON",
				expiry: "2026-02-01",
			},
			{
				reference: "O3",
				date: "2026-01-01",
				item: "BREAD",
				unit: "Pc",
				quantity: "6",
				batch: "FRESH",
				expiry: "2026-06-01",
			},
		]);
		const alerts = expiryAlerts(book().entries, "2026-01-10");
		expect(alerts.map((r: any) => [r.batch, r.status])).toEqual([
			["OLD", "Expired"],
			["SOON", "Expiring soon"],
		]);
		const lots = batchStock(book().entries, "2026-01-10");
		expect(lots.find((r: any) => r.batch === "FRESH").status).toBe("OK");
	});

	it("returns bring the original batches back into stock", () => {
		const { add, sell, book } = makeBook();
		add("Purchases", [purchase({ batch: "B1", expiry: "2026-02-01" })]);
		const receipt = sell(
			saleInput([{ item: "MILK", unit: "Pc", quantity: "6" }]),
		);
		const result: any = bill(
			book(),
			{
				revision: book().revision,
				refund: {
					original: receipt.reference,
					quantities: ["4"],
					reason: "Damaged",
				},
			},
			state,
			admin,
			at(11),
		);
		const lots = batchStock(result.entries, "2026-01-11");
		expect(lots).toHaveLength(1);
		expect(lots[0].quantity).toBe(8);
	});
});

describe("serial numbers", () => {
	it("requires serials, enforces uniqueness and tracks sale + warranty", () => {
		const { add, sell, book } = makeBook();
		expect(() =>
			add("Purchases", [
				purchase({ item: "PHONE", quantity: "2", rate: "3000" }),
			]),
		).toThrow(/serial/i);
		add("Purchases", [
			purchase({
				item: "PHONE",
				quantity: "2",
				rate: "3000",
				serials: "SN1,SN2",
			}),
		]);
		expect(() =>
			add("Purchases", [
				purchase({
					reference: "P2",
					item: "PHONE",
					quantity: "1",
					rate: "3000",
					serials: "SN2",
				}),
			]),
		).toThrow(/already recorded/);
		expect(() =>
			sell(saleInput([{ item: "PHONE", unit: "Pc", quantity: "1" }])),
		).toThrow(/serial/i);
		sell(
			saleInput([
				{ item: "PHONE", unit: "Pc", quantity: "1", serials: "SN1" },
			]),
		);
		const register = serialRegister(book().entries);
		expect(register.map((r: any) => [r.serial, r.status])).toEqual([
			["SN1", "Sold"],
			["SN2", "In stock"],
		]);
		expect(register[0].warrantyUntil).toBe("2027-01-10");
		expect(() =>
			sell(
				saleInput([
					{ item: "PHONE", unit: "Pc", quantity: "1", serials: "SN1" },
				]),
				11,
			),
		).toThrow(/not in stock/);
	});
});

describe("multi-warehouse and transfers", () => {
	it("moves stock between warehouses, batches included, totals unchanged", () => {
		const { add, sell, book } = makeBook();
		add("Purchases", [
			purchase({ batch: "B1", expiry: "2026-02-01", warehouse: "GODOWN" }),
		]);
		// Cannot sell godown stock from Main.
		expect(() =>
			sell(saleInput([{ item: "MILK", unit: "Pc", quantity: "1" }])),
		).toThrow(/Negative stock.*Main/);
		add("Transfers", [
			{
				reference: "T1",
				date: "2026-01-03",
				item: "MILK",
				unit: "Pc",
				quantity: "6",
				fromWarehouse: "GODOWN",
				toWarehouse: "Main",
			},
		]);
		const byWarehouse = warehouseStock(book().entries).filter(
			(r: any) => r.item === "MILK",
		);
		expect(
			byWarehouse.map((r: any) => [r.warehouse, r.quantity]).sort(),
		).toEqual([
			["GODOWN", 4],
			["Main", 6],
		]);
		expect(
			batchStock(book().entries, "2026-01-10").map((r: any) => [
				r.warehouse,
				r.quantity,
			]),
		).toEqual([
			["GODOWN", 4],
			["Main", 6],
		]);
		expect(
			inventory(book().entries).Inventory.find((r: any) => r.item === "MILK")
				.quantity,
		).toBe(10);
		expect(() =>
			add("Transfers", [
				{
					reference: "T2",
					date: "2026-01-04",
					item: "MILK",
					unit: "Pc",
					quantity: "99",
					fromWarehouse: "Main",
					toWarehouse: "GODOWN",
				},
			]),
		).toThrow(/Negative stock/);
		// Selling from the godown explicitly works.
		const receipt = sell(
			saleInput([{ item: "MILK", unit: "Pc", quantity: "4" }], {
				warehouse: "GODOWN",
			}),
		);
		expect(receipt.stockWarehouse).toBe("GODOWN");
		expect(receipt.lines[0].batches).toEqual([
			{ batch: "B1", expiry: "2026-02-01", quantity: 4 },
		]);
	});
});

describe("multi-branch", () => {
	it("splits sales/purchases by branch and sums to consolidated", () => {
		const { add, sell, book } = makeBook();
		add("Purchases", [purchase({ branch: "NORTH" })]);
		add("Purchases", [
			purchase({ reference: "P2", quantity: "10", branch: "SOUTH" }),
		]);
		sell(
			saleInput([{ item: "MILK", unit: "Pc", quantity: "2" }], {
				branch: "NORTH",
			}),
		);
		sell(
			saleInput([{ item: "MILK", unit: "Pc", quantity: "3" }], {
				branch: "SOUTH",
			}),
			11,
		);
		sell(saleInput([{ item: "MILK", unit: "Pc", quantity: "1" }]), 12);
		const rows = branchSales(book().entries, 2);
		const byBranch = Object.fromEntries(
			rows.map((r: any) => [r.branch, r]),
		);
		expect(byBranch.NORTH.netSales).toBe(200);
		expect(byBranch.SOUTH.netSales).toBe(300);
		expect(byBranch[""].netSales).toBe(100);
		expect(byBranch.NORTH.purchases).toBe(600);
		expect(rows.reduce((n: number, r: any) => n + r.netSales, 0)).toBe(600);
		expect(() =>
			sell(
				saleInput([{ item: "MILK", unit: "Pc", quantity: "1" }], {
					branch: "EAST",
				}),
				13,
			),
		).toThrow(/Unknown branch/);
	});
});

describe("manufacturing / BOM", () => {
	it("consumes components, produces finished stock at rolled-up cost", () => {
		const { add, book } = makeBook();
		add("Purchases", [
			purchase({ item: "FLOUR", unit: "Kg", quantity: "100", rate: "50" }),
		]);
		add("BOMs", [
			{
				code: "BOM-BREAD",
				name: "Bread recipe",
				item: "BREAD",
				unit: "Pc",
				quantity: "10",
				data: JSON.stringify([
					{ item: "FLOUR", unit: "Kg", quantity: "5" },
				]),
			},
		]);
		add("Production", [
			{
				reference: "PR1",
				date: "2026-01-05",
				bom: "BOM-BREAD",
				item: "BREAD",
				unit: "Pc",
				quantity: "20",
				batch: "BR1",
				expiry: "2026-01-08",
			},
		]);
		const stock = Object.fromEntries(
			inventory(book().entries).Inventory.map((r: any) => [
				r.item,
				r.quantity,
			]),
		);
		expect(stock.FLOUR).toBe(90);
		expect(stock.BREAD).toBe(20);
		const report = stockReport(book().entries, 2);
		const bread = report.find((r: any) => r.item === "BREAD");
		expect(bread.avgCost).toBe(25);
		expect(bread.value).toBe(500);
		expect(report.find((r: any) => r.item === "FLOUR").value).toBe(4500);
		// Journal: Dr Inventory finished / Cr Inventory components, net 0.
		const lines = journalEntries(book().entries, 2, {
			cashMethod: "Cash",
			bankMethod: "Bank transfer",
		}).filter((r: any) => r.kind === "Production");
		expect(lines.map((r: any) => [r.debit, r.credit])).toEqual([
			[500, 0],
			[0, 500],
		]);
		expect(() =>
			add("Production", [
				{
					reference: "PR2",
					date: "2026-01-06",
					bom: "BOM-BREAD",
					item: "BREAD",
					unit: "Pc",
					quantity: "10000",
				},
			]),
		).toThrow(/Not enough FLOUR/);
	});
});

describe("regression: non-batch default-warehouse flow", () => {
	it("keeps stock totals, sale shape and ERP payload as before", () => {
		const { add, sell, book } = makeBook();
		add("Opening", [
			{
				reference: "O1",
				date: "2026-01-01",
				item: "TEA",
				unit: "Pc",
				quantity: "10",
			},
		]);
		add("Purchases", [
			purchase({ item: "TEA", quantity: "10", rate: "20", paid: "200" }),
		]);
		const receipt = sell(
			saleInput([{ item: "TEA", unit: "Pc", quantity: "3" }]),
		);
		expect(receipt.total).toBe(150);
		expect(receipt.lines[0].batches).toBeUndefined();
		expect(receipt.lines[0].serials).toBeUndefined();
		expect(receipt.stockWarehouse).toBe("Main");
		expect(
			inventory(book().entries).Inventory.find((r: any) => r.item === "TEA")
				.quantity,
		).toBe(17);
		expect(batchStock(book().entries, "2026-01-10")).toEqual([]);
		expect(serialRegister(book().entries)).toEqual([]);
		const erp = recordsForERP(book(), []);
		expect(
			erp.some((r: any) =>
				["Warehouses", "Branches", "Transfers", "BOMs", "Production"].includes(
					r.kind,
				),
			),
		).toBe(false);
		const erpPurchase = erp.find((r: any) => r.kind === "Purchases");
		expect(Object.keys(erpPurchase.lines[0]).sort()).toEqual(
			["item", "quantity", "rate", "received", "total", "unit"].sort(),
		);
	});
});
