/**
 * A QR code for the terminal: up to 106 letters, which is plenty for a link.
 *
 * Only the small sizes and the weakest error correction, because then all data is
 * one block and nothing has to be shuffled. A clean screen needs no more.
 */

/** For the sizes 1 to 5: how many bytes hold data, and how many repair errors. */
const SIZES = [
  [19, 7],
  [34, 10],
  [55, 15],
  [80, 20],
  [108, 26],
];

// Arithmetic in the field of 256 numbers that the error correction uses.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = x & 128 ? (x << 1) ^ 0x11d : x << 1;
}
const times = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** The bytes that repair errors: what is left when the data is divided by the generator. */
function repair(data, n) {
  let g = [1];
  for (let i = 0; i < n; i++) {
    const next = [...g, 0];
    g.forEach((c, k) => (next[k + 1] ^= times(c, EXP[i])));
    g = next;
  }
  const rest = [...data, ...Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const c = rest[i];
    if (c) g.forEach((k, j) => (rest[i + j] ^= times(k, c)));
  }
  return rest.slice(data.length);
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** How hard a pattern is to read, by the four rules of the standard. */
function trouble(m) {
  const n = m.length;
  let sum = 0;
  const lines = [...m, ...m.map((_, c) => m.map((row) => row[c]))];
  for (const line of lines) {
    const s = line.map(Number).join("");
    for (const [run] of s.matchAll(/0{5,}|1{5,}/g)) sum += run.length - 2;
    for (const eye of ["10111010000", "00001011101"]) for (let i = s.indexOf(eye); i >= 0; i = s.indexOf(eye, i + 1)) sum += 40;
  }
  let dark = 0;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      dark += m[r][c];
      if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) sum += 3;
    }
  return sum + 10 * Math.floor(Math.abs((dark * 20) / (n * n) - 10));
}

/** The pattern as rows of 0 and 1, or null when the text is too long. */
export function qr(text) {
  const bytes = new TextEncoder().encode(text);
  const v = SIZES.findIndex(([room]) => bytes.length + 2 <= room);
  if (v < 0) return null;
  const [room, extra] = SIZES[v];

  // Four bits for "bytes follow", eight for how many, the bytes, an end, and filling.
  const bits = [0x4, bytes.length >> 4, bytes.length & 15, ...[...bytes].flatMap((b) => [b >> 4, b & 15]), 0];
  const data = [];
  for (let i = 0; i < bits.length; i += 2) data.push((bits[i] << 4) | bits[i + 1]);
  for (let i = 0; data.length < room; i++) data.push(i % 2 ? 0x11 : 0xec);
  const all = [...data, ...repair(data, extra)];

  const n = 21 + 4 * v;
  const m = Array.from({ length: n }, () => Array(n).fill(0));
  const fixed = Array.from({ length: n }, () => Array(n).fill(false));
  const put = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    m[r][c] = dark ? 1 : 0;
    fixed[r][c] = true;
  };
  for (let i = 8; i < n - 8; i++) {
    put(6, i, i % 2 === 0);
    put(i, 6, i % 2 === 0);
  }
  /** Rings around a middle: the three large eyes and the small one. */
  const eye = (r, c, size, light) => {
    for (let y = -size; y <= size; y++) for (let x = -size; x <= size; x++) put(r + y, c + x, !light.includes(Math.max(Math.abs(x), Math.abs(y))));
  };
  eye(3, 3, 4, [2, 4]);
  eye(3, n - 4, 4, [2, 4]);
  eye(n - 4, 3, 4, [2, 4]);
  if (v > 0) eye(n - 7, n - 7, 2, [1]);

  const write = (mask) => {
    let rest = (0b01 << 3) | mask;
    const word = rest;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ (rest & 0x200 ? 0x537 : 0);
    const format = ((word << 10) | (rest & 0x3ff)) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const dark = (format >> i) & 1;
      put(i < 6 ? i : i < 8 ? i + 1 : n - 15 + i, 8, dark);
      put(8, i < 8 ? n - 1 - i : i < 9 ? 7 : 14 - i, dark);
    }
    put(n - 8, 8, 1);
  };
  write(0); // keeps its place free

  // The data goes up and down in pairs of columns, from the right.
  const path = [];
  for (let c = n - 1, up = true; c > 0; c -= 2, up = !up) {
    if (c === 6) c--;
    for (let i = 0; i < n; i++) for (const x of [c, c - 1]) if (!fixed[up ? n - 1 - i : i][x]) path.push([up ? n - 1 - i : i, x]);
  }
  let best = null;
  for (let k = 0; k < 8; k++) {
    path.forEach(([r, c], i) => (m[r][c] = (((all[i >> 3] ?? 0) >> (7 - (i & 7))) & 1) ^ (MASKS[k](r, c) ? 1 : 0)));
    write(k);
    const t = trouble(m);
    if (!best || t < best.t) best = { t, m: m.map((row) => [...row]) };
  }
  return best.m;
}

/** Two rows in one line of text, black on white whatever the colours of the terminal are. */
export function draw(m, margin = 3) {
  const at = (r, c) => m[r]?.[c] ?? 0;
  const lines = [];
  for (let r = -margin; r < m.length + margin; r += 2) {
    let s = "";
    for (let c = -margin; c < m.length + margin; c++) s += " ▄▀█"[2 * at(r, c) + at(r + 1, c)];
    lines.push(`\x1b[107;30m${s}\x1b[0m`);
  }
  return lines.join("\n");
}
