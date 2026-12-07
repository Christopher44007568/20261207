#!/usr/bin/env node
// 生成场景素材 hero-insert-v1.png（确定性、零依赖）。
// 布局稳定性回归要求修复前后快照使用同一素材版本，因此素材由脚本固定生成，
// 并在场景清单中记录 sha256 与版本号。
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, '../web/assets/img/hero-insert-v1.png');

const WIDTH = 640;
const HEIGHT = 260;

// 5x7 点阵字体（仅用于素材上的版本标签）
const FONT = {
  A: ['01110','10001','10001','11111','10001','10001','10001'],
  S: ['01111','10000','10000','01110','00001','00001','11110'],
  E: ['11111','10000','10000','11110','10000','10000','11111'],
  T: ['11111','00100','00100','00100','00100','00100','00100'],
  L: ['10000','10000','10000','10000','10000','10000','11111'],
  O: ['01110','10001','10001','10001','10001','10001','01110'],
  U: ['10001','10001','10001','10001','10001','10001','01110'],
  N: ['10001','11001','10101','10011','10001','10001','10001'],
  R: ['11110','10001','10001','11110','10100','10010','10001'],
  I: ['11111','00100','00100','00100','00100','00100','11111'],
  V: ['10001','10001','10001','10001','10001','01010','00100'],
  Y: ['10001','10001','01010','00100','00100','00100','00100'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  'v': ['00000','00000','10001','10001','10001','01010','00100'],
  '.': ['00000','00000','00000','00000','00000','01100','01100'],
  ' ': ['00000','00000','00000','00000','00000','00000','00000'],
};

function mix(a, b, t) {
  return Math.round(a + (b - a) * t);
}

function drawText(buf, text, x0, y0, scale, color) {
  let x = x0;
  for (const ch of text.toUpperCase()) {
    const glyph = FONT[ch] || FONT[' '];
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 5; col += 1) {
        if (glyph[row][col] !== '1') continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const px = x + col * scale + sx;
            const py = y0 + row * scale + sy;
            if (px < 0 || py < 0 || px >= WIDTH || py >= HEIGHT) continue;
            const i = (py * WIDTH + px) * 4;
            buf[i] = color[0]; buf[i + 1] = color[1]; buf[i + 2] = color[2]; buf[i + 3] = 255;
          }
        }
      }
    }
    x += 6 * scale;
  }
}

function fillRect(buf, x, y, w, h, color) {
  for (let py = y; py < y + h; py += 1) {
    for (let px = x; px < x + w; px += 1) {
      if (px < 0 || py < 0 || px >= WIDTH || py >= HEIGHT) continue;
      const i = (py * WIDTH + px) * 4;
      buf[i] = color[0]; buf[i + 1] = color[1]; buf[i + 2] = color[2]; buf[i + 3] = 255;
    }
  }
}

function fillCircle(buf, cx, cy, r, color) {
  for (let py = cy - r; py <= cy + r; py += 1) {
    for (let px = cx - r; px <= cx + r; px += 1) {
      const d2 = (px - cx) ** 2 + (py - cy) ** 2;
      if (d2 > r * r) continue;
      const i = (py * WIDTH + px) * 4;
      buf[i] = color[0]; buf[i + 1] = color[1]; buf[i + 2] = color[2]; buf[i + 3] = 255;
    }
  }
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([len, typeBytes, data, crc]);
}

function encodePng(rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = WIDTH * 4;
  const raw = Buffer.alloc((stride + 1) * HEIGHT);
  for (let y = 0; y < HEIGHT; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function main() {
  const rgba = Buffer.alloc(WIDTH * HEIGHT * 4);
  const top = [37, 99, 235];   // blue-600
  const bottom = [14, 165, 233]; // sky-500
  for (let y = 0; y < HEIGHT; y += 1) {
    const t = y / (HEIGHT - 1);
    for (let x = 0; x < WIDTH; x += 1) {
      const i = (y * WIDTH + x) * 4;
      rgba[i] = mix(top[0], bottom[0], t);
      rgba[i + 1] = mix(top[1], bottom[1], t);
      rgba[i + 2] = mix(top[2], bottom[2], t);
      rgba[i + 3] = 255;
    }
  }
  // 确定性几何构图：三张“卡片”与定位圆点
  fillCircle(rgba, 560, 58, 34, [255, 255, 255]);
  fillCircle(rgba, 560, 58, 20, [37, 99, 235]);
  fillRect(rgba, 48, 64, 150, 120, [255, 255, 255]);
  fillRect(rgba, 224, 64, 150, 120, [224, 242, 254]);
  fillRect(rgba, 400, 108, 150, 76, [255, 255, 255]);
  fillRect(rgba, 64, 84, 118, 14, [37, 99, 235]);
  fillRect(rgba, 64, 112, 96, 10, [147, 197, 253]);
  fillRect(rgba, 64, 134, 120, 10, [147, 197, 253]);
  fillRect(rgba, 240, 84, 118, 14, [14, 116, 144]);
  fillRect(rgba, 240, 112, 96, 10, [103, 232, 249]);
  fillRect(rgba, 240, 134, 120, 10, [103, 232, 249]);
  fillRect(rgba, 416, 128, 118, 12, [37, 99, 235]);
  fillRect(rgba, 416, 152, 90, 10, [147, 197, 253]);
  drawText(rgba, 'LAYOUT ASSET v1', 48, 208, 3, [255, 255, 255]);
  const png = encodePng(rgba);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, png);
  const hash = createHash('sha256').update(png).digest('hex');
  console.log(`wrote ${outPath} (${png.length} bytes)`);
  console.log(`sha256 ${hash}`);
}

main();
