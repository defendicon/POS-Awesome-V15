import { describe, expect, it, vi } from "vitest";
import { createReplay, deliver } from "../src/offline/terminal/replay";
const id = "inv-one";
const invoice = { doctype: "Sales Invoice", name: "S-12", docstatus: 1 };
function setup() {
	const stored: any = {
		own: true,
		attempts: 0,
		journal: { state: "pending" },
		invoice: {
			posa_client_request_id: id,
			company: "C",
			pos_profile: "P",
			posting_time: "12:34:56",
		},
		data: { client_request_id: id },
	};
	const status: any = {
		client_request_id: id,
		user: "terminal",
		csrf_token: "token",
		missing: true,
	};
	const register = {
		sales: [stored],
		claim: vi.fn(() => true),
		finish: vi.fn(),
	};
	const call = vi.fn(async (op: string) =>
		op === "probe" ? status : { invoice, client_request_id: id },
	);
	const args = {
		register,
		read: async () => register,
		sale: stored,
		meta: { user: "terminal", opening: "shift" },
		generation: "g",
		call,
		check: () => {},
		now: () => 10,
		token: "lease",
		generate: () => "lease",
	};
	return { stored, status, register, call, args };
}
describe("native invoice replay", () => {
	it("preflights before posting with original identity, grant body and original time", async () => {
		const { args, register, stored, call } = setup();
		await deliver(args);
		expect(call).toHaveBeenNthCalledWith(
			2,
			"submit",
			{
				client_request_id: id,
				invoice: stored.invoice,
				data: stored.data,
			},
			"token",
		);
		expect(register.finish).toHaveBeenCalledWith(
			id,
			"lease",
			expect.objectContaining({
				state: "submitted",
				erp: "S-12",
				generation: "g",
			}),
		);
	});
	it("keeps existing drafts, ledger-only results and cancelled records for review", async () => {
		for (const existing of [
			null,
			{ ...invoice, docstatus: 0 },
			{ ...invoice, docstatus: 2 },
		]) {
			const { args, status, register, call } = setup();
			Object.assign(status, { missing: false, invoice: existing });
			await deliver(args);
			expect(call).toHaveBeenCalledTimes(1);
			expect(register.finish).toHaveBeenCalledWith(
				id,
				"lease",
				expect.objectContaining({ state: "review" }),
			);
		}
	});
	it("does not acknowledge a draft, wrong ID or business rejection", async () => {
		for (const result of [
			{ client_request_id: id, invoice: { ...invoice, docstatus: 0 } },
			{ client_request_id: "other", invoice },
			null,
		]) {
			const { call, args, status, register } = setup();
			call.mockResolvedValueOnce(status);
			if (result) call.mockResolvedValueOnce(result);
			else
				call.mockRejectedValueOnce(
					Object.assign(Error("denied"), { review: true }),
				);
			await deliver(args);
			expect(register.finish).toHaveBeenCalledWith(
				id,
				"lease",
				expect.objectContaining({ state: "review" }),
			);
		}
	});
	it("stops on changed user without any claim", async () => {
		const { args, status, register } = setup();
		status.user = "other";
		expect(await createReplay(args)("timer")).toEqual({ state: "auth" });
		expect(register.claim).not.toHaveBeenCalled();
	});
	it("serializes reconnect and manual retry, ignoring live leases and other scopes", async () => {
		const { args, call, register, stored } = setup();
		const run = createReplay(args);
		await Promise.all([run("online_resume"), run("user_action", id)]);
		expect(call).toHaveBeenCalledTimes(2);
		stored.expires = 11;
		await run("timer");
		stored.expires = 0;
		stored.own = false;
		await run("timer");
		expect(register.claim).toHaveBeenCalledTimes(1);
	});
	it("resolves a lost response after restart with no second POST", async () => {
		const { args, status, call, register } = setup();
		call.mockResolvedValueOnce(status).mockRejectedValueOnce(Error("lost"));
		expect(await createReplay(args)("timer")).toEqual({ state: "waiting" });
		expect(register.finish).toHaveBeenCalledWith(
			id,
			"lease",
			expect.objectContaining({ state: "uncertain" }),
		);
		Object.assign(status, { missing: false, invoice });
		await createReplay(args)("online_resume");
		expect(call.mock.calls.filter(([op]) => op === "submit")).toHaveLength(
			1,
		);
		expect(register.finish).toHaveBeenLastCalledWith(
			id,
			"lease",
			expect.objectContaining({ state: "submitted", erp: "S-12" }),
		);
	});
});

it("matches POS Invoice probes and acknowledgements to the queued type", async () => {
	const { args, stored, register, call, status } = setup();
	stored.invoice.doctype = "POS Invoice";
	status.invoice = invoice;
	await deliver(args);
	expect(call).toHaveBeenCalledTimes(1);
	expect(call).toHaveBeenCalledWith(
		"probe",
		expect.objectContaining({ document_type: "POS Invoice" }),
	);
	expect(register.finish.mock.calls[0][2].state).toBe("review");
	status.invoice = { ...invoice, doctype: "POS Invoice" };
	await deliver(args);
	expect(register.finish.mock.calls[1][2].state).toBe("submitted");
});

it("never probes or posts a mismatched original opening, including exchanges", async () => {
	const { args, stored, register, call } = setup();
	stored.invoice.posa_pos_opening_shift = "other";
	expect(await createReplay(args)("timer")).toEqual({ state: "shiftReview" });
	stored.invoice.posa_pos_opening_shift = "shift";
	stored.exchangeRequest = { credit: { posa_pos_opening_shift: "other" } };
	expect(await createReplay(args)("timer")).toEqual({ state: "shiftReview" });
	expect(call).not.toHaveBeenCalled();
	expect(register.claim).not.toHaveBeenCalled();
});
