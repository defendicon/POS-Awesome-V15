import { describe, expect, it } from "vitest";
import {
	generateKeyPairSync,
	sign,
	verify,
	createPublicKey,
} from "node:crypto";
import {
	canSaveKindLicensed,
	canUseModule,
	coreModules,
	decodeToken,
	licenseState,
	verifyToken,
} from "../src/offline/terminal/license.mjs";
import { permissionModules } from "../src/offline/terminal/permissions.mjs";
import { standalone } from "../src/offline/terminal/standalone.mjs";

// Phase 4F: subscription licensing. Tokens are Ed25519-signed by the
// portal; here a throwaway keypair stands in for it and the verifier
// is the same shape the desktop host injects.
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeyB64 = publicKey
	.export({ type: "spki", format: "der" })
	.toString("base64");
const verifyLicense = (
	message: Uint8Array,
	signature: Uint8Array,
	pub: string,
) =>
	verify(
		null,
		Buffer.from(message),
		createPublicKey({
			key: Buffer.from(pub, "base64"),
			format: "der",
			type: "spki",
		}),
		Buffer.from(signature),
	);
const DAY = 86400000;
const now = Date.UTC(2026, 0, 15, 10);
function token(modules: string[], expiry = now + 365 * DAY, plan = "Pro") {
	const payload = {
		v: 1,
		customer: "Ali Traders",
		plan,
		modules,
		expiry,
		issuedAt: now,
		keyId: "k1",
	};
	const segment = Buffer.from(JSON.stringify(payload)).toString("base64url");
	const signature = sign(null, Buffer.from(segment), privateKey).toString(
		"base64url",
	);
	return segment + "." + signature;
}
const licensed = (modules: string[], extra: Record<string, any> = {}) => ({
	licenseToken: token(modules),
	licenseLastVerifiedAt: new Date(now).toISOString(),
	...extra,
});

describe("license token verification", () => {
	it("accepts a portal-signed token and rejects tampering", () => {
		const good = token(["inventory", "reports"]);
		expect(verifyToken(good, verifyLicense, publicKeyB64)).toMatchObject({
			plan: "Pro",
			customer: "Ali Traders",
			modules: ["inventory", "reports"],
		});
		// Flip the payload to claim every module: signature must fail.
		const payload = decodeToken(good)!.payload;
		const forged =
			Buffer.from(
				JSON.stringify({ ...payload, modules: permissionModules }),
			).toString("base64url") +
			"." +
			good.split(".")[1];
		expect(verifyToken(forged, verifyLicense, publicKeyB64)).toBeNull();
		expect(
			verifyToken("not-a-token", verifyLicense, publicKeyB64),
		).toBeNull();
		expect(verifyToken(good, undefined, publicKeyB64)).toBeNull();
		// Unknown module ids in a signed payload are dropped, not trusted.
		const odd = token(["inventory", "bogus-module"]);
		expect(verifyToken(odd, verifyLicense, publicKeyB64)?.modules).toEqual([
			"inventory",
		]);
	});
});

describe("license state: trial, grace, expiry, revoke", () => {
	it("defaults to trial with full access (existing stores unbroken)", () => {
		const state = licenseState({}, now, verifyLicense, publicKeyB64);
		expect(state.status).toBe("trial");
		expect(state.modules).toEqual(permissionModules);
	});

	it("active plan entitles core plus plan modules only", () => {
		const state = licenseState(
			licensed(["inventory", "parties"]),
			now,
			verifyLicense,
			publicKeyB64,
		);
		expect(state.status).toBe("active");
		expect(state.plan).toBe("Pro");
		expect(state.modules).toEqual(
			expect.arrayContaining([...coreModules, "inventory", "parties"]),
		);
		expect(canUseModule(state, "billing")).toBe(true);
		expect(canUseModule(state, "hr")).toBe(false);
		expect(state.graceDaysLeft).toBe(14);
		expect(state.daysToExpiry).toBe(365);
	});

	it("14-day offline grace counts down, then degrades to core only", () => {
		const settings = licensed(["inventory", "hr"]);
		const day13 = licenseState(
			settings,
			now + 13 * DAY,
			verifyLicense,
			publicKeyB64,
		);
		expect(day13.status).toBe("active");
		expect(day13.graceDaysLeft).toBe(1);
		const day15 = licenseState(
			settings,
			now + 15 * DAY,
			verifyLicense,
			publicKeyB64,
		);
		expect(day15.status).toBe("degraded");
		expect(day15.modules).toEqual(coreModules);
		expect(canUseModule(day15, "billing")).toBe(true);
	});

	it("expired and revoked degrade to core; forged token is invalid", () => {
		const expired = licenseState(
			{
				licenseToken: token(["inventory"], now - DAY),
				licenseLastVerifiedAt: new Date(now).toISOString(),
			},
			now,
			verifyLicense,
			publicKeyB64,
		);
		expect(expired.status).toBe("expired");
		expect(expired.modules).toEqual(coreModules);

		const revoked = licenseState(
			licensed(["inventory"], { licenseRevoked: true }),
			now,
			verifyLicense,
			publicKeyB64,
		);
		expect(revoked.status).toBe("revoked");
		expect(revoked.modules).toEqual(coreModules);

		const forged = licenseState(
			{
				licenseToken: token(["inventory"]).replace(/^./, "A"),
				licenseLastVerifiedAt: new Date(now).toISOString(),
			},
			now,
			verifyLicense,
			publicKeyB64,
		);
		expect(forged.status).toBe("invalid");
		expect(forged.modules).toEqual(coreModules);
	});

	it("kind gating reuses the permission kind -> module map", () => {
		const state = licenseState(
			licensed(["inventory"]),
			now,
			verifyLicense,
			publicKeyB64,
		);
		expect(canSaveKindLicensed(state, "Items")).toBe(true);
		expect(canSaveKindLicensed(state, "Employees")).toBe(false);
		// Suppliers live in Purchases and Parties; neither entitled here.
		expect(canSaveKindLicensed(state, "Suppliers")).toBe(false);
		const parties = licenseState(
			licensed(["parties"]),
			now,
			verifyLicense,
			publicKeyB64,
		);
		expect(canSaveKindLicensed(parties, "Suppliers")).toBe(true);
	});
});

describe("standalone license op + entitlement gating", () => {
	function host() {
		let workspace: any = null;
		let book: any = { company: "", revision: 0, entries: [] };
		let counter = 0;
		let clock = now;
		const app = standalone({
			load: async () =>
				workspace
					? { revision: workspace.revision, value: workspace.value }
					: null,
			save: async (revision: number, value: any) => {
				workspace = {
					revision: revision + 1,
					value: structuredClone(value),
				};
			},
			readBook: async () => structuredClone(book),
			writeBook: async (next: any) => {
				book = structuredClone(next);
			},
			createPin: async (pin: string) => ({ salt: "s", hash: pin }),
			verifyPin: async (pin: string, stored: any) => stored.hash === pin,
			verifyLicense,
			licensePublicKey: publicKeyB64,
			generate: () => "id-" + ++counter,
			now: () => clock,
		});
		return {
			run: app.run,
			setClock: (value: number) => (clock = value),
			book: () => book,
		};
	}
	const setupSettings = {
		company: "Test Store",
		warehouse: "Main Store",
		priceList: "Retail",
		customer: "Walk-In",
		currency: "PKR",
		precision: 2,
		timezone: "Asia/Karachi",
		cash: "Cash",
		bank: "Bank transfer",
	};

	it("trial -> activate -> gated writes -> billing still works -> deactivate", async () => {
		const { run, setClock } = host();
		const view: any = await run({
			op: "setup",
			name: "Admin",
			pin: "123456",
			settings: setupSettings,
		});
		expect(view.license.status).toBe("trial");
		expect(view.license.modules).toEqual(permissionModules);
		expect(view.settings.licenseServerUrl).toBe("");

		// Seed an item + stock in trial mode.
		await run({
			op: "records",
			kind: "Items",
			rows: [{ code: "TEA", name: "Tea", unit: "Pc" }],
			revision: 0,
		});
		await run({
			op: "records",
			kind: "Prices",
			rows: [{ list: "Retail", item: "TEA", unit: "Pc", rate: "100" }],
			revision: 1,
		});
		await run({
			op: "records",
			kind: "Opening",
			rows: [
				{
					reference: "O1",
					date: "2026-01-15",
					item: "TEA",
					unit: "Pc",
					quantity: "10",
				},
			],
			revision: 2,
		});

		// A forged token cannot activate.
		await expect(
			run({
				op: "license",
				action: "activate",
				key: "XXXX-XXXX",
				serverUrl: "https://license.example.com",
				token: token(["inventory"]).replace(/^./, "A"),
			}),
		).rejects.toThrow(/could not be verified/);

		// Activate a plan with Inventory only (no HR, no Operations,
		// no Quotations, no Shift).
		const active: any = await run({
			op: "license",
			action: "activate",
			key: "XXXX-XXXX-XXXX-XXXX",
			deviceId: "device-1",
			serverUrl: "https://license.example.com/",
			token: token(["inventory"]),
		});
		expect(active.license.status).toBe("active");
		expect(active.license.plan).toBe("Pro");
		expect(active.settings.licenseServerUrl).toBe(
			"https://license.example.com",
		);
		expect(active.settings.licenseDeviceId).toBe("device-1");

		// The settings form cannot forge license fields (preserve).
		const saved: any = await run({
			op: "settings",
			settings: {
				...active.settings,
				licenseToken: token(
					permissionModules,
					now + 999 * DAY,
					"Forged",
				),
				licenseRevoked: false,
			},
		});
		expect(saved.license.plan).toBe("Pro");
		expect(saved.license.modules).not.toContain("hr");

		// Non-entitled kind writes are blocked; entitled ones pass.
		await expect(
			run({
				op: "records",
				kind: "Employees",
				rows: [
					{
						code: "E1",
						name: "Ali",
						salary: "1000",
						status: "Active",
					},
				],
				revision: 3,
			}),
		).rejects.toThrow(/not included in your subscription/);
		const items: any = await run({
			op: "records",
			kind: "Items",
			rows: [{ code: "SUGAR", name: "Sugar", unit: "Pc" }],
			revision: 3,
		});
		expect(items.revision).toBe(4);

		// Quotes and gift cards gate; a plain sale never does.
		await expect(
			run({
				op: "billing",
				quote: {
					customer: "",
					lines: [{ item: "TEA", unit: "Pc", quantity: "1" }],
					discount: "0",
					percent: false,
					tax: "0",
				},
			}),
		).rejects.toThrow(/Quotations is not included/);
		await expect(
			run({
				op: "billing",
				giftIssue: { amount: "500", method: "Cash" },
			}),
		).rejects.toThrow(/Operations is not included/);
		await expect(run({ op: "drawer" })).rejects.toThrow(
			/Shift is not included/,
		);
		const sale: any = await run({
			op: "billing",
			revision: 4,
			sale: {
				customer: "",
				lines: [{ item: "TEA", unit: "Pc", quantity: "2" }],
				discount: "0",
				percent: false,
				tax: "0",
				cash: "",
				bank: "0",
			},
		});
		expect(sale.receipt.total).toBe(200);

		// Past the 14-day grace: degraded, billing still works.
		setClock(now + 15 * DAY);
		const degradedSale: any = await run({
			op: "billing",
			revision: 5,
			sale: {
				customer: "",
				lines: [{ item: "TEA", unit: "Pc", quantity: "1" }],
				discount: "0",
				percent: false,
				tax: "0",
				cash: "",
				bank: "0",
			},
		});
		expect(degradedSale.receipt.total).toBe(100);
		await expect(
			run({
				op: "records",
				kind: "Items",
				rows: [{ code: "RICE", name: "Rice", unit: "Pc" }],
				revision: 5,
			}),
		).rejects.toThrow(/not included in your subscription/);

		// Refresh restores entitlements; revoke degrades; deactivate
		// returns to trial/full access.
		const refreshed: any = await run({
			op: "license",
			action: "refresh",
			token: token(["inventory", "hr"]),
		});
		expect(refreshed.license.status).toBe("active");
		expect(refreshed.license.modules).toContain("hr");
		const revoked: any = await run({ op: "license", action: "revoked" });
		expect(revoked.license.status).toBe("revoked");
		expect(revoked.license.modules).toEqual(coreModules);
		const trial: any = await run({ op: "license", action: "deactivate" });
		expect(trial.license.status).toBe("trial");
		expect(trial.license.modules).toEqual(permissionModules);
		expect(trial.settings.licenseKey).toBe("");
	});
});
