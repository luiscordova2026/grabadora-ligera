// Lógica pura (sin DOM): tiempos, párrafos, exportación, reintentos y el grafo de conceptos.

import { tr } from './i18n.js';

export const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
export const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pad = (n, l = 2) => String(n).padStart(l, '0');

export function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${pad(m)}:${pad(x)}` : `${pad(m)}:${pad(x)}`;
}

export function srtTime(s) {
  const ms = Math.round(s * 1000);
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

/** Pasa las marcas de un trozo al tiempo del audio completo. */
export const shiftSegments = (segs, offset) =>
  segs.map(s => ({ start: s.start + offset, end: s.end + offset, text: (s.text || '').trim() })).filter(s => s.text);

export function toParagraphs(segs, { gap = 2, maxSec = 60 } = {}) {
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && s.start - last.end < gap && s.end - last.start < maxSec) { last.text += ' ' + s.text; last.end = s.end; }
    else out.push({ start: s.start, end: s.end, text: s.text });
  }
  return out;
}

export const toSRT = segs => segs.map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.text}\n`).join('\n');
export const toTXT = paras => paras.map(p => `[${fmtTime(p.start)}] ${p.text}`).join('\n\n');
export const toMD = (title, subject, paras, summary) =>
  `# ${title}\n\n${subject ? `**${tr('Materia:')}** ${subject}\n\n` : ''}${summary ? `${summary}\n\n` : ''}## ${tr('Transcripción')}\n\n` +
  paras.map(p => `**[${fmtTime(p.start)}]** ${p.text}`).join('\n\n') + '\n';

/** Parte la transcripción para tomar notas por partes, sin cortar párrafos. */
export function splitForNotes(paras, maxChars = 12000) {
  const parts = [];
  let cur = '';
  for (const p of paras) {
    const line = `[${fmtTime(p.start)}] ${p.text}\n`;
    if (cur && cur.length + line.length > maxChars) { parts.push(cur); cur = ''; }
    cur += line;
  }
  if (cur) parts.push(cur);
  return parts;
}

/** Milisegundos a esperar si el servicio lo pide; null si no hay que reintentar. */
export function retryAfterMs(status, header, body) {
  const n = parseFloat(header);
  if (header && !isNaN(n)) return n * 1000;
  const m = /try again in ([\dhms.]+)/i.exec(body || '');
  if (m) {
    let ms = 0;
    for (const [, v, u] of m[1].matchAll(/([\d.]+)(ms|h|m|s)/g)) ms += v * { ms: 1, s: 1e3, m: 6e4, h: 3.6e6 }[u];
    if (ms) return ms;
  }
  return status === 429 ? 10000 : null;
}

export function extractJSON(text) {
  try { return JSON.parse(text); } catch { /* el modelo a veces agrega texto alrededor */ }
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error(tr('La respuesta no trae JSON'));
  return JSON.parse(text.slice(a, b + 1));
}

export function mdToHtml(md) {
  let html = '', inList = false;
  for (const raw of (md || '').split('\n')) {
    const line = escapeHtml(raw.trim()).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    const li = /^(?:[-*]|\d+[.)]) (.*)/.exec(line), h = /^#{1,6} (.*)/.exec(line);
    if (!li && inList) { html += '</ul>'; inList = false; }
    if (li) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${li[1]}</li>`; }
    else if (h) html += `<h3>${h[1]}</h3>`;
    else if (line) html += `<p>${line}</p>`;
  }
  return html + (inList ? '</ul>' : '');
}

/** Segundo del audio donde aparece el concepto (o el párrafo que más palabras comparte). */
export function findTime(paras, name) {
  const n = norm(name);
  let hit = paras.find(p => norm(p.text).includes(n));
  if (!hit) {
    const words = n.split(' ').filter(w => w.length > 3);
    let best = 0;
    for (const p of paras) {
      const t = norm(p.text), c = words.filter(w => t.includes(w)).length;
      if (c > best) { best = c; hit = p; }
    }
  }
  return hit ? hit.start : null;
}

/** Embedding de respaldo sin internet: trigramas de letras. */
export function trigramVec(text, dim = 256) {
  const v = new Array(dim).fill(0), s = ` ${norm(text)} `;
  for (let i = 0; i < s.length - 2; i++) {
    let h = 0;
    for (let j = i; j < i + 3; j++) h = (h * 31 + s.charCodeAt(j)) >>> 0;
    v[h % dim]++;
  }
  const len = Math.hypot(...v) || 1;
  return v.map(x => x / len);
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return d / (Math.sqrt(na * nb) || 1);
}

export function removeRecording(g, recId) {
  for (const [k, c] of Object.entries(g.concepts)) {
    c.occ = c.occ.filter(o => o.recId !== recId);
    if (!c.occ.length) delete g.concepts[k];
  }
  g.rels = g.rels.filter(r => r.recId !== recId);
  return g;
}

/** Suma los conceptos de una clase al grafo. Volver a procesar la misma clase la reemplaza. */
export function mergeIntoGraph(g, ex, { recId, materia, paras, vectors }) {
  removeRecording(g, recId);
  const keyOf = name => `${norm(materia)}|${norm(name)}`;
  (ex.conceptos || []).forEach((c, i) => {
    if (!c?.nombre) return;
    const key = keyOf(c.nombre);
    const node = g.concepts[key] ??= { key, name: c.nombre.trim(), materia, def: '', tema: '', subtema: '', occ: [] };
    node.def ||= c.definicion || '';
    node.tema ||= c.tema || tr('General');
    node.subtema ||= c.subtema || '';
    if (vectors?.[i]) node.vec = vectors[i];
    node.occ.push({ recId, t: findTime(paras, c.nombre) });
  });
  for (const r of ex.relaciones || []) {
    const a = keyOf(r.de), b = keyOf(r.a);
    if (a !== b && g.concepts[a] && g.concepts[b]) g.rels.push({ a, b, type: r.tipo || tr('se relaciona con'), recId });
  }
  return g;
}

/** Pares de conceptos parecidos; cross = vienen de materias distintas. */
export function similarLinks(g, threshold) {
  const cs = Object.values(g.concepts), out = [];
  for (let i = 0; i < cs.length; i++) {
    for (let j = i + 1; j < cs.length; j++) {
      const sim = cosine(cs[i].vec, cs[j].vec);
      if (sim >= threshold) out.push({ a: cs[i].key, b: cs[j].key, sim, cross: cs[i].materia !== cs[j].materia });
    }
  }
  return out;
}

const STOP = new Set(['para', 'como', 'cual', 'cuales', 'donde', 'cuando', 'sobre', 'entre', 'esta', 'este', 'estos', 'esto', 'pero', 'porque', 'tiene', 'hace', 'explica', 'explico', 'dijo', 'clase', 'profesor', 'significa',
  'what', 'when', 'where', 'which', 'does', 'this', 'that', 'these', 'with', 'from', 'about', 'have', 'class', 'explain', 'mean', 'means']);
/** Párrafos de todas las clases ordenados por cuántas palabras de la pregunta comparten. */
// shortcut: búsqueda por palabras, no por significado; usar embeddings de párrafos si falla con sinónimos.
export function rankParagraphs(question, docs, k = 12) {
  const words = [...new Set(norm(question).split(/[^a-z0-9]+/).filter(w => w.length > 3 && !STOP.has(w)))];
  const hits = [];
  for (const d of docs) {
    for (const p of d.paras) {
      const t = norm(p.text), score = words.filter(w => t.includes(w)).length;
      if (score) hits.push({ recId: d.recId, name: d.name, start: p.start, text: p.text, score });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, k);
}

/** Repetición espaciada (cajas de Leitner): acertar sube de caja y espacia el repaso; fallar vuelve en 10 min. */
const BOX_DAYS = [0, 1, 3, 7, 14, 30, 60];
export function reviewCard(c, ok, now = Date.now()) {
  if (!ok) return { ...c, box: 0, due: now + 10 * 60e3 };
  const box = Math.min(c.box + 1, BOX_DAYS.length - 1);
  return { ...c, box, due: now + BOX_DAYS[box] * 864e5 };
}

/** Valida una clase que mandó otra persona: solo pasan los campos conocidos y con el tipo correcto. */
export function parseShared(o) {
  const m = o?.meta, str = s => typeof s === 'string', num = n => Number.isFinite(n);
  if (o?.app !== 'grabadora-ligera' || !str(m?.id) || !/^[\w-]{1,64}$/.test(m.id) || !str(m.name)) throw new Error(tr('El archivo no es una clase de Grabadora ligera.'));
  const segments = Array.isArray(o.segments)
    ? o.segments.filter(s => num(s?.start) && num(s.end) && str(s.text)).map(({ start, end, text }) => ({ start, end, text }))
    : [];
  return {
    meta: {
      id: m.id, name: m.name.slice(0, 200), subject: str(m.subject) ? m.subject.slice(0, 200) : '',
      created: num(m.created) ? m.created : Date.now(), duration: num(m.duration) ? m.duration : 0, size: 0, status: 'done', shared: true,
    },
    segments: segments.length ? segments : null,
    summary: str(o.summary) ? o.summary : null,
  };
}
