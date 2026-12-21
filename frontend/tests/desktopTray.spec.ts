import { expect, it, vi } from "vitest";
import qz from "qz-tray";
import { printOn, receiptPrinters } from "../src/platform/tray";
vi.mock("qz-tray", () => ({
	default: {
		security: {
			setCertificatePromise: vi.fn(),
			setSignaturePromise: vi.fn(),
		},
		websocket: { isActive: () => false, connect: vi.fn() },
		printers: { find: vi.fn(async () => ["Test"]) },
		configs: { create: (printer: string) => ({ printer }) },
		print: vi.fn(),
	},
}));
it("limits QZ to TLS loopback and only prints the selected escaped copy once", async () => {
	expect(await receiptPrinters()).toEqual(["Test"]);
	expect(qz.websocket.connect).toHaveBeenCalledWith({
		host: ["localhost"],
		usingSecure: true,
		port: { secure: [8181], insecure: [] },
		retries: 0,
	});
	await expect(printOn("Missing", "100")).rejects.toThrow(/selected/);
	await printOn("Test", "PENDING <img> & PKR 123.45");
	expect(qz.print).toHaveBeenCalledTimes(1);
	expect(qz.print).toHaveBeenCalledWith({ printer: "Test" }, [
		expect.objectContaining({
			data: expect.stringContaining(
				"PENDING &lt;img&gt; &amp; PKR 123.45",
			),
		}),
	]);
});
