import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const root = fileURLToPath(new URL("../desktop-pilot/", import.meta.url));
const require = createRequire(join(root, "package.json"));
export async function verifyOffline(signed) {
	const { listPackage, extractFile } = require("@electron/asar");
	const { version, build } = require("./package.json");
	assert.equal(build.nsis.deleteAppDataOnUninstall, false);
	const folder = join(root, "out", "win-unpacked");
	const installer = join(
		root,
		"out",
		build.productName + " Setup " + version + ".exe",
	);
	const executable = join(folder, build.productName + ".exe");
	for (const file of [
		installer,
		executable,
		join(folder, "resources.pak"),
		join(folder, "icudtl.dat"),
	])
		assert.ok(statSync(file).size > 0);
	const archive = join(folder, "resources", "app.asar");
	const get = (file) => extractFile(archive, join(file));
	const entries = new Set(
		listPackage(archive).map((p) =>
			p.replaceAll("\\", "/").replace(/^\//, ""),
		),
	);
	assert.equal(JSON.parse(get("package.json")).version, version);
	const sources = [
		"main",
		"preload",
		"terminal",
		"tray",
		"auth",
		"transport",
		"vault",
		"portable",
		"standalone",
		"snapshots",
		"snapshotWorker",
		"boundary",
		"cutover",
		"storage",
		"worker",
		"values",
		"generated/checkout",
		"generated/socket",
	].map((n) => n + ".cjs");
	const files = new Map(
		[
			...sources,
			"schema/001.sql",
			"schema/002.sql",
			"ui/assets.json",
			"ui/local.html",
		].map((file) => [file, join(root, file)]),
	);
	for (const name of JSON.parse(get("ui/assets.json"))) {
		assert.match(
			name,
			/^(local\.html|assets\/[\w.-]+\.(js|css|woff2?|ttf|eot|svg|png))$/,
		);
		files.set("ui/" + name, join(root, "ui", name));
	}
	const src = join(root, "..", "frontend", "src");
	files.set("wire.mjs", join(src, "offline", "storage", "wire.mjs"));
	files.set("preview.mjs", join(src, "platform", "preview.mjs"));
	for (const part of [
		"access",
		"changes",
		"controller",
		"deviceShifts",
		"offlineShifts",
		"cashMovement",
		"offlineBalances",
		"customerQueue",
		"catalogEvents",
		"catalogIndex",
		"syncStatus",
		"grant",
		"handover",
		"records",
		"billing",
		"erpLink",
		"erpDelta",
		"erpBackground",
		"standalone",
		"prepare",
	]) {
		files.set(
			"terminal/" + part + ".mjs",
			join(src, "offline", "terminal", part + ".mjs"),
		);
	}
	for (const [file, path] of files) {
		assert.ok(entries.has(file), file + " missing");
		assert.ok(
			get(file).equals(readFileSync(path)),
			file + " differs from build",
		);
	}
	for (const file of entries) {
		if (
			!files.has(file) &&
			![
				"ui",
				"ui/assets",
				"package.json",
				"terminal",
				"schema",
				"generated",
			].includes(file)
		)
			throw Error("Unexpected package entry " + file);
	}
	console.log("Verified", files.size, "offline files for", version);
	if (signed) {
		const signers = [installer, executable].map((path) =>
			execFileSync(
				"powershell.exe",
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					'$ErrorActionPreference = "Stop"; $env:PSModulePath = "$PSHOME\\Modules"; $sig = Get-AuthenticodeSignature -LiteralPath $env:POS_CHECK_FILE; if ($sig.Status -ne "Valid" -or !$sig.TimeStamperCertificate) { throw "Valid timestamped Authenticode signature required" }; $sig.SignerCertificate.Thumbprint',
				],
				{
					env: { ...process.env, POS_CHECK_FILE: path },
					windowsHide: true,
				},
			).toString().trim(),
		);
		assert.ok(signers[0] && signers[0] === signers[1], "Windows signing identities differ");
		if (process.env.POS_SIGNER_THUMBPRINT)
			assert.equal(signers[0], process.env.POS_SIGNER_THUMBPRINT.trim().toUpperCase());
	}
	const digest = createHash("sha256").update(readFileSync(installer)).digest("hex");
	writeFileSync(installer + ".sha256", digest + "  " + build.productName + " Setup " + version + ".exe\n");
	console.log("Installer SHA-256", digest);
}
