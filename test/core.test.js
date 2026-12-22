import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWebm, planPieces, buildPiece, concat, ebmlTools } from '../lib/webm.js';
import * as T from '../lib/text.js';
import { buildModel, layout } from '../lib/graph.js';

const { ID, UNKNOWN, el, uint, idBytes } = ebmlTools;

/** WebM falso como el de MediaRecorder: Segment y Clusters de tamaño desconocido. */
function fakeWebm(n, stepMs, perCluster) {
  const parts = [...el(ID.EBML, [Uint8Array.of(0x42, 0x86, 0x81, 0x01)]), idBytes(ID.SEGMENT), UNKNOWN,
    ...el(ID.INFO, el(ID.SCALE, [uint(1e6)])), ...el(0x1654ae6b, [Uint8Array.of(0xae, 0x80)])];
  for (let i = 0; i < n; i++) {
    const t = i * stepMs;
    if (i % perCluster === 0) parts.push(idBytes(ID.CLUSTER), UNKNOWN, ...el(ID.TIMECODE, [uint(t)]));
    const rel = t - Math.floor(i / perCluster) * perCluster * stepMs;
    const body = new Uint8Array(54).fill(i % 256);
    body.set([0x81, rel >> 8, rel & 0xff, 0x80]);
    parts.push(...el(ID.SIMPLEBLOCK, [body]));
  }
  return concat(parts);
}
const payloads = w => w.blocks.map(b => b.body[10]);

test('parseWebm lee tiempos y tolera archivos cortados', () => {
  const buf = fakeWebm(100, 20, 25), w = parseWebm(buf);
  assert.equal(w.blocks.length, 100);
  assert.deepEqual(w.blocks.slice(0, 3).map(b => b.time), [0, 20, 40]);
  assert.equal(w.blocks[99].time, 1980);
  assert.equal(w.tickSec, 0.001);
  assert.equal(parseWebm(buf.subarray(0, buf.length - 10)).blocks.length, 99);
  assert.throws(() => parseWebm(new Uint8Array(20)));
});

test('planPieces + buildPiece parten sin perder audio y empiezan en 0', () => {
  const w = parseWebm(fakeWebm(100, 20, 25));
  const pieces = planPieces(w, { maxBytes: w.header.length + 30 * 90 });
  assert.ok(pieces.length > 1);
  const all = [];
  for (const p of pieces) {
    const bytes = concat(buildPiece(w, p));
    assert.ok(bytes.length < w.header.length + 30 * 90);
    const sub = parseWebm(bytes);
    assert.equal(sub.blocks[0].time, 0);
    assert.equal(p.start, w.blocks[p.from].time / 1000);
    all.push(...payloads(sub));
  }
  assert.deepEqual(all, payloads(w));
  assert.equal(pieces.at(-1).end, 1.98 + 0.02);
});

test('planPieces corta por duración y buildPiece abre clusters antes de pasar int16', () => {
  const w = parseWebm(fakeWebm(100, 1000, 10)); // 100 s
  const pieces = planPieces(w, { maxSec: 30 });
  assert.deepEqual(pieces.map(p => p.start), [0, 30, 60, 90]);
  const one = parseWebm(concat(buildPiece(w, { from: 0, to: 100 })));
  assert.deepEqual(one.blocks.map(b => b.time), w.blocks.map(b => b.time));
});

test('tiempos y exportaciones', () => {
  assert.equal(T.fmtTime(65), '01:05');
  assert.equal(T.fmtTime(3725), '1:02:05');
  assert.equal(T.srtTime(3725.5), '01:02:05,500');
  const segs = T.shiftSegments([{ start: 0, end: 2, text: ' Hola ' }, { start: 2.5, end: 4, text: 'mundo' }, { start: 10, end: 11, text: 'otro' }, { start: 11, end: 12, text: ' ' }], 600);
  assert.equal(segs.length, 3);
  assert.equal(segs[0].start, 600);
  const paras = T.toParagraphs(segs);
  assert.deepEqual(paras.map(p => p.text), ['Hola mundo', 'otro']);
  assert.match(T.toSRT(segs), /^1\n00:10:00,000 --> 00:10:02,000\nHola/);
  assert.equal(T.toTXT(paras).split('\n\n')[1], '[10:10] otro');
  assert.match(T.toMD('Clase', 'BD', paras, '## Temas'), /\*\*Materia:\*\* BD[\s\S]*## Temas[\s\S]*\*\*\[10:00\]\*\* Hola mundo/);
});

test('splitForNotes no corta párrafos', () => {
  const paras = Array.from({ length: 10 }, (_, i) => ({ start: i * 60, text: 'x'.repeat(100) }));
  const parts = T.splitForNotes(paras, 250);
  assert.equal(parts.length, 5);
  assert.ok(parts.every(p => p.length <= 250));
  assert.match(parts[1], /^\[02:00\]/);
});

test('retryAfterMs solo reintenta si el servicio pide esperar', () => {
  assert.equal(T.retryAfterMs(429, '3', ''), 3000);
  assert.equal(T.retryAfterMs(429, null, 'Please try again in 1m2.5s.'), 62500);
  assert.equal(T.retryAfterMs(429, null, 'try again in 300ms'), 300);
  assert.equal(T.retryAfterMs(429, null, ''), 10000);
  assert.equal(T.retryAfterMs(400, null, 'bad request'), null);
  assert.equal(T.retryAfterMs(401, null, ''), null);
});

test('extractJSON y mdToHtml', () => {
  assert.deepEqual(T.extractJSON('Aquí va: {"a": 1} listo'), { a: 1 });
  assert.throws(() => T.extractJSON('nada'));
  assert.equal(T.mdToHtml('## Temas\n- **Uno** <b>\n- dos\ntexto'), '<h3>Temas</h3><ul><li><strong>Uno</strong> &#60;b&#62;</li><li>dos</li></ul><p>texto</p>');
});

test('findTime ubica el concepto en el audio', () => {
  const paras = [{ start: 0, text: 'Hoy veremos tablas' }, { start: 300, text: 'La Normalización evita redundancia' }, { start: 900, text: 'formas normales y dependencias funcionales' }];
  assert.equal(T.findTime(paras, 'normalización'), 300);
  assert.equal(T.findTime(paras, 'Dependencias entre funcionales'), 900);
  assert.equal(T.findTime(paras, 'zzz'), null);
});

test('mergeIntoGraph, enlaces entre materias y borrado', () => {
  const g = { concepts: {}, rels: [] };
  const paras = [{ start: 120, text: 'la normalizacion de tablas' }];
  T.mergeIntoGraph(g, {
    conceptos: [{ nombre: 'Normalización', definicion: 'Organizar tablas', tema: 'Diseño' }, { nombre: 'Tabla', tema: 'Modelo' }],
    relaciones: [{ de: 'Normalización', tipo: 'se usa para', a: 'tabla' }, { de: 'X', a: 'Tabla' }],
  }, { recId: 'r1', materia: 'Base de Datos', paras, vectors: [[1, 0], [0, 1]] });
  T.mergeIntoGraph(g, { conceptos: [{ nombre: 'Tablas', tema: 'Hojas' }] }, { recId: 'r2', materia: 'Excel', paras, vectors: [[0.1, 1]] });
  assert.equal(Object.keys(g.concepts).length, 3);
  assert.equal(g.rels.length, 1);
  assert.equal(g.concepts['base de datos|normalizacion'].occ[0].t, 120);
  const links = T.similarLinks(g, 0.9);
  assert.equal(links.length, 1);
  assert.ok(links[0].cross);

  T.mergeIntoGraph(g, { conceptos: [{ nombre: 'Tabla' }] }, { recId: 'r1', materia: 'Base de Datos', paras, vectors: [[0, 1]] });
  assert.equal(Object.keys(g.concepts).length, 2, 'reprocesar r1 reemplaza sus conceptos');
  T.removeRecording(g, 'r2');
  assert.deepEqual(Object.keys(g.concepts), ['base de datos|tabla']);
});

test('trigramVec da parecido alto a palabras similares', () => {
  const a = T.trigramVec('normalización de datos'), b = T.trigramVec('Normalizacion de los datos'), c = T.trigramVec('fotosíntesis');
  assert.ok(T.cosine(a, b) > 0.7);
  assert.ok(T.cosine(a, c) < 0.3);
  assert.equal(T.cosine([1, 0], [1, 0, 0]), 0);
});

test('buildModel arma el árbol y layout da posiciones finitas', () => {
  const g = {
    concepts: {
      'bd|a': { key: 'bd|a', name: 'A', materia: 'BD', tema: 'T1', subtema: 'S1', occ: [] },
      'bd|b': { key: 'bd|b', name: 'B', materia: 'BD', tema: 'T1', subtema: '', occ: [] },
    },
    rels: [{ a: 'bd|a', b: 'bd|b', type: 'es parte de' }],
  };
  const m = buildModel(g, [{ a: 'bd|a', b: 'bd|b', sim: 0.9, cross: false }]);
  assert.deepEqual(m.nodes.map(n => n.kind).sort(), ['c', 'c', 'm', 's', 't']);
  assert.deepEqual(m.edges.map(e => e.kind).sort(), ['rel', 'tree', 'tree', 'tree', 'tree'], 'una sola línea por par');
  layout(m.nodes, m.edges, 50);
  assert.ok(m.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y)));
});

test('rankParagraphs ordena por palabras compartidas e ignora palabras vacías', () => {
  const docs = [
    { recId: 'a', name: 'BD', paras: [{ start: 0, text: 'Hoy vemos la normalización.' }, { start: 60, text: 'La tercera forma normal elimina dependencias transitivas.' }] },
    { recId: 'b', name: 'Redes', paras: [{ start: 5, text: 'El modelo OSI tiene siete capas.' }] },
  ];
  const r = T.rankParagraphs('¿Para qué sirve la tercera forma normal?', docs);
  assert.deepEqual(r.map(h => [h.recId, h.start, h.score]), [['a', 60, 3], ['a', 0, 1]]);
  assert.equal(T.rankParagraphs('para como', docs).length, 0);
});

test('reviewCard sube de caja al acertar y vuelve a la 0 al fallar', () => {
  const day = 864e5, c = { id: 'x', box: 0, due: 0 };
  const a = T.reviewCard(c, true, 0);
  assert.deepEqual([a.box, a.due], [1, day]);
  const b = T.reviewCard({ ...a, box: 6 }, true, 0);
  assert.deepEqual([b.box, b.due], [6, 60 * day]);
  const f = T.reviewCard(b, false, 0);
  assert.deepEqual([f.box, f.due], [0, 600000]);
});

test('parseShared acepta solo campos válidos y rechaza archivos ajenos', () => {
  const x = T.parseShared({
    app: 'grabadora-ligera', meta: { id: 'abc-1', name: 'Clase', subject: 5, evil: '<script>' },
    segments: [{ start: 0, end: 2, text: 'hola', x: 1 }, { start: 'a', end: 1, text: 'mal' }], summary: '## Temas',
  });
  assert.deepEqual(x.segments, [{ start: 0, end: 2, text: 'hola' }]);
  assert.equal(x.meta.subject, '');
  assert.equal(x.meta.shared, true);
  assert.equal('evil' in x.meta, false);
  assert.throws(() => T.parseShared({ app: 'otra', meta: { id: 'a', name: 'b' } }));
  assert.throws(() => T.parseShared({ app: 'grabadora-ligera', meta: { id: '../x', name: 'b' } }));
});

import { shellFiles } from '../scripts/build-www.mjs';
test('shellFiles lee la lista de sw.js', () => {
  assert.deepEqual(shellFiles("const SHELL = ['./', 'index.html', 'lib/db.js'];"), ['index.html', 'lib/db.js']);
});
