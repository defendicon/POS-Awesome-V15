import { isOffline } from "../../offline/index";
import {
	appendDebugPrintParam,
	isDebugPrintEnabled,
	silentPrint,
	watchPrintWindow,
} from "../plugins/print";
import {
	confirmDocumentPrintFallback,
	printDocumentViaConfiguredQz,
	shouldUseConfiguredQzDocumentPrinting,
	shouldUseRawDocumentPrinting,
} from "./documentPrint";
import { translate } from "../utils/translate";

interface SalesReceiptOptions {
	name: string;
	doctype: string;
	profile: Record<string, any>;
	doc?: Record<string, any>;
}

export async function printSalesReceipt({
	name,
	doctype,
	profile,
	doc,
}: SalesReceiptOptions) {
	const printFormat =
		profile.print_format_for_online || profile.print_format || "Standard";
	const letterHead = profile.letter_head || 0;
	const debugPrint = isDebugPrintEnabled();
	const useConfiguredQzPrint = shouldUseConfiguredQzDocumentPrinting(profile);
	const useRawPrint = shouldUseRawDocumentPrinting(profile);
	let url =
		frappe.urllib.get_base_url() +
		"/printview?doctype=" +
		encodeURIComponent(doctype) +
		"&name=" +
		encodeURIComponent(name) +
		"&trigger_print=1&format=" +
		encodeURIComponent(printFormat) +
		"&no_letterhead=" +
		(letterHead ? "0" : "1");
	if (letterHead)
		url += "&letterhead=" + encodeURIComponent(String(letterHead));
	url = appendDebugPrintParam(url, debugPrint);
	const printOptions = {
		allowOfflineFallback: isOffline(),
		triggerPrint: "1",
		debugPrint,
	};
	if (useConfiguredQzPrint && !isOffline()) {
		try {
			await printDocumentViaConfiguredQz({
				doctype,
				name,
				doc,
				profile,
				printFormat,
				letterhead: letterHead || null,
				noLetterhead: letterHead ? "0" : "1",
			});
			return;
		} catch (error) {
			console.warn("QZ Tray print failed", error);
			if (confirmDocumentPrintFallback(error, { raw: useRawPrint })) {
				silentPrint(url, printOptions);
			}
			return;
		}
	}
	if (useRawPrint) {
		const offlineError = new Error(
			translate(
				"Raw printing is not available while the POS is offline.",
			),
		);
		if (
			confirmDocumentPrintFallback(offlineError, {
				raw: true,
				offline: true,
			})
		) {
			silentPrint(url, printOptions);
		}
		return;
	}
	if (useConfiguredQzPrint) {
		silentPrint(url, printOptions);
		return;
	}
	const printWindow = window.open(url, "Print");
	if (printWindow) watchPrintWindow(printWindow, printOptions);
}
