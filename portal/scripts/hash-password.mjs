// Print a scrypt hash for PORTAL_ADMIN_PASSWORD_HASH.
//   node portal/scripts/hash-password.mjs 'your-admin-password'
// The plaintext password is never stored anywhere.
import { hashPassword } from "../server.mjs";

const password = process.argv[2];
if (!password || password.length < 10) {
	console.error(
		"Usage: node portal/scripts/hash-password.mjs '<password, 10+ characters>'",
	);
	process.exit(1);
}
console.log(hashPassword(password));
