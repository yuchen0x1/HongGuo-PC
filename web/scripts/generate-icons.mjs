// 纯 Node 生成网页版 PWA 图标（不依赖任何图像库；zlib + CRC32 手写最小 PNG 编码器）。
// 用法：node web/scripts/generate-icons.mjs
// 产物：web/public/icons/icon-192.png、icon-512.png、icon-maskable-512.png
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '../public/icons');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function insideRoundedRect(px, py, x0, y0, x1, y1, r) {
  if (px < x0 || px > x1 || py < y0 || py > y1) return false;
  const nearLeft = px < x0 + r;
  const nearRight = px > x1 - r;
  const nearTop = py < y0 + r;
  const nearBottom = py > y1 - r;
  if ((nearLeft || nearRight) && (nearTop || nearBottom)) {
    const cx = nearLeft ? x0 + r : x1 - r;
    const cy = nearTop ? y0 + r : y1 - r;
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy <= r * r;
  }
  return true;
}

function insideTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mixColor(c1, c2, t) {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

const RED_TOP = [240, 82, 63];
const RED_MID = [200, 50, 44];
const RED_BOTTOM = [142, 30, 25];
const WHITE = [255, 255, 255];

function backgroundAt(nx, ny) {
  // 垂直渐变 + 左上高光
  let color;
  if (ny < 0.5) color = mixColor(RED_TOP, RED_MID, ny / 0.5);
  else color = mixColor(RED_MID, RED_BOTTOM, (ny - 0.5) / 0.5);
  const dx = nx - 0.3;
  const dy = ny - 0.18;
  const highlight = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / 0.6);
  if (highlight > 0) color = mixColor(color, WHITE, highlight * 0.16);
  return color;
}

function renderIcon(size, { maskable = false } = {}) {
  const SS = 3;
  const rgba = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;
  const inset = 0;
  // 播放三角：居中略偏右的白色实心三角
  const tri = maskable
    ? { ax: 0.405, ay: 0.32, bx: 0.405, by: 0.68, cx: 0.69, cy: 0.5 }
    : { ax: 0.385, ay: 0.295, bx: 0.385, by: 0.705, cx: 0.715, cy: 0.5 };

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let covered = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          const nx = px / size;
          const ny = py / size;
          const inside = maskable ? true : insideRoundedRect(px, py, inset, inset, size - inset, size - inset, radius);
          if (!inside) continue;
          covered += 1;
          const inTri = insideTriangle(nx, ny, tri.ax, tri.ay, tri.bx, tri.by, tri.cx, tri.cy);
          const color = inTri ? WHITE : backgroundAt(nx, ny);
          rSum += color[0];
          gSum += color[1];
          bSum += color[2];
        }
      }
      const offset = (y * size + x) * 4;
      if (covered === 0) {
        rgba[offset] = 0;
        rgba[offset + 1] = 0;
        rgba[offset + 2] = 0;
        rgba[offset + 3] = 0;
      } else {
        const avg = covered;
        rgba[offset] = Math.round(rSum / avg);
        rgba[offset + 1] = Math.round(gSum / avg);
        rgba[offset + 2] = Math.round(bSum / avg);
        rgba[offset + 3] = Math.round((covered / (SS * SS)) * 255);
      }
    }
  }
  return encodePng(size, size, rgba);
}

function main() {
  mkdirSync(outDir, { recursive: true });
  const targets = [
    { file: 'icon-192.png', size: 192, maskable: false },
    { file: 'icon-512.png', size: 512, maskable: false },
    { file: 'icon-maskable-512.png', size: 512, maskable: true },
  ];
  for (const target of targets) {
    const png = renderIcon(target.size, { maskable: target.maskable });
    const filePath = path.join(outDir, target.file);
    writeFileSync(filePath, png);
    console.log(`generated ${path.relative(process.cwd(), filePath)} (${target.size}x${target.size}, ${png.length} bytes)`);
  }
}

main();
