// Draws the FilmDrop app icon (same design as icons/icon.svg) into PNGs, with no dependencies.
// Usage: node tools/make-icons.mjs
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const dir = new URL("../icons/", import.meta.url);

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    px.copy(raw, y * (size * 3 + 1) + 1, y * size * 3, (y + 1) * size * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const BG = [13, 13, 15], TOP = [255, 179, 71], BOT = [255, 106, 43];

// Inside test in the SVG's 512-unit space: a drop (circle r=116 at 256,300 plus a point at 256,84) minus three bars.
function inDrop(x, y) {
  const cx = 256, cy = 300, r = 116;
  if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) return true;
  if (y < 84 || y > cy) return false;
  // Upper part: width narrows linearly from the circle's edge up to the tip.
  const t = (cy - y) / (cy - 84);
  const half = r * (1 - t) ** 0.85;
  return Math.abs(x - cx) <= half;
}
function inBar(x, y) {
  const bars = [[186, 262, 140], [172, 302, 168], [186, 342, 140]];
  return bars.some(([bx, by, bw]) => {
    if (y < by || y > by + 14) return false;
    const r = 7, cy = by + 7;
    if (x >= bx + r && x <= bx + bw - r) return true;
    const ex = x < bx + r ? bx + r : bx + bw - r;
    return (x - ex) ** 2 + (y - cy) ** 2 <= r * r;
  });
}

function draw(size) {
  const px = Buffer.alloc(size * size * 3);
  const ss = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let acc = [0, 0, 0];
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const X = ((x + (sx + 0.5) / ss) / size) * 512, Y = ((y + (sy + 0.5) / ss) / size) * 512;
      let c = BG;
      if (inDrop(X, Y) && !inBar(X, Y)) {
        const t = (Y - 84) / (416 - 84);
        c = TOP.map((v, i) => v + (BOT[i] - v) * t);
      }
      acc = acc.map((v, i) => v + c[i]);
    }
    const o = (y * size + x) * 3;
    for (let i = 0; i < 3; i++) px[o + i] = Math.round(acc[i] / (ss * ss));
  }
  return png(size, px);
}

for (const [name, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]]) {
  writeFileSync(new URL(name, dir), draw(size));
  console.log("wrote", name);
}
