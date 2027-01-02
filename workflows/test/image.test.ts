import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { validateImage } from "../image.ts";
import { type Image, MAX_IMAGE_BYTES } from "../schema.ts";

// Tiny colored files encoded by Pillow. Keep actual codec payloads, not just format headers.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM0WXeKgYGBiQEMABOkAbCkzaqoAAAAAElFTkSuQmCC";
const JPEG =
	"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwC0A+h3/9k=";
const PROGRESSIVE_JPEG =
	"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAVAQEBAAAAAAAAAAAAAAAAAAAEBf/aAAwDAQACEAMQAAABsHw//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD7/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPxB//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPxB//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxB//9k=";
const WEBP = "UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+21H/8bshUPt5/+xm/PR/PR/qGAAA";
const LOSSLESS_WEBP = "UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAdQ19JUuf+BiOh/AAA=";
const ALPHA_WEBP = "UklGRkAAAABXRUJQVlA4WAoAAAAQAAAAAAAAAAAAQUxQSAIAAAAAAFZQOCAYAAAAMAEAnQEqAQABAAFAJiWkAANwAP79NmgA";
const INTERLACED_PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAAkAAAAJAQMAAAGtWKTFAAAAA1BMVEUAAP+KeNJXAAAADElEQVQI12NgIBYAAAAqAAGzwmscAAAAAElFTkSuQmCC";

const images: Image[] = [
	{ mimeType: "image/png", data: PNG },
	{ mimeType: "image/png", data: INTERLACED_PNG },
	{ mimeType: "image/jpeg", data: JPEG },
	{ mimeType: "image/jpeg", data: PROGRESSIVE_JPEG },
	{ mimeType: "image/webp", data: WEBP },
	{ mimeType: "image/webp", data: LOSSLESS_WEBP },
	{ mimeType: "image/webp", data: ALPHA_WEBP },
];
const invalid = /The image is invalid/;
const dimensionError = /16 megapixels/;
const encoded = (mimeType: Image["mimeType"], bytes: Buffer): Image => ({ mimeType, data: bytes.toString("base64") });

test("accepts real PNG (including interlaced), baseline and progressive JPEG, and lossy, lossless and alpha WebP", () => {
	for (const image of images) assert.doesNotThrow(() => validateImage(image));
});

test("rejects every truncated prefix of the fixtures, including magic-only files", () => {
	for (const { mimeType, data } of images) {
		const bytes = Buffer.from(data, "base64");
		for (let size = 0; size < bytes.length; size++) {
			assert.throws(
				() => validateImage(encoded(mimeType, bytes.subarray(0, size))),
				invalid,
				`${mimeType}, ${size} bytes`,
			);
		}
	}
	assert.throws(() => validateImage({ mimeType: "image/png", data: "iVBORw0KGgo=" }), invalid);
});

test("rejects spoofed types, non-canonical base64, trailing bytes, and oversized attachments", () => {
	for (const image of images) {
		for (const mimeType of ["image/png", "image/jpeg", "image/webp"] as const) {
			if (mimeType !== image.mimeType) assert.throws(() => validateImage({ ...image, mimeType }), invalid);
		}
		const decoded = Buffer.from(image.data, "base64");
		assert.throws(() => validateImage(encoded(image.mimeType, Buffer.concat([decoded, Buffer.of(0)]))), invalid);
	}
	assert.throws(() => validateImage({ mimeType: "image/png", data: `data:image/png;base64,${PNG}` }), invalid);
	assert.throws(() => validateImage({ mimeType: "image/jpeg", data: JPEG.replace(/k=$/, "l=") }), invalid);
	assert.throws(() => validateImage({ mimeType: "image/png", data: `    ${PNG}` }), invalid);
	for (const bytes of [MAX_IMAGE_BYTES + 1, MAX_IMAGE_BYTES + 3]) {
		assert.throws(() => validateImage(encoded("image/png", Buffer.alloc(bytes))), /1 MiB/);
	}
});

test("rejects animation rather than applying the still-image pixel budget to every frame", () => {
	const apng =
		"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAACAAAAAgAAAAAAAAAAAAEAFAAA/uxSegAAABJJREFUeJxjNFl3ioGBgYkBDAATpAGwpM2qqAAAABpmY1RMAAAAAQAAAAIAAAACAAAAAAAAAAAAAQAUAABln7iuAAAAFmZkQVQAAAACeJxj1OhwY2BgYGIAAwALlAD6IIsydgAAAABJRU5ErkJggg==";
	const animatedWebp =
		"UklGRr4AAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GSAAAAAAAAAAAAAEAAAEAADIAAAJWUDggMAAAADABAJ0BKgIAAgABQCYloAADcAD+21H//8bx/cp/inyv///Yzf/89H//no/1DAAAAEFOTUZCAAAAAAAAAAAAAQAAAQAAMgAAAFZQOCAqAAAANAEAnQEqAgACAAAAJiWgAANwAP7uCmf+vvKHYpR///Ngf+3n/gjy0AAA";
	assert.throws(() => validateImage({ mimeType: "image/png", data: apng }), /Animated images are not supported/);
	assert.throws(
		() => validateImage({ mimeType: "image/webp", data: animatedWebp }),
		/Animated images are not supported/,
	);
});

test("rejects excessive dimensions from each format before inspecting pixel data", () => {
	const png = Buffer.from(PNG, "base64");
	png.writeUInt32BE(8193, 16);
	png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
	assert.throws(() => validateImage(encoded("image/png", png)), dimensionError);

	const jpeg = Buffer.from(JPEG, "base64");
	const sof = jpeg.indexOf(Buffer.of(0xff, 0xc0));
	assert.ok(sof >= 0);
	jpeg.writeUInt16BE(4096, sof + 5);
	jpeg.writeUInt16BE(4096, sof + 7);
	assert.throws(() => validateImage(encoded("image/jpeg", jpeg)), dimensionError);

	const webp = Buffer.from(WEBP, "base64");
	webp.writeUInt16LE(8193, 26);
	assert.throws(() => validateImage(encoded("image/webp", webp)), dimensionError);
	const lossless = Buffer.from(LOSSLESS_WEBP, "base64");
	lossless.writeUInt32LE(4095 | (4095 << 14), 21);
	assert.throws(() => validateImage(encoded("image/webp", lossless)), dimensionError);
	const extended = Buffer.from(ALPHA_WEBP, "base64");
	extended.writeUIntLE(8192, 24, 3);
	assert.throws(() => validateImage(encoded("image/webp", extended)), dimensionError);
});

test("rejects malformed image data even when the signature and outer end marker are present", () => {
	const png = Buffer.from(PNG, "base64");
	const idat = png.indexOf("IDAT");
	assert.ok(idat >= 4);
	png.writeUInt8(0, idat + 4);
	assert.throws(() => validateImage(encoded("image/png", png)), invalid); // CRC mismatch.
	const crcAt = idat + 4 + png.readUInt32BE(idat - 4);
	png.writeUInt32BE(crc32(png.subarray(idat, crcAt)), crcAt);
	assert.throws(() => validateImage(encoded("image/png", png)), invalid); // Broken zlib data, valid CRC.

	const jpeg = Buffer.from(JPEG, "base64");
	const sos = jpeg.indexOf(Buffer.of(0xff, 0xda));
	assert.ok(sos >= 0);
	const scanAt = sos + 2 + jpeg.readUInt16BE(sos + 2);
	const noEntropy = Buffer.concat([jpeg.subarray(0, scanAt), jpeg.subarray(-2)]);
	assert.throws(() => validateImage(encoded("image/jpeg", noEntropy)), invalid);
	jpeg.writeUInt16BE(65535, sos + 2);
	assert.throws(() => validateImage(encoded("image/jpeg", jpeg)), invalid);

	const webp = Buffer.from(WEBP, "base64");
	webp.writeUIntLE(0xfffff0, 20, 3); // First partition points outside the frame chunk.
	assert.throws(() => validateImage(encoded("image/webp", webp)), invalid);
	const noFrame = Buffer.from(ALPHA_WEBP, "base64").subarray(0, 30);
	noFrame.writeUInt32LE(noFrame.length - 8, 4);
	assert.throws(() => validateImage(encoded("image/webp", noFrame)), invalid);
});
