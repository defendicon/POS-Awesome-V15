const { randomBytes, randomUUID, createCipheriv, createDecipheriv, scrypt } = require("node:crypto");
const { join } = require("node:path");
const fs = require("node:fs/promises");
const derive = require("node:util").promisify(scrypt);
const magic = Buffer.from("POSA-PORTABLE-1\n");
const limit = 256 * 1024 * 1024;
const keyFor = (password, salt) =>
	derive(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 });
async function decode(bytes, password) {
	try {
		if (bytes.length < magic.length + 44 || !bytes.subarray(0, magic.length).equals(magic))
			throw Error();
		const rest = bytes.subarray(magic.length);
		const key = await keyFor(password, rest.subarray(0, 16));
		try {
			const decipher = createDecipheriv("aes-256-gcm", key, rest.subarray(16, 28));
			decipher.setAAD(magic);
			decipher.setAuthTag(rest.subarray(-16));
			return JSON.parse(
				Buffer.concat([decipher.update(rest.subarray(28, -16)), decipher.final()]).toString(
					"utf8",
				),
			);
		} finally {
			key.fill(0);
		}
	} catch {
		throw Error("Standalone: Wrong recovery password or damaged portable backup.");
	}
}
async function encode(payload, password) {
	const plain = Buffer.from(JSON.stringify(payload));
	if (plain.length + magic.length + 44 > limit)
		throw Error("Standalone: Backup exceeds 256 MiB.");
	const salt = randomBytes(16),
		iv = randomBytes(12);
	const key = await keyFor(password, salt);
	try {
		const cipher = createCipheriv("aes-256-gcm", key, iv);
		cipher.setAAD(magic);
		return Buffer.concat([
			magic,
			salt,
			iv,
			cipher.update(plain),
			cipher.final(),
			cipher.getAuthTag(),
		]);
	} finally {
		key.fill(0);
		plain.fill(0);
	}
}
// Write + read-back verify a portable backup at an exact path. Used by
// the manual export (picker folder) and scheduled backups (saved folder).
async function writePortableFile(path, payload, password, check = () => {}) {
	const bytes = await encode(payload, password);
	check();
	const handle = await fs.open(path, "wx", 0o600);
	try {
		await handle.writeFile(bytes);
		await handle.sync();
	} finally {
		await handle.close();
	}
	const saved = await fs.readFile(path);
	if (
		!saved.equals(bytes) ||
		JSON.stringify(await decode(saved, password)) !== JSON.stringify(payload)
	)
		throw Error("Standalone: Could not verify backup. Keep the original.");
	return { path, bytes: bytes.length };
}
function portable(picker) {
	return {
		async exportPortable(payload, password, check) {
			const dir = await picker.directory();
			if (!dir) return { cancelled: true };
			check();
			const path = join(
				dir,
				"POS-" +
					new Date(payload.created).toISOString().slice(0, 10) +
					"-" +
					randomUUID() +
					".posabackup",
			);
			return writePortableFile(path, payload, password, check);
		},
		async importPortable(password, check) {
			const file = await picker.file();
			if (!file) return null;
			check();
			const handle = await fs.open(file, "r");
			let bytes;
			try {
				const info = await handle.stat();
				if (!info.isFile() || info.size > limit)
					throw Error("Standalone: Select a portable backup up to 256 MiB.");
				bytes = await handle.readFile();
			} finally {
				await handle.close();
			}
			const payload = await decode(bytes, password);
			check();
			return payload;
		},
		confirmRestore: picker.confirm,
	};
}
function windowsPicker(win) {
	const { dialog } = require("electron");
	return {
		async directory() {
			return (
				await dialog.showOpenDialog(win, {
					title: "Choose a folder for your portable backup",
					properties: ["openDirectory", "createDirectory"],
				})
			).filePaths[0];
		},
		async file() {
			return (
				await dialog.showOpenDialog(win, {
					title: "Select your portable POS backup",
					properties: ["openFile"],
					filters: [{ name: "Portable POS backup", extensions: ["posabackup"] }],
				})
			).filePaths[0];
		},
		async confirm({ company, created, count }) {
			const result = await dialog.showMessageBox(win, {
				type: "question",
				buttons: ["Cancel", "Restore"],
				defaultId: 0,
				cancelId: 0,
				message: "Restore " + company + " on this PC?",
				detail:
					new Date(created).toLocaleString() +
					" · " +
					count +
					" records. Use the original staff PINs after restoring. Only restore a file you trust.",
			});
			return result.response === 1;
		},
	};
}
module.exports = { portable, windowsPicker, writePortableFile, decode };
