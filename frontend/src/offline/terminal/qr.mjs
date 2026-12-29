// Compact QR Code encoder (byte mode, error-correction level M,
// versions 1-10) written for the standalone receipt: no QR library
// is bundled with the app (vue-qrcode-reader only reads codes), and
// FBR/PRA receipts need a real, scannable QR. Returns a boolean
// module matrix (true = dark) without quiet zone; renderers add
// the 4-module margin. Payloads up to 213 bytes (version 10-M).
//
// Implemented from the QR specification structure: Reed-Solomon over
// GF(256) with primitive 0x11D, block interleaving per the level-M
// table, format/version BCH information, and mask selection by the
// four penalty rules. Any mask is decodable (the format bits name
// it); penalty scoring only picks the most readable one.

// Level M block table: [totalCodewords, ecPerBlock, [[blocks, dataPerBlock], ...]]
const BLOCKS_M = [
	null,
	[26, 10, [[1, 16]]],
	[44, 16, [[1, 28]]],
	[70, 26, [[1, 44]]],
	[100, 18, [[2, 32]]],
	[134, 24, [[2, 43]]],
	[172, 16, [[4, 27]]],
	[196, 18, [[4, 31]]],
	[
		242,
		22,
		[
			[2, 38],
			[2, 39],
		],
	],
	[
		292,
		22,
		[
			[3, 36],
			[2, 37],
		],
	],
	[
		346,
		26,
		[
			[4, 43],
			[1, 44],
		],
	],
];
const ALIGNMENT = [
	null,
	[],
	[6, 18],
	[6, 22],
	[6, 26],
	[6, 30],
	[6, 34],
	[6, 22, 38],
	[6, 24, 42],
	[6, 26, 46],
	[6, 28, 50],
];
const REMAINDER_BITS = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];

// GF(256) tables.
const EXP = new Uint8Array(512),
	LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
	EXP[i] = x;
	LOG[x] = i;
	x <<= 1;
	if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function reedSolomonDivisor(degree) {
	const result = new Array(degree).fill(0);
	result[degree - 1] = 1;
	let root = 1;
	for (let i = 0; i < degree; i++) {
		for (let j = 0; j < result.length; j++) {
			result[j] = gfMul(result[j], root);
			if (j + 1 < result.length) result[j] ^= result[j + 1];
		}
		root = gfMul(root, 0x02);
	}
	return result;
}
function reedSolomonRemainder(data, divisor) {
	const result = new Array(divisor.length).fill(0);
	for (const byte of data) {
		const factor = byte ^ result.shift();
		result.push(0);
		for (let i = 0; i < divisor.length; i++)
			result[i] ^= gfMul(divisor[i], factor);
	}
	return result;
}

function dataCodewords(bytes, version) {
	const [, , groups] = BLOCKS_M[version];
	const capacity = groups.reduce(
		(sum, [count, each]) => sum + count * each,
		0,
	);
	const bits = [];
	const push = (value, length) => {
		for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
	};
	push(0b0100, 4); // byte mode
	push(bytes.length, version <= 9 ? 8 : 16);
	for (const byte of bytes) push(byte, 8);
	const capacityBits = capacity * 8;
	push(0, Math.min(4, capacityBits - bits.length));
	while (bits.length % 8) bits.push(0);
	for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11)
		push(pad, 8);
	const codewords = [];
	for (let i = 0; i < bits.length; i += 8)
		codewords.push(
			bits.slice(i, i + 8).reduce((value, bit) => (value << 1) | bit, 0),
		);
	return codewords;
}

function interleavedCodewords(bytes, version) {
	const [, ecPerBlock, groups] = BLOCKS_M[version];
	const data = dataCodewords(bytes, version);
	const divisor = reedSolomonDivisor(ecPerBlock);
	const blocks = [];
	let offset = 0;
	for (const [count, each] of groups)
		for (let i = 0; i < count; i++) {
			const block = data.slice(offset, offset + each);
			offset += each;
			blocks.push({
				data: block,
				ec: reedSolomonRemainder(block, divisor),
			});
		}
	const result = [];
	const longest = Math.max(...blocks.map((b) => b.data.length));
	for (let i = 0; i < longest; i++)
		for (const block of blocks)
			if (i < block.data.length) result.push(block.data[i]);
	for (let i = 0; i < ecPerBlock; i++)
		for (const block of blocks) result.push(block.ec[i]);
	return result;
}

const MASKS = [
	(r, c) => (r + c) % 2 === 0,
	(r) => r % 2 === 0,
	(r, c) => c % 3 === 0,
	(r, c) => (r + c) % 3 === 0,
	(r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
	(r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
	(r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
	(r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function buildMatrix(version, codewords, mask) {
	const size = version * 4 + 17;
	const modules = Array.from({ length: size }, () =>
		new Array(size).fill(null),
	);
	const set = (r, c, value) => {
		if (r >= 0 && r < size && c >= 0 && c < size) modules[r][c] = value;
	};
	// Timing patterns.
	for (let i = 0; i < size; i++) {
		set(6, i, i % 2 === 0);
		set(i, 6, i % 2 === 0);
	}
	// Finder patterns with separators.
	const finder = (top, left) => {
		for (let dr = -1; dr <= 7; dr++)
			for (let dc = -1; dc <= 7; dc++) {
				const dark =
					(dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) ||
					(dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) ||
					(dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
				set(top + dr, left + dc, dark);
			}
	};
	finder(0, 0);
	finder(0, size - 7);
	finder(size - 7, 0);
	// Alignment patterns (skip the three finder corners).
	const centers = ALIGNMENT[version];
	for (const r of centers)
		for (const c of centers) {
			if (
				(r === centers[0] && c === centers[0]) ||
				(r === centers[0] && c === centers.at(-1)) ||
				(r === centers.at(-1) && c === centers[0])
			)
				continue;
			for (let dr = -2; dr <= 2; dr++)
				for (let dc = -2; dc <= 2; dc++)
					set(
						r + dr,
						c + dc,
						Math.max(Math.abs(dr), Math.abs(dc)) !== 1,
					);
		}
	// Reserve format information areas (filled after masking) and
	// place the dark module.
	for (let i = 0; i < 9; i++) {
		if (modules[8][i] === null) modules[8][i] = false;
		if (modules[i][8] === null) modules[i][8] = false;
	}
	for (let i = 0; i < 8; i++) {
		modules[8][size - 1 - i] = false;
		modules[size - 1 - i][8] = false;
	}
	modules[size - 8][8] = true;
	// Version information for versions 7+.
	if (version >= 7) {
		let rem = version;
		for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
		const bits = (version << 12) | rem;
		for (let i = 0; i < 18; i++) {
			const bit = ((bits >>> i) & 1) === 1;
			modules[Math.floor(i / 3)][size - 11 + (i % 3)] = bit;
			modules[size - 11 + (i % 3)][Math.floor(i / 3)] = bit;
		}
	}
	// Data placement: two-column zigzag from the bottom right,
	// skipping column 6, masked.
	const totalBits = codewords.length * 8 + REMAINDER_BITS[version];
	let bitIndex = 0;
	const bitAt = (index) =>
		index < codewords.length * 8
			? (codewords[index >>> 3] >>> (7 - (index & 7))) & 1
			: 0;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let vertical = 0; vertical < size; vertical++) {
			for (let j = 0; j < 2; j++) {
				const c = right - j;
				const upward = ((right + 1) & 2) === 0;
				const r = upward ? size - 1 - vertical : vertical;
				if (modules[r][c] !== null) continue;
				let bit = bitIndex < totalBits ? bitAt(bitIndex++) : 0;
				if (MASKS[mask](r, c)) bit ^= 1;
				modules[r][c] = bit === 1;
			}
		}
	}
	// Format information: EC level M indicator 00, mask, BCH, XOR mask.
	const data = mask; // (0b00 << 3) | mask
	let rem = data;
	for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
	const formatBits = ((data << 10) | rem) ^ 0x5412;
	const bit = (i) => ((formatBits >>> i) & 1) === 1;
	// First copy wraps the top-left finder: down column 8, then
	// left along row 8. Second copy splits along the other finders.
	for (let i = 0; i <= 5; i++) modules[i][8] = bit(i);
	modules[7][8] = bit(6);
	modules[8][8] = bit(7);
	modules[8][7] = bit(8);
	for (let i = 9; i < 15; i++) modules[8][14 - i] = bit(i);
	for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = bit(i);
	for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = bit(i);
	modules[size - 8][8] = true;
	return modules;
}

// Penalty scoring (the four QR mask-evaluation rules, simplified
// run-history form). Only used to choose among valid masks.
function penalty(modules) {
	const size = modules.length;
	let score = 0;
	const lines = [];
	for (let r = 0; r < size; r++) lines.push(modules[r]);
	for (let c = 0; c < size; c++) lines.push(modules.map((row) => row[c]));
	for (const line of lines) {
		let runColor = line[0],
			runLength = 1;
		for (let i = 1; i <= size; i++) {
			if (i < size && line[i] === runColor) runLength++;
			else {
				if (runLength >= 5) score += runLength - 2;
				runColor = line[i];
				runLength = 1;
			}
		}
		const text = line.map((v) => (v ? "1" : "0")).join("");
		for (const pattern of ["10111010000", "00001011101"]) {
			let at = text.indexOf(pattern);
			while (at !== -1) {
				score += 40;
				at = text.indexOf(pattern, at + 1);
			}
		}
	}
	for (let r = 0; r < size - 1; r++)
		for (let c = 0; c < size - 1; c++)
			if (
				modules[r][c] === modules[r][c + 1] &&
				modules[r][c] === modules[r + 1][c] &&
				modules[r][c] === modules[r + 1][c + 1]
			)
				score += 3;
	const dark = modules.flat().filter(Boolean).length;
	const percent = (dark * 100) / (size * size);
	score += Math.floor(Math.abs(percent - 50) / 5) * 10;
	return score;
}

export function qrMatrix(text) {
	const bytes = [...new TextEncoder().encode(String(text ?? ""))];
	if (!bytes.length) throw Error("Standalone: QR payload is empty.");
	let version = 0;
	for (let v = 1; v <= 10; v++) {
		const capacity = BLOCKS_M[v][2].reduce(
			(sum, [count, each]) => sum + count * each,
			0,
		);
		const headerBits = 4 + (v <= 9 ? 8 : 16);
		if (headerBits + bytes.length * 8 <= capacity * 8) {
			version = v;
			break;
		}
	}
	if (!version)
		throw Error("Standalone: QR payload is too long for this receipt.");
	const codewords = interleavedCodewords(bytes, version);
	let best = null,
		bestScore = Infinity;
	for (let mask = 0; mask < 8; mask++) {
		const modules = buildMatrix(version, codewords, mask);
		const score = penalty(modules);
		if (score < bestScore) {
			bestScore = score;
			best = modules;
		}
	}
	return best;
}

// SVG path for the dark modules (with quiet zone), for the slip.
export function qrSvgPath(text, quiet = 4) {
	const modules = qrMatrix(text);
	const size = modules.length;
	let path = "";
	for (let r = 0; r < size; r++)
		for (let c = 0; c < size; c++)
			if (modules[r][c]) path += `M${c + quiet} ${r + quiet}h1v1h-1z`;
	return { path, size: size + quiet * 2 };
}
