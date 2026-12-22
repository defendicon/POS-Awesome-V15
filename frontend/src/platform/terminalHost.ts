export type TerminalAction =
	| "resumeSession"
	| "forgetSession"
	| "connect"
	| "sync"
	| "refresh"
	| "lookup"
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
export interface TerminalHost {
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
