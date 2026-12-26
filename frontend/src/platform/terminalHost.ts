export type TerminalAction =
	| "resumeSession"
	| "forgetSession"
	| "connect"
	| "sync"
	| "refresh"
	| "lookup"
	| "customerDesk"
	| "registerCash"
	| "official"
	| "checkout"
	| "openRegister"
	| "previewClose"
	| "localShift"
	| "release"
	| "login"
	| "status"
	| "prepare"
	| "search"
	| "lock"
	| "unlock";
export interface SyncSnapshot {
	history?: {
		source: string;
		message: string;
		at: number;
		failed: boolean;
		count: number;
	}[];
	realtime: "live" | "connecting" | "disabled" | "expired" | "fallback";
	lastCatalog: number | null;
	lastInvoice: number | null;
	pending: {
		invoices: number;
		reports: number;
		openings: number;
		closings: number;
		movements?: number;
		total: number;
	} | null;
	deferred: boolean;
	catalogPending: boolean;
	syncing: boolean;
	errors: { source: string; message: string; at: number }[];
}
export interface TerminalHost {
	standalone?(data: unknown): Promise<{ value?: unknown; error?: string }>;
	syncStatus?(): Promise<SyncSnapshot>;
	onSyncChanged?(handler: () => void): () => void;
	receiptPrinters?(): Promise<string[]>;
	printOn?(printer: string, text: string): Promise<void>;
	printReceipt?(receipt: unknown): Promise<void>;
	request(
		action: TerminalAction,
		data?: unknown,
	): Promise<{ value?: unknown; error?: string }>;
	onCatalogChange?(handler: () => void): () => void;
	onProgress(
		handler: (event: { resource: string; count: number }) => void,
	): () => void;
}
export interface RegisterProfile {
	name: string;
	company: string;
	currency: string;
	modes: string[];
}
export interface TerminalSummary {
	dedicated?: boolean;
	site: string;
	mode?: string;
	recover?: boolean;
	independent?: boolean;
	register?: string;
	pending?: number;
	drafts?: number;
	user: string;
	name: string;
	company: string;
	warehouse: string;
	opening: string;
	currency: string;
	priceList: string;
}
export interface Prepared extends TerminalSummary {
	billing: boolean;
	connected?: boolean;
	prepared: number;
	expires: number;
	stale: boolean;
	cashier: string;
	counts: Record<string, number>;
	offlineUsers: number;
}
export interface Locked {
	prepared: boolean;
	cashiers: { name: string; user: string }[];
}
