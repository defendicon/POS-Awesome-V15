// FBR (Federal Board of Revenue) Digital Invoicing + PRA (Punjab
// Revenue Authority) POS fiscalisation for the standalone POS.
//
// Honest scope: this builds the authority payloads, queues every
// sale locally (DigitalInvoices register) and can POST the queue to
// the configured endpoint with the store's bearer token. It cannot
// register the store: the seller NTN/CNIC, POS ID and API token come
// from FBR IRIS / the PRA portal after the business registers and
// passes sandbox scenario testing, and HS codes / sale types /
// provinces must match the authority reference lists exactly. Sales
// are never blocked by fiscalisation — a failed or unconfigured
// submission stays queued with a clear message and can be retried.
//
// Endpoints (configurable in Settings, defaults below):
// - FBR Digital Invoicing (PRAL): POST gw.fbr.gov.pk/di_data/v1/di/
//   postinvoicedata (sandbox: postinvoicedata_sb), Bearer token.
// - PRA POS (PRAL IMS): POST ims.pral.com.pk/ims/{production|sandbox}
//   /api/Live/PostData, Bearer token + registered POSID in the body.

export const digitalModes = ["off", "FBR", "PRA"];
export const digitalEnvironments = ["sandbox", "production"];

export function digitalEndpoint(settings) {
	const configured = String(settings?.digitalEndpoint || "").trim();
	if (configured) return configured;
	const sandbox = settings?.digitalEnvironment !== "production";
	if (settings?.digitalMode === "FBR")
		return (
			"https://gw.fbr.gov.pk/di_data/v1/di/postinvoicedata" +
			(sandbox ? "_sb" : "")
		);
	if (settings?.digitalMode === "PRA")
		return (
			"https://ims.pral.com.pk/ims/" +
			(sandbox ? "sandbox" : "production") +
			"/api/Live/PostData"
		);
	return "";
}

const money2 = (value) => Math.round(Number(value || 0) * 100) / 100;

// FBR Digital Invoicing payload. Line tax is apportioned from the
// sale tax by line amount so item tax sums to the invoice tax.
// `hsCode` comes from the optional Items.hsCode field (placeholder
// "0000.0000" until the store maps real HS codes); saleType/rate/
// province are settings because FBR validates them against its
// reference lists.
export function fbrPayload(sale, settings, customer = {}, items = {}) {
	const gross = Number(sale.gross || 0);
	let taxAllocated = 0;
	const lines = (sale.lines || []).map((line, index) => {
		const amount = Number(line.amount || 0);
		const share =
			index === sale.lines.length - 1
				? Number(sale.tax || 0) - taxAllocated
				: gross
					? money2((Number(sale.tax || 0) * amount) / gross)
					: 0;
		taxAllocated += share;
		const discountShare = gross
			? money2((Number(sale.discount || 0) * amount) / gross)
			: 0;
		return {
			hsCode: items[line.item]?.hsCode || "0000.0000",
			productDescription: line.name || line.item,
			rate: String(settings.digitalTaxRate || sale.taxRate || 0) + "%",
			uoM: line.unit,
			quantity: Number(line.quantity),
			totalValues: money2(amount - discountShare + share),
			valueSalesExcludingST: money2(amount - discountShare),
			fixedNotifiedValueOrRetailPrice: 0,
			salesTaxApplicable: money2(share),
			salesTaxWithheldAtSource: 0,
			extraTax: "",
			furtherTax: 0,
			sroScheduleNo: "",
			fedPayable: 0,
			discount: discountShare,
			saleType:
				settings.digitalSaleType || "Goods at standard rate (default)",
			sroItemSerialNo: "",
		};
	});
	const payload = {
		invoiceType: "Sale Invoice",
		invoiceDate: sale.date,
		sellerNTNCNIC: settings.taxId || "",
		sellerBusinessName: settings.company || sale.company || "",
		sellerProvince: settings.digitalProvince || "",
		sellerAddress: settings.address || "",
		buyerNTNCNIC: customer.taxId || customer.cnic || "",
		buyerBusinessName: sale.customer || "",
		buyerProvince: settings.digitalProvince || "",
		buyerAddress: customer.address || "",
		buyerRegistrationType:
			customer.taxId || customer.cnic ? "Registered" : "Unregistered",
		// Local invoice reference; FBR returns its own invoice number.
		invoiceRefNo: sale.reference,
		items: lines,
	};
	if (settings.digitalEnvironment !== "production")
		payload.scenarioId = settings.digitalScenario || "SN001";
	return payload;
}

// PRA POS (PRAL IMS) payload: POSID + USIN (unique sale invoice
// number = local reference), items with PCTCode from Items.hsCode.
export function praPayload(sale, settings, customer = {}, items = {}) {
	const gross = Number(sale.gross || 0);
	let taxAllocated = 0;
	return {
		InvoiceNumber: "",
		POSID: settings.digitalPosId || "",
		USIN: sale.reference,
		DateTime: sale.date + " 00:00:00",
		BuyerName: sale.customer || "",
		BuyerNTN: customer.taxId || "",
		BuyerCNIC: customer.cnic || "",
		BuyerPhoneNumber: customer.phone || "",
		TotalBillAmount: money2(sale.total),
		TotalQuantity: (sale.lines || []).reduce(
			(sum, line) => sum + Number(line.quantity || 0),
			0,
		),
		TotalSaleValue: money2(gross - Number(sale.discount || 0)),
		TotalTaxCharged: money2(sale.tax),
		Discount: money2(sale.discount),
		FurtherTax: 0,
		PaymentMode:
			Number(sale.balance || 0) > 0
				? "Credit"
				: Number(sale.bank || 0) > 0
					? "Card"
					: "Cash",
		InvoiceType: 1,
		Items: (sale.lines || []).map((line, index) => {
			const amount = Number(line.amount || 0);
			const share =
				index === sale.lines.length - 1
					? Number(sale.tax || 0) - taxAllocated
					: gross
						? money2((Number(sale.tax || 0) * amount) / gross)
						: 0;
			taxAllocated += share;
			return {
				ItemCode: line.item,
				ItemName: line.name || line.item,
				Quantity: Number(line.quantity),
				PCTCode: items[line.item]?.hsCode || "0000.0000",
				TaxRate: Number(sale.taxRate || 0),
				SaleValue: money2(amount),
				TotalAmount: money2(amount + share),
				TaxCharged: money2(share),
				Discount: 0,
				FurtherTax: 0,
				InvoiceType: 1,
				RefUSIN: "",
			};
		}),
	};
}

export function digitalPayload(sale, settings, customer, items) {
	return settings.digitalMode === "PRA"
		? praPayload(sale, settings, customer, items)
		: fbrPayload(sale, settings, customer, items);
}

// Compact QR payload printed on the receipt. Once submitted, the
// authority invoice number leads; before that the local reference
// plus seller/total/tax identify the queued invoice.
export function digitalQrText(sale, settings, authorityNumber = "") {
	const mode = settings.digitalMode || sale.profile?.digitalMode || "FBR";
	const parts = [
		mode,
		authorityNumber || sale.reference,
		settings.taxId || sale.profile?.taxId || "",
		sale.date,
		Number(sale.total || 0).toFixed(sale.precision ?? 2),
		Number(sale.tax || 0).toFixed(sale.precision ?? 2),
	];
	const posId = settings.digitalPosId || sale.profile?.digitalPosId || "";
	if (posId) parts.push("POS " + posId);
	return parts.filter(Boolean).join("|");
}

// POST one queued payload. Never throws: every failure (no token,
// no endpoint, offline, authority rejection) returns a clear
// message so the queue row can be marked Failed and retried.
export async function submitDigitalInvoice({
	settings,
	payload,
	fetchImpl = globalThis.fetch,
}) {
	const mode = settings?.digitalMode;
	if (!mode || mode === "off")
		return { ok: false, message: "Digital invoicing is off in Settings." };
	const endpoint = digitalEndpoint(settings);
	if (!endpoint)
		return {
			ok: false,
			message: "No digital invoicing endpoint configured.",
		};
	if (!settings.digitalToken)
		return {
			ok: false,
			message:
				"No " +
				mode +
				" API token saved. Register with " +
				(mode === "PRA" ? "PRA" : "FBR IRIS") +
				", then paste the token in Settings → Digital invoicing.",
		};
	if (mode === "PRA" && !settings.digitalPosId)
		return { ok: false, message: "No PRA POS ID saved in Settings." };
	if (!settings.taxId)
		return {
			ok: false,
			message:
				"Seller NTN/CNIC is missing (Settings → Store profile → Tax ID).",
		};
	if (typeof fetchImpl !== "function")
		return { ok: false, message: "Network is unavailable on this device." };
	let response;
	try {
		response = await fetchImpl(endpoint, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: "Bearer " + settings.digitalToken,
			},
			body: JSON.stringify(payload),
		});
	} catch (error) {
		return {
			ok: false,
			message:
				"Could not reach " +
				mode +
				" (" +
				(error?.message || "network error") +
				"). The invoice stays queued; retry when online.",
		};
	}
	let body = null,
		text = "";
	try {
		text = await response.text();
		body = JSON.parse(text);
	} catch {
		body = null;
	}
	const authorityNumber =
		body?.invoiceNumber ||
		body?.InvoiceNumber ||
		body?.response?.InvoiceNumber ||
		"";
	const code =
		body?.Code ?? body?.code ?? body?.validationResponse?.statusCode;
	if (
		response.ok &&
		authorityNumber &&
		(code == null || [0, 100, "00"].includes(code))
	)
		return {
			ok: true,
			authorityNumber: String(authorityNumber),
			message: "Submitted.",
		};
	const detail =
		body?.validationResponse?.error ||
		body?.Response ||
		body?.message ||
		body?.error ||
		text.slice(0, 200) ||
		response.statusText;
	return {
		ok: false,
		message:
			mode +
			" rejected the invoice (HTTP " +
			response.status +
			")" +
			(detail ? ": " + detail : "") +
			". Fix the data or credentials, then retry from the queue.",
	};
}
