import { isPreview as validatePreview } from "./preview.mjs";

export interface LocalHost {
	startup(): Promise<unknown>;
}

export interface PreviewItem {
	item_code: string;
	item_name: string;
	rate: number;
	currency: string;
}

export interface Startup {
	v: 1;
	launches: number;
	preview: PreviewItem | null;
}

function matches(
	value: unknown,
	keys: string[],
): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.keys(value).length === keys.length &&
		keys.every((key) => Object.hasOwn(value, key))
	);
}

function isPreview(item: unknown): item is PreviewItem {
	return validatePreview(item);
}

export async function loadStartup(host: LocalHost): Promise<Startup> {
	const raw = await host.startup();
	if (
		!matches(raw, ["v", "launches", "preview"]) ||
		raw.v !== 1 ||
		typeof raw.launches !== "number" ||
		!Number.isSafeInteger(raw.launches) ||
		raw.launches < 1 ||
		(raw.preview !== null && !isPreview(raw.preview))
	)
		throw new Error("Invalid local startup response");
	return { v: 1, launches: raw.launches, preview: raw.preview };
}
