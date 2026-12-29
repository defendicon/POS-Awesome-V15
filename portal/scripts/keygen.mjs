// Generate the portal's Ed25519 keypair.
//   node portal/scripts/keygen.mjs [--force]
// Writes portal/private-key.pem (mode 600, gitignored) and prints the
// public key to paste into LICENSE_PUBLIC_KEY in
// frontend/src/offline/terminal/license.mjs before building the app.
// Rotating keys invalidates every issued token: customers must
// re-activate, so treat the private key like a database password and
// back it up somewhere safe (password manager / offline copy).
import { generateKeyPairSync } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const keyFile = join(here, "..", "private-key.pem");
if (existsSync(keyFile) && !process.argv.includes("--force")) {
	console.error(
		keyFile +
			" already exists. Refusing to overwrite (that would invalidate all issued licenses). Use --force only if you mean it.",
	);
	process.exit(1);
}
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
writeFileSync(
	keyFile,
	privateKey.export({ type: "pkcs8", format: "pem" }),
	{ mode: 0o600 },
);
console.log("Private key written to " + keyFile + " (keep secret, back it up).");
console.log("");
console.log("Public key — paste into LICENSE_PUBLIC_KEY in");
console.log("frontend/src/offline/terminal/license.mjs, then rebuild the app:");
console.log("");
console.log(
	publicKey.export({ type: "spki", format: "der" }).toString("base64"),
);
