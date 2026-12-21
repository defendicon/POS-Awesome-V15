import qz from "qz-tray";
// Offline copies are interactive. QZ asks the operator for authorization.
async function connect() {
	if (qz.websocket.isActive()) return;
	qz.security.setCertificatePromise((resolve) => resolve());
	qz.security.setSignaturePromise(() => (resolve) => resolve());
	await qz.websocket.connect({
		host: ["localhost"],
		usingSecure: true,
		port: { secure: [8181], insecure: [] },
		retries: 0,
	});
}
export async function receiptPrinters() {
	await connect();
	const names = await qz.printers.find();
	return Array.isArray(names) ? names : names ? [names] : [];
}
export async function printOn(printer: string, text: string) {
	if (
		!text.trim() ||
		!printer ||
		!(await receiptPrinters()).includes(printer)
	)
		throw Error("Check the receipt and selected QZ printer.");
	const safe = text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
	await qz.print(
		qz.configs.create(printer, {
			margins: { top: 0, bottom: 0, left: 0, right: 0 },
		}),
		[
			{
				type: "pixel",
				format: "html",
				flavor: "plain",
				data:
					'<pre style="white-space:pre-wrap;overflow-wrap:anywhere;font:11pt monospace">' +
					safe +
					"</pre>",
			},
		],
	);
}
