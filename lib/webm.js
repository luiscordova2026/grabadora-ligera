// Lector/escritor mínimo de WebM (EBML). Sirve para partir una grabación larga en
// archivos WebM válidos y más pequeños, cortando entre paquetes Opus, sin recodificar.
const ID = {
  EBML: 0x1a45dfa3, SEGMENT: 0x18538067, INFO: 0x1549a966, SCALE: 0x2ad7b1,
  CLUSTER: 0x1f43b675, TIMECODE: 0xe7, SIMPLEBLOCK: 0xa3, DURATION: 0x4489,
};
const DESCEND = new Set([ID.SEGMENT, ID.INFO, ID.CLUSTER]);
const UNKNOWN = Uint8Array.of(0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff);

function vint(b, p, max, keepMarker) {
  if (p >= b.length) return null;
  let len = 1, mask = 0x80;
  while (len <= max && !(b[p] & mask)) { len++; mask >>= 1; }
  if (len > max || p + len > b.length) return null;
  let v = keepMarker ? b[p] : b[p] & (mask - 1);
  let ones = !keepMarker && v === mask - 1;
  for (let i = 1; i < len; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 0xff) ones = false; }
  return { v: ones ? -1 : v, len };
}
const readUint = (b, p, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[p + i]; return v; };

export function concat(parts) {
  const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
  let o = 0;
  for (const x of parts) { out.set(x, o); o += x.length; }
  return out;
}
function idBytes(id) { const a = []; for (; id > 0; id = Math.floor(id / 256)) a.unshift(id % 256); return Uint8Array.from(a); }
function size8(n) { const a = new Uint8Array(8); a[0] = 1; for (let i = 7; i > 0; i--, n = Math.floor(n / 256)) a[i] = n % 256; return a; }
function uint(n) { const a = []; do { a.unshift(n % 256); n = Math.floor(n / 256); } while (n > 0); return Uint8Array.from(a); }
const el = (id, parts) => [idBytes(id), size8(parts.reduce((s, x) => s + x.length, 0)), ...parts];

/** Lee los bloques de audio. Tolera archivos cortados (grabación recuperada tras un cierre). */
export function parseWebm(b) {
  let p = 0, scale = 1e6, clusterTime = 0, segData = -1, headerEnd = -1, ebmlEnd = 0, dur = null;
  const blocks = [];
  while (p < b.length) {
    const id = vint(b, p, 4, true); if (!id) break;
    const sz = vint(b, p + id.len, 8, false); if (!sz) break;
    const data = p + id.len + sz.len;
    if (id.v === ID.SEGMENT) segData = data;
    if (id.v === ID.CLUSTER && headerEnd < 0) headerEnd = p;
    if (DESCEND.has(id.v)) { p = data; continue; }
    if (sz.v < 0 || data + sz.v > b.length) break;
    if (id.v === ID.EBML) ebmlEnd = data + sz.v;
    else if (id.v === ID.SCALE) scale = readUint(b, data, sz.v);
    else if (id.v === ID.TIMECODE) clusterTime = readUint(b, data, sz.v);
    else if (id.v === ID.DURATION && (sz.v === 4 || sz.v === 8) && headerEnd < 0) dur = { data, len: sz.v };
    else if (id.v === ID.SIMPLEBLOCK) {
      const track = vint(b, data, 8, false);
      const rel = ((b[data + track.len] << 8) | b[data + track.len + 1]) << 16 >> 16;
      blocks.push({ time: clusterTime + rel, body: b.subarray(data, data + sz.v), relAt: track.len });
    }
    p = data + sz.v;
  }
  if (!ebmlEnd || segData < 0 || headerEnd < 0) throw new Error('No es un WebM válido');
  // El Segment queda con tamaño desconocido: así sirve para cualquier trozo.
  const header = concat([b.subarray(0, ebmlEnd), idBytes(ID.SEGMENT), UNKNOWN, b.subarray(segData, headerEnd)]);
  // Duration (en ticks) solo la traen los WebM de Android; durAt es su posición dentro de header.
  const durAt = dur && { at: ebmlEnd + 12 + dur.data - segData, len: dur.len };
  const duration = dur && new DataView(header.buffer, durAt.at, dur.len)[dur.len === 8 ? 'getFloat64' : 'getFloat32'](0);
  return { header, blocks, tickSec: scale / 1e9, duration, durAt };
}

/** Une segmentos WebM seguidos en uno solo. Salta los que no se pueden leer (el último si la app murió). */
export function mergeWebm(parts) {
  const ok = parts.map(b => { try { return parseWebm(b); } catch { return null; } }).filter(w => w?.blocks.length);
  if (!ok.length) throw new Error('Ningún segmento de audio se pudo leer');
  const { header, tickSec, durAt } = ok[0], frame = Math.round(0.02 / tickSec), blocks = [];
  let offset = 0;
  for (const w of ok) {
    const base = w.blocks[0].time;
    for (const x of w.blocks) blocks.push({ ...x, time: x.time - base + offset });
    offset = blocks.at(-1).time + frame;
  }
  // El Duration del primer segmento haría creer al reproductor que todo dura eso.
  if (durAt) new DataView(header.buffer, durAt.at, durAt.len)[durAt.len === 8 ? 'setFloat64' : 'setFloat32'](0, offset);
  return concat(buildPiece({ header, blocks }, { from: 0, to: blocks.length }));
}

/** Agrupa bloques en trozos de menos de maxBytes y maxSec. start/end en segundos del audio completo. */
export function planPieces({ header, blocks, tickSec }, { maxBytes = 18e6, maxSec = 600 } = {}) {
  const pieces = [];
  let from = 0, bytes = header.length;
  for (let i = 0; i < blocks.length; i++) {
    const add = blocks[i].body.length + 32;
    if (i > from && (bytes + add > maxBytes || (blocks[i].time - blocks[from].time) * tickSec >= maxSec)) {
      pieces.push({ from, to: i });
      from = i; bytes = header.length;
    }
    bytes += add;
  }
  if (blocks.length) pieces.push({ from, to: blocks.length });
  return pieces.map(x => ({
    ...x,
    start: blocks[x.from].time * tickSec,
    end: x.to < blocks.length ? blocks[x.to].time * tickSec : blocks[x.to - 1].time * tickSec + 0.02,
  }));
}

/** Arma un WebM independiente con los bloques [from, to); su tiempo empieza en 0. */
export function buildPiece({ header, blocks }, { from, to }) {
  const out = [header], base = blocks[from].time;
  let cl = null, clStart = 0;
  const flush = () => cl && out.push(...el(ID.CLUSTER, cl));
  for (let i = from; i < to; i++) {
    const { time, body, relAt } = blocks[i];
    // El tiempo relativo del bloque es int16: abrimos cluster nuevo antes de pasarnos.
    if (!cl || time - clStart > 30000) { flush(); clStart = time; cl = el(ID.TIMECODE, [uint(time - base)]); }
    const nb = body.slice(), rel = time - clStart;
    nb[relAt] = (rel >> 8) & 0xff; nb[relAt + 1] = rel & 0xff;
    cl.push(...el(ID.SIMPLEBLOCK, [nb]));
  }
  flush();
  return out;
}

export const ebmlTools = { ID, UNKNOWN, el, uint, idBytes };
