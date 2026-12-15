// Recolor the original Clipper PNGs without resampling or changing their alpha.
// Supports the 8-bit RGBA, non-interlaced format used by src/icons/icon*.png.
const fs = require('node:fs');
const path = require('node:path');
const { inflateSync, deflateSync } = require('node:zlib');
const assert = require('node:assert/strict');
const directory = path.join(__dirname, '../src/icons');
const signature = Buffer.from('89504e470d0a1a0a', 'hex');

function decode(png) {
	assert.deepEqual(png.subarray(0, 8), signature);
	let header;
	const chunks = [];
	for (let offset = 8; offset < png.length;) {
		const length = png.readUInt32BE(offset);
		const type = png.toString('ascii', offset + 4, offset + 8);
		const data = png.subarray(offset + 8, offset + 8 + length);
		if (type === 'IHDR') header = data;
		if (type === 'IDAT') chunks.push(data);
		offset += length + 12;
	}
	assert.deepEqual([...header.subarray(8)], [8, 6, 0, 0, 0]);
	const width = header.readUInt32BE(0), height = header.readUInt32BE(4);
	const stride = width * 4;
	const raw = inflateSync(Buffer.concat(chunks));
	assert.equal(raw.length, (stride + 1) * height);
	const pixels = Buffer.alloc(stride * height);
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		assert.ok(filter <= 4);
		for (let x = 0; x < stride; x++) {
			const i = y * stride + x;
			const a = x >= 4 ? pixels[i - 4] : 0;
			const b = y > 0 ? pixels[i - stride] : 0;
			const c = x >= 4 && y > 0 ? pixels[i - stride - 4] : 0;
			const p = a + b - c;
			const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
			const prediction = [0, a, b, Math.floor((a + b) / 2), pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
			pixels[i] = (raw[y * (stride + 1) + x + 1] + prediction) & 255;
		}
	}
	return { header, width, height, pixels };
}

function chunk(type, data) {
	const body = Buffer.concat([Buffer.from(type), data]);
	let crc = 0xffffffff;
	for (const byte of body) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
	}
	const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
	return Buffer.concat([length, body, checksum]);
}

function encode({ header, width, height, pixels }) {
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
	return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

for (const size of [16, 48, 128]) {
	const original = decode(fs.readFileSync(path.join(directory, `icon${size}.png`)));
	assert.equal(original.width, size);
	assert.equal(original.height, size);
	for (const [color, hue] of [['red', 0], ['green', 140]]) {
		const pixels = Buffer.from(original.pixels);
		for (let i = 0; i < pixels.length; i += 4) {
			if (pixels[i + 3] === 0) continue;
			// Hue replacement preserves the original saturation and lightness.
			const low = Math.min(...pixels.subarray(i, i + 3));
			const high = Math.max(...pixels.subarray(i, i + 3));
			const chroma = high - low;
			const secondary = chroma * (1 - Math.abs((hue / 60) % 2 - 1));
			const rgb = hue === 0 ? [chroma, 0, 0] : [0, chroma, secondary];
			for (let channel = 0; channel < 3; channel++) pixels[i + channel] = Math.round(rgb[channel] + low);
		}
		const output = encode({ ...original, pixels });
		const verified = decode(output);
		for (let i = 3; i < pixels.length; i += 4) assert.equal(verified.pixels[i], original.pixels[i], 'Alpha must match the original pixel for pixel');
		fs.writeFileSync(path.join(directory, `${color}-${size}.png`), output);
		console.log(`${color}-${size}.png: original geometry and alpha preserved`);
	}
}
