import * as db from './lib/db.js';
import { startRecorder } from './lib/recorder.js';
import { parseWebm, planPieces, buildPiece } from './lib/webm.js';
import * as T from './lib/text.js';
import * as ai from './lib/ai.js';
import { buildModel, layout, drawGraph } from './lib/graph.js';

const $ = s => document.querySelector(s);
const esc = T.escapeHtml;
const mb = n => `${(n / 1e6).toFixed(1)} MB`;
const fileName = s => s.replace(/[\\/:*?"<>|]+/g, '-');
const DEFAULTS = {
  kbps: 48, noise: true, agc: true, stereo: false, subject: '',
  provider: 'groq', groqKey: '', openaiKey: '', chatModel: 'llama-3.3-70b-versatile', mlEmbed: true, simThreshold: 0.75,
};
const S = { ...DEFAULTS, ...(await db.get('kv', 'settings')) };
const save = () => db.put('kv', S, 'settings');

if ('serviceWorker' in navigator && !window.Capacitor?.isNativePlatform()) navigator.serviceWorker.register('sw.js');

// ---------- navegación y ajustes
function show(view) {
  document.querySelectorAll('main > section').forEach(s => { s.hidden = s.id !== view; });
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
  if (view === 'lista') renderList();
  if (view === 'mapa') renderMap();
  if (view === 'estudiar') nextCard();
}
document.querySelectorAll('nav button').forEach(b => { b.onclick = () => show(b.dataset.view); });

const estimate = () => { $('#estimate').textContent = `≈ ${(S.kbps * 0.45).toFixed(1)} MB por hora · ${Math.round(S.kbps * 0.9)} MB por clase de 2 h`; };
for (const el of document.querySelectorAll('[data-s]')) {
  const k = el.dataset.s, box = el.type === 'checkbox';
  if (box) el.checked = S[k]; else el.value = S[k];
  el.onchange = () => { S[k] = box ? el.checked : typeof DEFAULTS[k] === 'number' ? +el.value : el.value.trim(); save(); estimate(); };
}
estimate();
$('#subject').value = S.subject;
$('#subject').onchange = () => { S.subject = $('#subject').value.trim(); save(); };
$('#loadModels').onclick = async () => {
  const b = $('#loadModels');
  b.disabled = true; b.textContent = 'Cargando modelos…';
  try { $('#models').replaceChildren(...(await ai.listModels(S)).map(id => new Option(id, id))); alert('Modelos cargados: toca el campo para elegir.'); }
  catch (e) { alert(e.message); }
  finally { b.disabled = false; b.textContent = 'Cargar modelos de Groq'; }
};

// ---------- grabación
let cur = null;
const elapsed = () => (Date.now() - cur.t0 - cur.paused - (cur.pauseAt ? Date.now() - cur.pauseAt : 0)) / 1000;
const lockScreen = async () => { try { cur.wake = await navigator.wakeLock?.request('screen'); } catch { /* sin wake lock */ } };
let resumePart = 0; // parte que falta empezar cuando la app vuelva a verse
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (cur) lockScreen();
  else if (resumePart) startRec(resumePart);
});
addEventListener('beforeunload', e => { if (cur) e.preventDefault(); });

$('#rec').onclick = () => { $('#recNote').textContent = ''; startRec(1); };

async function startRec(part) {
  if (cur) return;
  resumePart = 0;
  navigator.storage?.persist?.();
  const meta = {
    id: crypto.randomUUID(), name: `Clase ${new Date().toLocaleString('es')}${part > 1 ? ` (parte ${part})` : ''}`, created: Date.now(),
    duration: 0, size: 0, kbps: S.kbps, subject: S.subject, status: 'recording',
  };
  let seq = 0, writes = Promise.resolve();
  try {
    const r = await startRecorder({
      ...S,
      onData: blob => {
        writes = writes.then(async () => {
          await db.put('chunks', { recId: meta.id, seq: seq++, data: blob });
          meta.size += blob.size;
          if (cur) meta.duration = elapsed();
          await db.put('recordings', meta);
        }).catch(e => alert('No se pudo guardar un trozo: ' + e.message));
      },
      onEnd: () => interrupted(part + 1),
    });
    cur = { r, meta, t0: Date.now(), paused: 0, pauseAt: 0, writes: () => writes };
  } catch (e) { alert('No se pudo usar el micrófono: ' + e.message); return; }
  await db.put('recordings', meta);
  lockScreen();
  cur.tick = setInterval(() => {
    $('#clock').textContent = T.fmtTime(elapsed());
    $('#size').textContent = mb(meta.size);
    $('#level').value = cur.pauseAt ? 0 : cur.r.level();
  }, 250);
  $('#rec').disabled = true; $('#pause').disabled = $('#stop').disabled = false;
}

$('#pause').onclick = () => {
  if (cur.pauseAt) { cur.r.resume(); cur.paused += Date.now() - cur.pauseAt; cur.pauseAt = 0; $('#pause').textContent = 'Pausar'; }
  else { cur.r.pause(); cur.pauseAt = Date.now(); $('#pause').textContent = 'Continuar'; }
};

$('#stop').onclick = async () => openDetail((await finishRec()).id);

async function finishRec() {
  $('#stop').disabled = $('#pause').disabled = true;
  const { meta } = cur, dur = elapsed();
  await cur.r.stop();
  await cur.writes();
  clearInterval(cur.tick);
  cur.wake?.release();
  cur = null;
  meta.duration = dur;
  await finalize(meta);
  $('#rec').disabled = false; $('#pause').textContent = 'Pausar'; $('#clock').textContent = '00:00'; $('#level').value = 0;
  return meta;
}

/** El sistema cortó el micrófono: guarda lo grabado y sigue en una parte nueva apenas se pueda. */
async function interrupted(part) {
  if (!cur) return;
  await finishRec();
  $('#recNote').textContent = `El teléfono cortó el micrófono. Lo grabado quedó guardado y la grabación sigue en la “parte ${part}”.`;
  navigator.vibrate?.(300);
  // Sin la app a la vista el navegador no deja abrir el micrófono: espera a que vuelva.
  if (document.visibilityState === 'visible') startRec(part); else resumePart = part;
}

/** Une los trozos en un solo audio. Primero guarda el audio y después borra los trozos. */
async function finalize(meta, recovered) {
  const chunks = await db.all('chunks', db.chunkRange(meta.id));
  const blob = new Blob(chunks.map(c => c.data), { type: chunks[0]?.data.type || 'audio/webm' });
  if (recovered) {
    meta.name += ' (recuperada)';
    try { const w = parseWebm(new Uint8Array(await blob.arrayBuffer())); meta.duration = (w.blocks.at(-1)?.time ?? 0) * w.tickSec; } catch { /* queda la duración guardada */ }
  }
  await db.put('blobs', blob, meta.id);
  Object.assign(meta, { status: 'done', size: blob.size, mime: blob.type });
  await db.put('recordings', meta);
  await db.del('chunks', db.chunkRange(meta.id));
}

for (const m of await db.all('recordings')) if (m.status === 'recording') await finalize(m, true);

// ---------- lista
async function renderList() {
  const recs = (await db.all('recordings')).filter(r => r.status === 'done').sort((a, b) => b.created - a.created);
  $('#recs').replaceChildren(...recs.map(r => {
    const li = document.createElement('li');
    const info = r.shared ? 'de un compañero' : `${T.fmtTime(r.duration)} · ${mb(r.size)}`;
    li.innerHTML = `<button class="link">${esc(r.name)}</button><small class="muted">${new Date(r.created).toLocaleString('es')} · ${info}${r.subject ? ' · ' + esc(r.subject) : ''}</small>`;
    li.querySelector('button').onclick = () => openDetail(r.id);
    return li;
  }));
  if (!recs.length) $('#recs').innerHTML = '<li class="muted">Aún no hay grabaciones.</li>';
  const est = await navigator.storage?.estimate?.();
  if (est) $('#storage').textContent = `Usado: ${mb(est.usage)} de ${mb(est.quota)} disponibles.`;
}

$('#importBtn').onclick = () => $('#import').click();
$('#import').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    if (f.size > 20e6) throw new Error('el archivo es demasiado grande.');
    const x = T.parseShared(JSON.parse(await f.text()));
    const old = await db.get('recordings', x.meta.id);
    if (old && !old.shared) return alert('Esa clase ya es tuya: está en tu lista con su audio.');
    await db.put('recordings', x.meta);
    if (x.segments) await db.put('kv', { segments: x.segments }, 't:' + x.meta.id);
    if (x.summary) await db.put('kv', { text: x.summary }, 's:' + x.meta.id);
    openDetail(x.meta.id);
  } catch (err) { alert('No se pudo importar: ' + err.message); }
};

// ---------- detalle
let meta = null, blob = null, paras = [], pendingT = null;
const player = $('#player');
const kvGet = p => db.get('kv', p + meta.id);

function seek(t) {
  if (player.readyState >= 1 && player.duration !== Infinity) { player.currentTime = t; player.play(); }
  else pendingT = t;
}
// Los WebM de MediaRecorder no traen duración; este truco hace que Chrome la calcule y deje adelantar.
player.onloadedmetadata = () => {
  if (player.duration === Infinity) {
    player.currentTime = 1e9;
    player.addEventListener('durationchange', () => { player.currentTime = 0; if (pendingT != null) seek(pendingT); pendingT = null; }, { once: true });
  } else if (pendingT != null) { seek(pendingT); pendingT = null; }
};

async function openDetail(id, t) {
  meta = await db.get('recordings', id);
  blob = await db.get('blobs', id);
  if (player.src) URL.revokeObjectURL(player.src);
  pendingT = t ?? null;
  // Las clases que manda un compañero llegan sin audio.
  for (const el of [player, $('#dDownload'), $('#dShare'), $('#dTranscribe')]) el.hidden = !blob;
  if (blob) player.src = URL.createObjectURL(blob); else player.removeAttribute('src');
  $('#dName').textContent = meta.name;
  $('#dSubject').value = meta.subject || '';
  $('#tStatus').textContent = $('#sStatus').textContent = $('#tSearch').value = '';
  show('detalle');
  await renderTranscript();
  await renderSummary();
}

$('#dSubject').onchange = () => { meta.subject = $('#dSubject').value.trim(); db.put('recordings', meta); };
$('#dRename').onclick = async () => {
  const n = prompt('Nuevo nombre', meta.name)?.trim();
  if (n) { meta.name = n; await db.put('recordings', meta); $('#dName').textContent = n; }
};
const ext = () => (blob.type.includes('ogg') ? 'ogg' : 'webm');
function download(data, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data); a.download = fileName(name); a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
$('#dDownload').onclick = () => download(blob, `${meta.name}.${ext()}`);
async function shareFile(file) {
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: meta.name }); } catch { /* el usuario canceló */ }
  } else download(file, file.name);
}
$('#dShare').onclick = () => shareFile(new File([blob], fileName(`${meta.name}.${ext()}`), { type: `audio/${ext()}` }));
// Sin audio: pesa poco y el compañero lo abre en su app con "Importar clase".
$('#dSend').onclick = async () => {
  const t = await kvGet('t:'), s = await kvGet('s:');
  if (!t?.segments) return alert('Primero transcribe la clase.');
  const { id, name, subject, created, duration } = meta;
  const data = JSON.stringify({ app: 'grabadora-ligera', v: 1, meta: { id, name, subject, created, duration }, segments: t.segments, summary: s?.text });
  shareFile(new File([data], fileName(`${meta.name}.clase.json`), { type: 'application/json' }));
};
$('#dDelete').onclick = async () => {
  if (!confirm(`¿Borrar "${meta.name}" con su transcripción y resumen?`)) return;
  for (const [s, k] of [['recordings', meta.id], ['blobs', meta.id], ['kv', 't:' + meta.id], ['kv', 's:' + meta.id]]) await db.del(s, k);
  const g = await db.get('kv', 'graph');
  if (g) await db.put('kv', T.removeRecording(g, meta.id), 'graph');
  const cards = await db.get('kv', 'cards');
  if (cards) await db.put('kv', cards.filter(c => c.recId !== meta.id), 'cards');
  show('lista');
};

// ---------- transcripción
async function renderTranscript() {
  const t = await kvGet('t:');
  paras = t?.segments ? T.toParagraphs(t.segments) : [];
  $('#dTranscribe').textContent = t?.segments ? 'Transcribir de nuevo' : t ? 'Continuar transcripción' : 'Transcribir';
  const q = T.norm($('#tSearch').value);
  const shown = q ? paras.filter(p => T.norm(p.text).includes(q)) : paras;
  const re = q && new RegExp(`(${esc($('#tSearch').value.trim()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  $('#transcript').innerHTML = shown.map(p =>
    `<p><button class="ts" data-t="${p.start}">${T.fmtTime(p.start)}</button>${re ? esc(p.text).replace(re, '<mark>$1</mark>') : esc(p.text)}</p>`).join('')
    || (q ? '<p class="muted">Sin resultados.</p>' : '');
}
$('#transcript').onclick = e => { const b = e.target.closest('.ts'); if (b) seek(+b.dataset.t); };
$('#tSearch').oninput = renderTranscript;

let busy = false;
async function transcribe() {
  const status = m => { $('#tStatus').textContent = m; };
  const key = 't:' + meta.id;
  let w = null, pieces;
  try { w = parseWebm(new Uint8Array(await blob.arrayBuffer())); pieces = planPieces(w, { maxBytes: 18e6, maxSec: 600 }); }
  catch {
    if (blob.size > 18e6) throw new Error('No se pudo dividir este audio (formato no WebM).');
    pieces = [{ start: 0 }];
  }
  let t = await db.get('kv', key);
  if (!t || t.segments || t.provider !== S.provider || t.n !== pieces.length) t = { provider: S.provider, n: pieces.length, parts: [] };
  for (let i = 0; i < pieces.length; i++) {
    if (t.parts[i]) continue;
    status(`Transcribiendo parte ${i + 1} de ${pieces.length}…`);
    const file = w ? new Blob(buildPiece(w, pieces[i]), { type: 'audio/webm' }) : blob;
    const prev = (t.parts[i - 1] || []).map(s => s.text).join(' ').slice(-200);
    const prompt = `${meta.subject ? `Clase de ${meta.subject.slice(0, 200)}. ` : ''}${prev}`;
    t.parts[i] = T.shiftSegments(await ai.transcribe(S, file, prompt, status), pieces[i].start);
    await db.put('kv', t, key);
  }
  t.segments = t.parts.flat();
  await db.put('kv', t, key);
  status('Listo.');
}
async function runTranscribe() {
  if (busy) return;
  busy = true;
  $('#dTranscribe').disabled = true;
  const id = meta.id;
  try { await transcribe(); if (meta.id === id) await renderTranscript(); }
  catch (e) {
    const offline = !navigator.onLine || e instanceof TypeError;
    $('#tStatus').textContent = offline ? 'Sin conexión: seguirá sola cuando vuelva internet.' : e.message;
    if (offline) addEventListener('online', () => meta.id === id && runTranscribe(), { once: true });
  } finally { busy = false; $('#dTranscribe').disabled = false; }
}
$('#dTranscribe').onclick = runTranscribe;

document.querySelectorAll('[data-export]').forEach(b => {
  b.onclick = async () => {
    const t = await kvGet('t:'), s = await kvGet('s:');
    if (!t?.segments) return alert('Primero transcribe la clase.');
    const kind = b.dataset.export;
    const text = kind === 'srt' ? T.toSRT(t.segments) : kind === 'txt' ? T.toTXT(paras) : T.toMD(meta.name, meta.subject, paras, s?.text);
    download(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${meta.name}.${kind}`);
  };
});

// ---------- resumen y mapa
async function renderSummary() {
  const s = await kvGet('s:');
  $('#summary').innerHTML = T.mdToHtml(s?.text);
  $('#dSummary').textContent = s?.text ? 'Resumir de nuevo' : s ? 'Continuar resumen' : 'Resumir';
}

async function summarize() {
  const status = m => { $('#sStatus').textContent = m; };
  const t = await kvGet('t:');
  if (!t?.segments) throw new Error('Primero transcribe la clase.');
  const key = 's:' + meta.id, parts = T.splitForNotes(paras, 12000);
  let s = await db.get('kv', key);
  if (!s || s.text || s.n !== parts.length) s = { n: parts.length, notes: [] };
  const ctx = `Materia: ${meta.subject || 'no indicada'}. Clase: ${meta.name}.`;
  let source = parts[0];
  if (parts.length > 1) {
    for (let i = 0; i < parts.length; i++) {
      if (s.notes[i]) continue;
      status(`Notas de la parte ${i + 1} de ${parts.length}…`);
      s.notes[i] = await ai.chat(S, [{ role: 'system', content: ai.NOTES_PROMPT }, { role: 'user', content: `${ctx}\nParte ${i + 1} de ${parts.length}:\n${parts[i]}` }], { onWait: status });
      await db.put('kv', s, key);
    }
    source = s.notes.join('\n\n');
  }
  status('Escribiendo el resumen…');
  s.text = await ai.chat(S, [{ role: 'system', content: ai.SUMMARY_PROMPT }, { role: 'user', content: `${ctx}\n\n${source}` }], { onWait: status });
  await db.put('kv', s, key);
  await renderSummary();
  await addToMap(status);
}

async function addToMap(status) {
  const s = await kvGet('s:');
  if (!s?.text) throw new Error('Primero resume la clase.');
  status('Extrayendo conceptos…');
  const ex = T.extractJSON(await ai.chat(S, [{ role: 'system', content: ai.CONCEPTS_PROMPT }, { role: 'user', content: `Materia: ${meta.subject || '?'}\n\n${s.text}` }], { json: true, onWait: status }));
  const conceptos = (ex.conceptos || []).filter(c => c?.nombre).slice(0, 40);
  status('Calculando embeddings…');
  const vectors = await ai.embed(conceptos.map(c => `${c.nombre}: ${c.definicion || ''}`), S.mlEmbed, status);
  const g = (await db.get('kv', 'graph')) || { concepts: {}, rels: [] };
  T.mergeIntoGraph(g, { ...ex, conceptos }, { recId: meta.id, materia: meta.subject || ex.materia || 'Sin materia', paras, vectors });
  await db.put('kv', g, 'graph');
  status(`Listo: ${conceptos.length} conceptos en el mapa.`);
}

// Mientras una llamada a la IA trabaja, los tres botones quedan bloqueados: un doble toque lanzaba dos resúmenes.
const aiBtns = ['#dSummary', '#dMap', '#dCards'];
const guard = fn => async () => {
  aiBtns.forEach(s => { $(s).disabled = true; });
  try { await fn(m => { $('#sStatus').textContent = m; }); } catch (e) { $('#sStatus').textContent = e.message; }
  finally { aiBtns.forEach(s => { $(s).disabled = false; }); }
};
$('#dSummary').onclick = guard(summarize);
$('#dMap').onclick = guard(addToMap);
$('#dCards').onclick = guard(makeCards);

async function makeCards(status) {
  const s = await kvGet('s:');
  if (!s?.text) throw new Error('Primero resume la clase.');
  status('Creando tarjetas…');
  const ex = T.extractJSON(await ai.chat(S, [{ role: 'system', content: ai.CARDS_PROMPT }, { role: 'user', content: s.text }], { json: true, onWait: status }));
  const now = Date.now();
  const fresh = (ex.tarjetas || []).filter(c => c?.pregunta && c?.respuesta).slice(0, 20)
    .map(c => ({ id: crypto.randomUUID(), recId: meta.id, from: meta.name, q: String(c.pregunta), a: String(c.respuesta), box: 0, due: now }));
  const cards = ((await db.get('kv', 'cards')) || []).filter(c => c.recId !== meta.id);
  await db.put('kv', [...cards, ...fresh], 'cards');
  status(`Listo: ${fresh.length} tarjetas en Estudiar.`);
}

// ---------- estudiar: preguntar a las clases y repaso
let hits = [];
$('#askForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('#askQ').value.trim(), status = m => { $('#askStatus').textContent = m; };
  if (!q) return;
  $('#answer').innerHTML = '';
  try {
    const docs = [];
    for (const r of await db.all('recordings')) {
      const t = await db.get('kv', 't:' + r.id);
      if (t?.segments) docs.push({ recId: r.id, name: r.name, paras: T.toParagraphs(t.segments) });
    }
    hits = T.rankParagraphs(q, docs);
    if (!hits.length) return status(docs.length ? 'No encontré eso en tus clases transcritas.' : 'Primero transcribe alguna clase.');
    status('Buscando la respuesta…');
    const ctx = hits.map((h, i) => `[${i + 1}] (${h.name}, ${T.fmtTime(h.start)}) ${h.text}`).join('\n\n');
    const a = await ai.chat(S, [{ role: 'system', content: ai.ASK_PROMPT }, { role: 'user', content: `Fragmentos:\n${ctx}\n\nPregunta: ${q}` }], { onWait: status });
    $('#answer').innerHTML = T.mdToHtml(a).replace(/\[(\d+)\]/g, (m, n) =>
      hits[n - 1] ? `<button class="ts" data-i="${n - 1}">${esc(hits[n - 1].name)} · ${T.fmtTime(hits[n - 1].start)}</button>` : m);
    status('');
  } catch (err) { status(err.message); }
};
$('#answer').onclick = e => { const h = hits[e.target.closest('[data-i]')?.dataset.i]; if (h) openDetail(h.recId, h.start); };

let card = null;
const reveal = on => { $('#cardA').hidden = !on; $('#cardShow').hidden = on; $('#cardNo').hidden = $('#cardYes').hidden = !on; };
async function nextCard() {
  const cards = (await db.get('kv', 'cards')) || [], now = Date.now();
  const due = cards.filter(c => c.due <= now).sort((a, b) => a.due - b.due);
  $('#cardStatus').textContent = cards.length ? `${due.length} para repasar ahora · ${cards.length} en total` : 'Aún no hay tarjetas. En una clase resumida, toca "Crear tarjetas".';
  card = due[0];
  $('#card').hidden = !card;
  if (!card) return;
  $('#cardFrom').textContent = card.from;
  $('#cardQ').textContent = card.q;
  $('#cardA').textContent = card.a;
  reveal(false);
}
async function grade(ok) {
  const cards = (await db.get('kv', 'cards')) || [];
  await db.put('kv', cards.map(c => (c.id === card.id ? T.reviewCard(c, ok) : c)), 'cards');
  nextCard();
}
$('#cardShow').onclick = () => reveal(true);
$('#cardYes').onclick = () => grade(true);
$('#cardNo').onclick = () => grade(false);

let zoom = () => {};
$('#zIn').onclick = () => zoom(1 / 1.3);
$('#zOut').onclick = () => zoom(1.3);

async function renderMap() {
  const g = (await db.get('kv', 'graph')) || { concepts: {}, rels: [] };
  const links = T.similarLinks(g, S.simThreshold);
  const model = buildModel(g, links);
  $('#mapEmpty').hidden = model.nodes.length > 0;
  layout(model.nodes, model.edges);
  const pick = c => showConcept(g, links, c);
  zoom = drawGraph($('#graph'), model, n => pick(n.concept));

  const draw = () => {
    const q = T.norm($('#mSearch').value), tree = {};
    for (const c of Object.values(g.concepts)) {
      if (q && !T.norm(`${c.name} ${c.def}`).includes(q)) continue;
      (((tree[c.materia] ??= {})[c.tema] ??= {})[c.subtema || '—'] ??= []).push(c);
    }
    const open = q ? ' open' : '';
    const det = (label, inner) => `<details${open}><summary>${esc(label)}</summary>${inner}</details>`;
    $('#tree').innerHTML = Object.entries(tree).map(([m, temas]) => det(m, Object.entries(temas).map(([t, subs]) =>
      det(t, Object.entries(subs).map(([s, cs]) => {
        const items = cs.map(c => `<button class="link" data-key="${esc(c.key)}">${esc(c.name)}</button>`).join('<br>');
        return s === '—' ? `<div style="margin-left:.8rem">${items}</div>` : det(s, `<div style="margin-left:.8rem">${items}</div>`);
      }).join(''))).join(''))).join('') || (q ? '<p class="muted">Sin resultados.</p>' : '');
  };
  $('#tree').onclick = e => { const b = e.target.closest('[data-key]'); if (b) pick(g.concepts[b.dataset.key]); };
  $('#mSearch').oninput = draw;
  draw();
}

async function showConcept(g, links, c) {
  const names = Object.fromEntries((await db.all('recordings')).map(r => [r.id, r.name]));
  const name = k => esc(g.concepts[k]?.name ?? k);
  const rels = g.rels.filter(r => r.a === c.key || r.b === c.key).map(r => `<li>${name(r.a)} <em>${esc(r.type)}</em> ${name(r.b)}</li>`);
  const sims = links.filter(l => l.a === c.key || l.b === c.key).sort((a, b) => b.sim - a.sim).map(l => {
    const o = g.concepts[l.a === c.key ? l.b : l.a];
    return `<li><button class="link" data-key="${esc(o.key)}">${esc(o.name)}</button> <span class="muted">(${esc(o.materia)} · ${Math.round(l.sim * 100)}%)</span></li>`;
  });
  const occ = c.occ.filter(o => names[o.recId]).map(o =>
    `<li><button class="link" data-rec="${o.recId}" data-t="${o.t ?? 0}">${esc(names[o.recId])}${o.t != null ? ` · minuto ${T.fmtTime(o.t)}` : ''}</button></li>`);
  const p = $('#concept');
  p.hidden = false;
  p.innerHTML = `<h3>${esc(c.name)}</h3><p class="muted">${esc([c.materia, c.tema, c.subtema].filter(Boolean).join(' › '))}</p>
    <p>${esc(c.def || 'Sin definición.')}</p>
    ${rels.length ? `<h4>Relaciones</h4><ul>${rels.join('')}</ul>` : ''}
    ${sims.length ? `<h4>Conceptos parecidos</h4><ul>${sims.join('')}</ul>` : ''}
    <h4>Aparece en</h4><ul>${occ.join('') || '<li class="muted">Sin apariciones.</li>'}</ul>`;
  p.onclick = e => {
    const b = e.target.closest('button');
    if (b?.dataset.rec) openDetail(b.dataset.rec, +b.dataset.t);
    else if (b?.dataset.key) showConcept(g, links, g.concepts[b.dataset.key]);
  };
  p.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
