import { uploadShift } from "./shifts";
import { getSubmittedInvoice } from "../invoiceAcknowledgement";
import { SyncCoordinator } from "../sync/CoordinatorCore";
import { getSyncResourceDefinitions } from "../sync/resourceRegistry";

type Row = Record<string, any>;
function validate(result: Row, id: string, type: string) {
	if (result?.client_request_id !== id)
		throw Object.assign(Error("Request mismatch"), { review: true });
	const invoice = getSubmittedInvoice(result);
	return invoice?.doctype === type &&
		typeof invoice.name === "string" &&
		invoice.name.trim()
		? invoice.name
		: null;
}
export async function deliver({
	register,
	sale,
	meta,
	generation,
	call,
	check,
	now,
	token,
}: Row) {
	const { invoice, data, attempts, journal } = sale;
	const id = invoice.posa_client_request_id;
	if (
		!sale.own ||
		!id ||
		journal.state === "submitted" ||
		sale.expires > now()
	)
		return;
	const type = invoice.doctype || "Sales Invoice";
	if (!["Sales Invoice", "POS Invoice"].includes(type))
		throw Error("Invalid invoice type.");
	const client_request_id = id;
	const pair = sale.exchangeRequest;
	// Older snapshots may only carry the opening in their scoped metadata.
	for (const row of [invoice, data, pair?.sale, pair?.credit]) {
		if (
			row?.posa_pos_opening_shift &&
			row.posa_pos_opening_shift !== meta.opening
		)
			throw Object.assign(Error("Invoice opening changed."), {
				review: true,
			});
	}
	const status = pair
		? await call("handover")
		: await call("probe", {
				client_request_id,
				company: invoice.company,
				pos_profile: invoice.pos_profile,
				opening: meta.opening,
				document_type: type,
			});
	check();
	if (
		status?.user !== meta.user ||
		!status.csrf_token ||
		(pair
			? status.opening !== meta.opening ||
				status.profile !== invoice.pos_profile ||
				status.state !== "Native"
			: status.client_request_id !== id)
	)
		throw Error("Invalid ERPNext session. Sign in again.");
	if (!(await register.claim(id, attempts, token, now()))) return;
	let erp: string | null = null;
	let failure: any;
	let completed;
	try {
		check();
		if (pair) {
			const result = await call(
				"exchange",
				{
					client_request_id,
					return_invoice: {
						...pair.credit,
						_posa_offline_cashier_token: pair.token,
					},
					sale_invoice: {
						...pair.sale,
						_posa_offline_cashier_token: pair.token,
					},
				},
				status.csrf_token,
			);
			if (
				result?.client_request_id === id &&
				result.reference &&
				result.return_invoice &&
				result.replacement_invoice
			) {
				completed = { ...sale.exchange, ...result };
				erp = result.replacement_invoice;
			}
		} else {
			erp = validate(status, id, type);
			if (!erp && status.missing === true && !status.invoice) {
				const result = await call(
					"submit",
					{ client_request_id, invoice, data },
					status.csrf_token,
				);
				erp = validate(result, id, type);
			}
		}
	} catch (error) {
		failure = error;
	}
	// Even if the user locks during the request, persist its result against the original lease.
	const state = erp
		? "submitted"
		: failure && !failure.review
			? "uncertain"
			: "review";
	await register.finish(id, token, {
		...journal,
		...(completed ? { completed } : {}),
		state,
		erp,
		generation,
		updated: now(),
	});
	if (failure && !failure.review) throw failure;
}

export function createReplay({
	read,
	call,
	meta,
	generation,
	check,
	now,
	generate,
}: Row) {
	let retry = "",
		running = false,
		problem = "";
	const coordinator = new SyncCoordinator({
		resources: getSyncResourceDefinitions().filter(
			(r) => r.id === "invoice_outbox",
		),
		initialBackoffMs: 5000,
		maxBackoffMs: 120000,
		async runResource() {
			try {
				const register = await read();
				check();
				const queue = register.sales
					.filter(
						(s: Row) =>
							s.own &&
							s.journal.state !== "submitted" &&
							(retry
								? s.invoice.posa_client_request_id === retry
								: s.journal.state !== "review"),
					)
					.reverse();
				for (const sale of queue.slice(0, 10)) {
					check();
					await deliver({
						register,
						sale,
						meta,
						generation,
						call,
						check,
						now,
						token: generate(),
					});
				}
				await uploadShift({ read, meta, call, check });
				problem = "";
			} catch (error) {
				problem = (error as Row)?.review
					? "shiftReview"
					: /Access denied|Invalid ERPNext session/.test(
								String(error),
						  )
						? "auth"
						: "waiting";
				throw error;
			}
		},
	});
	return async (
		trigger: "user_action" | "online_resume" | "timer",
		id = "",
	) => {
		if (running) return { state: "busy" };
		running = true;
		retry = id;
		try {
			await coordinator.runTrigger(trigger);
			return { state: problem || "ready" };
		} finally {
			running = false;
			retry = "";
		}
	};
}
