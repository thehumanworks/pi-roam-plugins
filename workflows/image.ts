import { crc32, inflateSync } from "node:zlib";
import { type Image, MAX_IMAGE_BYTES } from "./schema.ts";

const MAX_BASE64 = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
const MAX_SIDE = 8192;
const MAX_PIXELS = 16_000_000;
const MAX_PNG_SCAN_BYTES = 48 * 1024 * 1024;
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const WEBP_KEY_FRAME = Buffer.from("9d012a", "hex");

/** Checks inline, still images before they reach a model. Does not reconstruct pixel values. */
export function validateImage(image: Image): void {
	if (image.data.length > MAX_BASE64) throw new Error("The image exceeds the 1 MiB attachment limit.");
	valid(image.data.length > 0 && image.data.length % 4 === 0);
	const bytes = Buffer.from(image.data, "base64");
	if (bytes.length > MAX_IMAGE_BYTES) throw new Error("The image exceeds the 1 MiB attachment limit.");
	valid(bytes.toString("base64") === image.data);

	switch (image.mimeType) {
		case "image/png":
			validatePng(bytes);
			return;
		case "image/jpeg":
			validateJpeg(bytes);
			return;
		case "image/webp":
			validateWebp(bytes);
			return;
		default:
			valid(false);
	}
}

function valid(test: unknown): asserts test {
	if (!test) throw new Error("The image is invalid. Use a complete PNG, JPEG, or WebP file.");
}

function dimensions(width: number, height: number): void {
	valid(width > 0 && height > 0);
	if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
		throw new Error("The image is too large. Use at most 8,192 pixels per side and 16 megapixels total.");
	}
}

function animated(): Error {
	return new Error("Animated images are not supported. Export one frame as a PNG, JPEG, or WebP.");
}

function validatePng(bytes: Buffer): void {
	// Read the first chunk to bound decompression before touching its data stream.
	valid(bytes.length >= 33 && bytes.subarray(0, 8).equals(PNG));
	valid(bytes.readUInt32BE(8) === 13 && bytes.toString("latin1", 12, 16) === "IHDR");
	const width = bytes.readUInt32BE(16);
	const height = bytes.readUInt32BE(20);
	dimensions(width, height);
	const depth = bytes.readUInt8(24);
	const color = bytes.readUInt8(25);
	const interlace = bytes.readUInt8(28);
	const channels = new Map([
		[0, 1],
		[2, 3],
		[3, 1],
		[4, 2],
		[6, 4],
	]).get(color);
	const depths = color === 0 ? [1, 2, 4, 8, 16] : color === 3 ? [1, 2, 4, 8] : [8, 16];
	valid(channels !== undefined && depths.includes(depth));
	valid(bytes.readUInt8(26) === 0 && bytes.readUInt8(27) === 0 && interlace <= 1);
	const data: Buffer[] = [];
	let palette = false;
	let dataEnded = false;
	for (let at = 8; at + 12 <= bytes.length; ) {
		const size = bytes.readUInt32BE(at);
		const end = at + 12 + size;
		valid(end <= bytes.length);
		const type = bytes.toString("latin1", at + 4, at + 8);
		valid(/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type));
		valid(crc32(bytes.subarray(at + 4, end - 4)) === bytes.readUInt32BE(end - 4));
		if (data.length > 0 && type !== "IDAT") dataEnded = true;
		switch (type) {
			case "IHDR":
				valid(at === 8);
				break;
			case "PLTE":
				valid(!palette && data.length === 0 && color !== 0 && color !== 4);
				valid(size > 0 && size % 3 === 0 && size / 3 <= (color === 3 ? 2 ** depth : 256));
				palette = true;
				break;
			case "IDAT":
				valid(!dataEnded && (color !== 3 || palette));
				data.push(bytes.subarray(at + 8, end - 4));
				break;
			case "IEND":
				valid(size === 0 && end === bytes.length && data.length > 0);
				validatePngScan(Buffer.concat(data), width, height, channels * depth, interlace === 1);
				return;
			case "acTL":
			case "fcTL":
			case "fdAT":
				throw animated();
			default:
				// Unknown critical chunks cannot be ignored, unlike ancillary metadata.
				valid(type.charCodeAt(0) >= 97);
		}
		at = end;
	}
	valid(false); // Missing or incomplete IEND.
}

// Adam7 (interlaced) passes: first column, first row, column step, row step.
const ADAM7 = [
	[0, 0, 8, 8],
	[4, 0, 8, 8],
	[0, 4, 4, 8],
	[2, 0, 4, 4],
	[0, 2, 2, 4],
	[1, 0, 2, 2],
	[0, 1, 1, 2],
] as const;

function validatePngScan(bytes: Buffer, width: number, height: number, bitsPerPixel: number, interlace: boolean): void {
	const layout = (interlace ? ADAM7 : ([[0, 0, 1, 1]] as const)).flatMap(([x, y, dx, dy]) => {
		if (width <= x || height <= y) return [];
		return [
			{ row: 1 + Math.ceil((Math.ceil((width - x) / dx) * bitsPerPixel) / 8), count: Math.ceil((height - y) / dy) },
		];
	});
	const size = layout.reduce((total, { row, count }) => total + row * count, 0);
	if (size > MAX_PNG_SCAN_BYTES)
		throw new Error("The PNG expands to too much data. Resize it or export it as an 8-bit image.");
	let result: unknown;
	try {
		result = inflateSync(bytes, { maxOutputLength: size, info: true });
	} catch {
		valid(false);
	}
	// `info` gives the amount of input consumed; PNG does not allow data after its single zlib stream.
	valid(result !== null && typeof result === "object" && "buffer" in result && Buffer.isBuffer(result.buffer));
	valid(
		"engine" in result &&
			result.engine !== null &&
			typeof result.engine === "object" &&
			"bytesWritten" in result.engine &&
			result.engine.bytesWritten === bytes.length,
	);
	const scan = result.buffer;
	valid(scan.length === size);
	let at = 0;
	for (const { row, count } of layout) {
		for (let n = 0; n < count; n++, at += row) valid(scan.readUInt8(at) <= 4);
	}
}

function validateJpeg(bytes: Buffer): void {
	valid(bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8);
	let components = 0;
	let frameMarker = 0;
	let quantization = false;
	let huffman = false;
	let scanned = false;
	let at = 2;
	while (at < bytes.length) {
		valid(bytes[at++] === 0xff);
		while (bytes[at] === 0xff) at++;
		const marker = bytes[at++];
		if (marker === 0xd9) {
			valid(scanned && at === bytes.length);
			return;
		}
		valid(marker !== undefined && marker >= 0xc0 && marker !== 0xd8 && !(marker >= 0xd0 && marker <= 0xd7));
		valid(at + 2 <= bytes.length);
		const length = bytes.readUInt16BE(at);
		const next = at + length;
		valid(length >= 2 && next <= bytes.length);
		if (marker === 0xdb) {
			valid(length >= 67);
			quantization = true;
		} else if (marker === 0xc4) {
			valid(length >= 20);
			huffman = true;
		} else if (marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) {
			valid(components === 0 && length >= 11);
			frameMarker = marker;
			components = bytes.readUInt8(at + 7);
			valid(components >= 1 && components <= 4 && length === 8 + 3 * components);
			dimensions(bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 3));
		}
		if (marker === 0xda) {
			valid(components > 0 && length >= 8);
			valid(quantization || (frameMarker & 3) === 3); // Lossless JPEG does not use quantization.
			valid(huffman || (frameMarker & 8) !== 0); // Arithmetic modes do not use Huffman tables.
			const count = bytes.readUInt8(at + 2);
			valid(count >= 1 && count <= components && length === 6 + 2 * count);
			at = nextJpegMarker(bytes, next);
			scanned = true;
		} else at = next;
	}
	valid(false); // Missing EOI even if the last segment ended at EOF.
}

function nextJpegMarker(bytes: Buffer, at: number): number {
	let hasData = false;
	while (at < bytes.length) {
		const start = at;
		if (bytes[at++] !== 0xff) {
			hasData = true;
			continue;
		}
		while (bytes[at] === 0xff) at++;
		const marker = bytes[at++];
		if (marker === 0)
			hasData = true; // Escaped literal 0xff, not a marker.
		else if (marker === undefined || marker < 0xd0 || marker > 0xd7) {
			valid(marker !== undefined && hasData);
			return start;
		}
	}
	valid(false);
}

function validateWebp(bytes: Buffer): void {
	valid(bytes.length >= 20 && bytes.toString("latin1", 0, 4) === "RIFF");
	valid(bytes.toString("latin1", 8, 12) === "WEBP" && bytes.readUInt32LE(4) + 8 === bytes.length);
	let canvas: { width: number; height: number; alpha: boolean } | undefined;
	let alpha = false;
	let frame = false;
	let at = 12;
	while (at + 8 <= bytes.length) {
		const type = bytes.toString("latin1", at, at + 4);
		const size = bytes.readUInt32LE(at + 4);
		const start = at + 8;
		const end = start + size;
		const next = end + (size % 2);
		valid(next <= bytes.length && (size % 2 === 0 || bytes[end] === 0));
		if (type === "ANIM" || type === "ANMF") throw animated();
		if (type === "VP8X") {
			valid(at === 12 && size === 10 && (bytes.readUInt32BE(start) & 0xc1ffffff) === 0);
			const flags = bytes.readUInt8(start);
			if (flags & 2) throw animated();
			canvas = {
				width: 1 + bytes.readUIntLE(start + 4, 3),
				height: 1 + bytes.readUIntLE(start + 7, 3),
				alpha: (flags & 0x10) !== 0,
			};
			dimensions(canvas.width, canvas.height);
		} else if (type === "ALPH") {
			valid(canvas?.alpha && !alpha && !frame && size >= 2);
			const flags = bytes.readUInt8(start);
			valid((flags & 0xe2) === 0);
			if ((flags & 1) === 0) valid(size === 1 + canvas.width * canvas.height);
			alpha = true;
		} else if (type === "VP8 " || type === "VP8L") {
			valid(!frame && (type === "VP8L" ? !alpha : alpha === (canvas?.alpha ?? false)));
			const [width, height] = webpFrame(bytes.subarray(start, end), type);
			dimensions(width, height);
			valid(canvas === undefined || (width === canvas.width && height === canvas.height));
			frame = true;
		}
		at = next;
	}
	valid(frame && at === bytes.length);
}

function webpFrame(payload: Buffer, type: "VP8 " | "VP8L"): [number, number] {
	if (type === "VP8L") {
		valid(payload.length > 5 && payload.readUInt8(0) === 0x2f);
		const header = payload.readUInt32LE(1);
		valid(header >>> 29 === 0);
		return [(header & 0x3fff) + 1, ((header >>> 14) & 0x3fff) + 1];
	}
	valid(payload.length > 10 && payload.subarray(3, 6).equals(WEBP_KEY_FRAME));
	const tag = payload.readUIntLE(0, 3);
	valid((tag & 0x11) === 0x10 && ((tag >>> 1) & 7) <= 3); // A visible key frame.
	const firstPartition = tag >>> 5;
	valid(firstPartition > 0 && firstPartition < payload.length - 10);
	return [payload.readUInt16LE(6) & 0x3fff, payload.readUInt16LE(8) & 0x3fff];
}
