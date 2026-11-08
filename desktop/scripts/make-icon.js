'use strict';

/**
 * 生成占位图标：256×256 PNG + 内嵌 PNG 的 ICO（不引用任何外部资源）。
 * 用法：node scripts/make-icon.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;
const ASSETS = path.join(__dirname, '..', 'assets');

function crc32(buffer) {
  let table = crc32.table;
  if (!table) {
    table = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      }
      table[index] = value >>> 0;
    }
    crc32.table = table;
  }
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = table[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crcBuf]);
}

function lerp(a, b, t) {
  return Math.round(a + (b - a) * t);
}

function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function buildPixels() {
  const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
  const bars = [
    { x: 74, h: 58 },
    { x: 104, h: 104 },
    { x: 134, h: 140 },
    { x: 164, h: 92 },
  ];
  const barWidth = 18;

  for (let y = 0; y < SIZE; y += 1) {
    const rowStart = y * (SIZE * 4 + 1);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < SIZE; x += 1) {
      const offset = rowStart + 1 + x * 4;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (insideRoundedRect(x, y, 8, 8, SIZE - 8, SIZE - 8, 52)) {
        const t = y / SIZE;
        r = lerp(0x12, 0x1d, t);
        g = lerp(0x1a, 0x2e, t);
        b = lerp(0x24, 0x40, t);
        a = 255;

        // 顶部柔光
        const glow = Math.max(0, 1 - Math.hypot(x - 118, y - 54) / 150);
        r = Math.min(255, r + Math.round(26 * glow));
        g = Math.min(255, g + Math.round(46 * glow));
        b = Math.min(255, b + Math.round(58 * glow));
      }

      for (const bar of bars) {
        const top = 128 - bar.h / 2;
        const bottom = 128 + bar.h / 2;
        if (insideRoundedRect(x, y, bar.x, top, bar.x + barWidth, bottom, barWidth / 2)) {
          const t = (128 - y) / 100 + 0.5;
          r = lerp(0x22, 0x67, Math.min(1, Math.max(0, t)));
          g = lerp(0xd3, 0xe8, Math.min(1, Math.max(0, t)));
          b = lerp(0xee, 0xff, Math.min(1, Math.max(0, t)));
          a = 255;
        }
      }

      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = a;
    }
  }
  return raw;
}

function buildPng(raw) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(png) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry[0] = 0; // 256
  entry[1] = 0; // 256
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(22, 12);
  return Buffer.concat([header, entry, png]);
}

fs.mkdirSync(ASSETS, { recursive: true });
const png = buildPng(buildPixels());
fs.writeFileSync(path.join(ASSETS, 'icon.png'), png);
fs.writeFileSync(path.join(ASSETS, 'icon.ico'), buildIco(png));
console.log(`[icon] ${path.join(ASSETS, 'icon.png')} ${png.length} bytes`);
console.log(`[icon] ${path.join(ASSETS, 'icon.ico')} ${png.length + 22} bytes`);
