import { inflateSync } from "node:zlib";

export interface RgbImage {
  width: number;
  height: number;
  /** 3 bytes per pixel */
  rgb: Uint8Array;
}

interface Opened {
  width: number;
  height: number;
  /** bytes per pixel in a line */
  channels: number;
  /** red, green, blue and alpha of every colour, for pictures that only number their colours */
  palette: Uint8Array | null;
  /** bits for such a number: a picture with few colours packs several pixels into a byte */
  bits: number;
  /** The lines one after the other. Each one is only good until the next. */
  lines: Generator<Uint8Array>;
}

/**
 * Minimal PNG reader for maps, without interlacing. Heights and the plans of the
 * survey office are the only PNGs the server ever opens, so a dependency would be
 * more to maintain than these lines.
 */
function open(buf: Buffer): Opened {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let pos = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  let bits = 8;
  let palette: Uint8Array | null = null;
  const idat: Buffer[] = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [depth, color, , , interlace] = data.subarray(8, 13);
      channels = { 2: 3, 3: 1, 6: 4 }[color] ?? 0;
      bits = depth;
      if ((depth !== 8 && !(color === 3 && depth < 8)) || interlace !== 0 || !channels) throw new Error(`unsupported PNG (depth ${depth}, colour ${color})`);
      if (color === 3) palette = new Uint8Array(256 * 4).fill(255);
    } else if (type === "PLTE" && palette) for (let i = 0; i < len / 3; i++) palette.set(data.subarray(i * 3, i * 3 + 3), i * 4);
    else if (type === "tRNS" && palette) data.forEach((a, i) => (palette![i * 4 + 3] = a));
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  return { width, height, channels, palette, bits, lines: lines(inflateSync(Buffer.concat(idat)), Math.ceil((width * channels * bits) / 8), height, channels) };
}

function* lines(raw: Buffer, stride: number, height: number, channels: number): Generator<Uint8Array> {
  let prev = new Uint8Array(stride);
  let line = new Uint8Array(stride);
  for (let y = 0, p = 0; y < height; y++, p += stride) {
    const filter = raw[p++];
    line.set(raw.subarray(p, p + stride));
    if (filter)
      for (let i = 0; i < stride; i++) {
        const a = i >= channels ? line[i - channels] : 0;
        const b = prev[i];
        const c = i >= channels ? prev[i - channels] : 0;
        let add = 0;
        if (filter === 1) add = a;
        else if (filter === 2) add = b;
        else if (filter === 3) add = (a + b) >> 1;
        else if (filter === 4) {
          const q = a + b - c;
          const pa = Math.abs(q - a);
          const pb = Math.abs(q - b);
          const pc = Math.abs(q - c);
          add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        line[i] = (line[i] + add) & 255;
      }
    yield line;
    [prev, line] = [line, prev];
  }
}

export function decodePng(buf: Buffer): RgbImage {
  const { width, height, channels, palette, lines } = open(buf);
  if (palette) throw new Error("unsupported PNG (colour 3)");
  const rgb = new Uint8Array(width * height * 3);
  let at = 0;
  for (const line of lines)
    for (let x = 0; x < width; x++) {
      rgb[at++] = line[x * channels];
      rgb[at++] = line[x * channels + 1];
      rgb[at++] = line[x * channels + 2];
    }
  return { width, height, rgb };
}

/** A plan whose colours mean something: `meaning` gets each colour and says with a small number what it stands for. */
export function decodePlan(buf: Buffer, meaning: (r: number, g: number, b: number, a: number) => number): { width: number; height: number; at: Uint8Array } {
  const { width, height, channels, palette, bits, lines } = open(buf);
  const at = new Uint8Array(width * height);
  const [perByte, most] = [8 / bits, 2 ** bits - 1];
  const known = palette && Uint8Array.from({ length: 256 }, (_, i) => meaning(palette[i * 4], palette[i * 4 + 1], palette[i * 4 + 2], palette[i * 4 + 3]));
  let k = 0;
  // Most pixels look like the one before.
  let [r0, g0, b0, a0, same] = [-1, -1, -1, -1, 0];
  for (const line of lines) {
    if (known && bits === 8) for (let x = 0; x < width; x++) at[k++] = known[line[x]];
    else if (known) for (let x = 0; x < width; x++) at[k++] = known[(line[Math.floor(x / perByte)] >> (8 - bits - (x % perByte) * bits)) & most];
    else
      for (let i = 0; i < line.length; i += channels) {
        const [r, g, b, a] = [line[i], line[i + 1], line[i + 2], channels === 4 ? line[i + 3] : 255];
        if (r !== r0 || g !== g0 || b !== b0 || a !== a0) [r0, g0, b0, a0, same] = [r, g, b, a, meaning(r, g, b, a)];
        at[k++] = same;
      }
  }
  return { width, height, at };
}
