// Draws the application icon and writes it in the formats Windows needs.
// No dependencies: the image is computed here and encoded with Node's zlib.
//
//   build/icon.ico            installer, executable and shortcuts (16-256 px)
//   src/assets/icon.png       window icon (256 px)
//   src/assets/tray.ico       system tray (16-48 px)
//
// The mark: two arrows, one each way (QuickApp <-> TallyPrime), on QuickApp's
// dark navy with its gold accent.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const desktop = resolve(import.meta.dirname, "..");

const NAVY_TOP = [28, 38, 60];
const NAVY_BOTTOM = [14, 20, 34];
const WHITE = [255, 255, 255];
const GOLD = [222, 168, 72];

/** Distance from point p to the segment a-b. */
function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Each arrow: a shaft and two strokes for the head. Coordinates in a 0..1 square.
const STROKE = 0.052;
const ARROWS = [
  { color: WHITE, segments: [[0.25, 0.37, 0.75, 0.37], [0.61, 0.24, 0.75, 0.37], [0.61, 0.5, 0.75, 0.37]] },
  { color: GOLD, segments: [[0.75, 0.63, 0.25, 0.63], [0.39, 0.5, 0.25, 0.63], [0.39, 0.76, 0.25, 0.63]] },
];

/** Colour of one point of the design, or null outside the rounded square. */
function sample(x, y) {
  const radius = 0.22;
  const cx = Math.min(Math.max(x, radius), 1 - radius);
  const cy = Math.min(Math.max(y, radius), 1 - radius);
  if (Math.hypot(x - cx, y - cy) > radius) return null;
  for (const arrow of ARROWS) {
    for (const [ax, ay, bx, by] of arrow.segments) {
      if (segmentDistance(x, y, ax, ay, bx, by) <= STROKE) return arrow.color;
    }
  }
  return NAVY_TOP.map((top, index) => top + (NAVY_BOTTOM[index] - top) * y);
}

/** RGBA pixels, anti-aliased by averaging a grid of samples per pixel. */
function render(size) {
  const grid = size >= 128 ? 4 : 6;
  const pixels = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0, g = 0, b = 0, covered = 0;
      for (let sy = 0; sy < grid; sy += 1) {
        for (let sx = 0; sx < grid; sx += 1) {
          const color = sample((px + (sx + 0.5) / grid) / size, (py + (sy + 0.5) / grid) / size);
          if (!color) continue;
          r += color[0]; g += color[1]; b += color[2]; covered += 1;
        }
      }
      const offset = (py * size + px) * 4;
      if (covered > 0) {
        pixels[offset] = Math.round(r / covered);
        pixels[offset + 1] = Math.round(g / covered);
        pixels[offset + 2] = Math.round(b / covered);
        pixels[offset + 3] = Math.round((covered / (grid * grid)) * 255);
      }
    }
  }
  return pixels;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
  return out;
}

function encodePng(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;  // bits per channel
  header[9] = 6;  // RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    pixels.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A 32-bit bitmap as stored inside an .ico: bottom-up BGRA plus an (empty) 1-bit mask. */
function encodeIcoBitmap(size, pixels) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // image + mask
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const image = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const from = ((size - 1 - y) * size + x) * 4;
      const to = (y * size + x) * 4;
      image[to] = pixels[from + 2];
      image[to + 1] = pixels[from + 1];
      image[to + 2] = pixels[from];
      image[to + 3] = pixels[from + 3];
    }
  }
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
  return Buffer.concat([header, image, mask]);
}

function encodeIco(sizes) {
  const images = sizes.map((size) => {
    const pixels = render(size);
    // 256 px is stored as PNG (the standard for large icons); smaller sizes as bitmaps.
    return { size, data: size >= 256 ? encodePng(size, pixels) : encodeIcoBitmap(size, pixels) };
  });
  const directory = Buffer.alloc(6 + images.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach((image, index) => {
    const entry = 6 + index * 16;
    directory[entry] = image.size >= 256 ? 0 : image.size;
    directory[entry + 1] = image.size >= 256 ? 0 : image.size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(image.data.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += image.data.length;
  });
  return Buffer.concat([directory, ...images.map((image) => image.data)]);
}

function save(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  console.log(`${path.slice(desktop.length + 1)}  ${data.length} bytes`);
}

save(join(desktop, "build", "icon.ico"), encodeIco([16, 24, 32, 48, 64, 128, 256]));
save(join(desktop, "src", "assets", "tray.ico"), encodeIco([16, 20, 24, 32, 48]));
save(join(desktop, "src", "assets", "icon.png"), encodePng(256, render(256)));
