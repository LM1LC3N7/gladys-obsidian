// Generates cover.png (800x534) for gladys-obsidian: plain Node, no dependency.
// The official Obsidian logo (assets/obsidian-logo.png, rasterized without any
// change from https://obsidian.md/images/obsidian-logo-gradient.svg, the brand
// page) on the left; a daily note card with open tasks and a house adding a
// line to it on the right, on a dark violet gradient. The logo is drawn as is:
// no recoloring, no distortion (Obsidian's brand rules).
// Usage: node scripts/cover.mjs cover.png
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';

const W = 800;
const H = 534;
const px = Buffer.alloc(W * H * 3);
const set = (x, y, [r, g, b], a = 1) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = px[i] * (1 - a) + r * a;
  px[i + 1] = px[i + 1] * (1 - a) + g * a;
  px[i + 2] = px[i + 2] * (1 - a) + b * a;
};
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const t = (x / W + y / H) / 2;
    set(x, y, [38 + 20 * t, 30 + 12 * t, 62 + 40 * t]);
  }
}
const white = [255, 255, 255];
const dark = [30, 36, 60];
const disc = (cx, cy, r, color, alpha = 1) => {
  for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y += 1) {
    for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x += 1) {
      const a = Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
// Rounded rectangle, anti-aliased corners.
const box = (x0, y0, x1, y1, r, color, alpha = 1) => {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const cx = Math.min(Math.max(x, x0 + r), x1 - r);
      const cy = Math.min(Math.max(y, y0 + r), y1 - r);
      const a = Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
const line = (x0, y0, x1, y1, width, color) => {
  const minX = Math.floor(Math.min(x0, x1) - width);
  const maxX = Math.ceil(Math.max(x0, x1) + width);
  const minY = Math.floor(Math.min(y0, y1) - width);
  const maxY = Math.ceil(Math.max(y0, y1) + width);
  const len2 = (x1 - x0) ** 2 + (y1 - y0) ** 2;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const t = Math.max(0, Math.min(1, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / len2));
      const d = Math.hypot(x - (x0 + t * (x1 - x0)), y - (y0 + t * (y1 - y0)));
      const a = Math.max(0, Math.min(1, width / 2 - d + 0.5));
      if (a > 0) set(x, y, color, a);
    }
  }
};

/** Decodes an 8-bit RGBA, non-interlaced PNG (what rsvg-convert writes). */
function readPng(file) {
  const buf = readFileSync(file);
  let pos = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error('RGBA 8-bit only');
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= 4 ? out[y * stride + x - 4] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? out[(y - 1) * stride + x - 4] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      const pred = [0, a, b, (a + b) >> 1, paeth][filter];
      out[y * stride + x] = (v + pred) & 0xff;
    }
  }
  return { width, height, data: out };
}

// Soft halo behind the logo.
disc(200, 267, 190, white, 0.05);
// The official logo, pixel for pixel (alpha blended on the background).
const logo = readPng(new URL('../assets/obsidian-logo.png', import.meta.url));
const lx = 200 - logo.width / 2;
const ly = 267 - logo.height / 2;
for (let y = 0; y < logo.height; y += 1) {
  for (let x = 0; x < logo.width; x += 1) {
    const i = (y * logo.width + x) * 4;
    const a = logo.data[i + 3] / 255;
    if (a > 0) set(lx + x, ly + y, [logo.data[i], logo.data[i + 1], logo.data[i + 2]], a);
  }
}

// The daily note: a card, a title, two lines of text, three tasks (one done).
const violet = [124, 92, 230];
const paper = [246, 244, 252];
box(400, 90, 720, 400, 24, paper);
box(430, 120, 600, 140, 8, dark);
box(430, 165, 690, 177, 6, dark, 0.35);
box(430, 190, 640, 202, 6, dark, 0.35);
for (const [i, done] of [
  [0, true],
  [1, false],
  [2, false],
]) {
  const y = 235 + i * 45;
  box(430, y, 454, y + 24, 6, violet, done ? 1 : 0.25);
  box(434, y + 4, 450, y + 20, 4, paper, done ? 0 : 1);
  if (done) {
    line(436, y + 12, 441, y + 17, 4, white);
    line(441, y + 17, 449, y + 7, 4, white);
  }
  box(470, y + 6, done ? 620 : 660 - i * 30, y + 18, 6, dark, done ? 0.25 : 0.5);
}
// The line being added, highlighted.
box(425, 365, 700, 390, 10, violet, 0.2);
box(440, 372, 600, 383, 5, violet);

// The house adding it.
line(560, 455, 620, 410, 12, white);
line(620, 410, 680, 455, 12, white);
box(572, 455, 668, 515, 8, white);
box(608, 480, 632, 515, 5, dark);
line(620, 400, 620, 393, 6, violet);
disc(620, 398, 6, violet);

// PNG encoding.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y += 1) {
  raw[y * (W * 3 + 1)] = 0;
  px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(process.argv[2] ?? 'cover.png', png);
console.log('cover', png.length, 'bytes');
