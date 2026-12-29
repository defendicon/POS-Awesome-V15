// Minimal Code 39 encoder (no dependency) for shelf labels and the
// optional invoice barcode on receipts. Each character is 9 elements
// (5 bars, 4 spaces), exactly 3 of them wide. Text is upper-cased and
// unsupported characters become "-"; the payload is wrapped in the
// "*" start/stop character and a mod-43 checksum character is added.
const PATTERNS = {
	0: "nnnwwnwnn",
	1: "wnnwnnnnw",
	2: "nnwwnnnnw",
	3: "wnwwnnnnn",
	4: "nnnwwnnnw",
	5: "wnnwwnnnn",
	6: "nnwwwnnnn",
	7: "nnnwnnwnw",
	8: "wnnwnnwnn",
	9: "nnwwnnwnn",
	A: "wnnnnwnnw",
	B: "nnwnnwnnw",
	C: "wnwnnwnnn",
	D: "nnnnwwnnw",
	E: "wnnnwwnnn",
	F: "nnwnwwnnn",
	G: "nnnnnwwnw",
	H: "wnnnnwwnn",
	I: "nnwnnwwnn",
	J: "nnnnwwwnn",
	K: "wnnnnnnww",
	L: "nnwnnnnww",
	M: "wnwnnnnwn",
	N: "nnnnwnnww",
	O: "wnnnwnnwn",
	P: "nnwnwnnwn",
	Q: "nnnnnnwww",
	R: "wnnnnnwwn",
	S: "nnwnnnwwn",
	T: "nnnnwnwwn",
	U: "wwnnnnnnw",
	V: "nwwnnnnnw",
	W: "wwwnnnnnn",
	X: "nwnnwnnnw",
	Y: "wwnnwnnnn",
	Z: "nwwnwnnnn",
	"-": "nwnnnnwnw",
	".": "wwnnnnwnn",
	" ": "nwwnnnwnn",
	$: "nwnwnwnnn",
	"/": "nwnwnnnwn",
	"+": "nwnnnwnwn",
	"%": "nnnwnwnwn",
	"*": "nwnnwnwnn",
};
const VALUES = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%";

export function code39Text(input) {
	const clean = String(input ?? "")
		.toUpperCase()
		.replace(/[^0-9A-Z\-. $/+%]/g, "-")
		.slice(0, 40);
	return clean || "-";
}

export function code39Checksum(text) {
	const sum = [...code39Text(text)].reduce(
		(total, ch) => total + VALUES.indexOf(ch),
		0,
	);
	return VALUES[sum % 43];
}

// Returns { text, encoded, bars, width }: bars are {x, width} in
// narrow-module units (wide = 2, inter-character gap = 1), ready to
// render as SVG rects or CSS. `encoded` includes start/stop + checksum.
export function encodeCode39(input) {
	const text = code39Text(input);
	const encoded = `*${text}${code39Checksum(text)}*`;
	const bars = [];
	let x = 0;
	for (const ch of encoded) {
		const pattern = PATTERNS[ch];
		for (let i = 0; i < 9; i++) {
			const width = pattern[i] === "w" ? 2 : 1;
			if (i % 2 === 0) bars.push({ x, width });
			x += width;
		}
		x += 1;
	}
	return { text, encoded, bars, width: x - 1 };
}
