import { ensureInvoiceClientRequestId } from "./idempotency";

type Row = Record<string, any>;
type Call = (options: Row) => Promise<{ message?: Row }>;
const service = "posawesome.posawesome.api.web_rewards.";
const missing = "Reserve loyalty for this invoice online before redeeming offline.";

function identity(doc: Row, profile: string, user: string) {
	if (!doc.posa_pos_opening_shift || !doc.customer || !user || !profile) throw Error(missing);
	return "posawesome.reward." + JSON.stringify([user, profile, doc.customer]);
}

export function webHold(doc: Row, profile: string, user: string) {
	const raw = localStorage.getItem(identity(doc, profile, user));
	return raw ? JSON.parse(raw) : null;
}

async function locked<T>(name: string, fn: () => Promise<T>) {
	if (!globalThis.navigator?.locks) throw Error("This browser cannot safely reserve offline loyalty.");
	return navigator.locks.request(name, fn);
}

export async function reserveLoyalty(
	doc: Row,
	profile: string,
	user: string,
	call: Call,
	release = false,
) {
	const name = identity(doc, profile, user);
	const customer = doc.customer,
		opening = doc.posa_pos_opening_shift;
	const id = ensureInvoiceClientRequestId(doc);
	return locked(name, async () => {
		if (
			identity(doc, profile, user) !== name ||
			doc.posa_pos_opening_shift !== opening ||
			doc.posa_client_request_id !== id
		)
			throw Error("Invoice changed.");
		const prior = webHold(doc, profile, user);
		if (prior?.spent && prior.request_id === id)
			throw Error("This payment was already handed to the invoice queue.");
		if (!release && prior && !prior.spent && prior.request_id !== id)
			throw Error("Release the previous reservation first.");
		if (release && (!prior || prior.spent)) throw Error("No unused reservation.");
		const request_id = release ? prior.request_id : id;
		// Block local use before the network call. A lost acknowledgement
		// can only be recovered by releasing or confirming online again.
		localStorage.setItem(name, JSON.stringify({ request_id, pending: true }));
		const { message } = await call({
			method: service + "reserve",
			args: {
				customer,
				opening,
				request_id,
				operation: release ? "release" : "reserve",
			},
		});
		if (release && message?.released) {
			localStorage.removeItem(name);
			return null;
		}
		if (
			!message ||
			message.request_id !== id ||
			message.profile !== profile ||
			message.customer !== customer ||
			message.opening !== opening ||
			!(message.points > 0) ||
			!(message.factor > 0)
		)
			throw Error(missing);
		localStorage.setItem(name, JSON.stringify(message));
		return message;
	});
}

// Mark the permit used before writing either queue. An interrupted write must not
// allow a second invoice to spend it. Recovery retries the original request ID.
export async function consumeLoyalty(doc: Row, profile: string, user: string, offline: boolean) {
	if (!doc.redeem_loyalty_points) return;
	if (!offline && (!doc.posa_pos_opening_shift || !user || !globalThis.navigator?.locks)) return;
	const name = identity(doc, profile, user);
	return locked(name, async () => {
		const hold = webHold(doc, profile, user);
		if (
			!hold ||
			hold.pending ||
			hold.opening !== doc.posa_pos_opening_shift ||
			hold.request_id !== doc.posa_client_request_id ||
			hold.spent
		) {
			if (offline) throw Error(missing);
			return;
		}
		if (
			hold.currency !== doc.currency ||
			Number(doc.loyalty_amount || 0) > Number(doc.loyalty_points) * hold.factor + 0.005 ||
			hold.program !== doc.loyalty_program ||
			!(doc.loyalty_points > 0 && doc.loyalty_points <= hold.points)
		)
			throw Error("Check reserved loyalty points and program.");
		localStorage.setItem(name, JSON.stringify({ ...hold, spent: true }));
	});
}

export async function checkWebRewards(doc: Row, cards: Row[], call: Call) {
	const codes = cards.filter((row) => Number(row.amount) > 0).map((row) => row.gift_card_code);
	if (!doc.posa_pos_opening_shift || (!doc.redeem_loyalty_points && !codes.length)) return;
	const { message } = await call({
		method: service + "check",
		args: {
			opening: doc.posa_pos_opening_shift,
			request_id: doc.posa_client_request_id,
			customer: doc.customer,
			loyalty: doc.redeem_loyalty_points ? 1 : 0,
			cards: JSON.stringify(codes),
		},
	});
	if (!message?.available) throw Error("Check reward availability before submitting.");
}
