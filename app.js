import * as db from './lib/db.js';
import { startRecorder, startNativeRecorder, nativeControls, planResume, readSegments } from './lib/recorder.js';
import { parseWebm, planPieces, buildPiece, mergeWebm } from './lib/webm.js';
import * as T from './lib/text.js';
import * as ai from './lib/ai.js';
import { buildModel, layout, drawGraph } from './lib/graph.js';
import { lang, setLang, tr, translatePage } from './lib/i18n.js';

const $ = s => document.querySelector(s);
const esc = T.escapeHtml;
const mb = n => `${(n / 1e6).toFixed(1)} MB`;
const fileName = s => s.replace(/[\\/:*?"<>|]+/g, '-');
const DEFAULTS = {
  kbps: 48, noise: true, agc: true, stereo: false, subject: '',
  provider: 'groq', groqKey: '', openaiKey: '', chatModel: 'llama-3.3-70b-versatile', mlEmbed: true, simThreshold: 0.75,
  lang: navigator.language.startsWith('es') ? 'es' : 'en',
};
const S = { ...DEFAULTS, ...(await db.get('kv', 'settings')) };
const save = () => db.put('kv', S, 'settings');
setLang(S.lang);
translatePage();
const PROMPTS = ai.PROMPTS[lang];

if ('serviceWorker' in navigator && !window.Capacitor?.isNativePlatform()) navigator.serviceWorker.register('sw.js');

// ---------- navegación y ajustes
function show(view) {
  document.querySelectorAll('main > section').forEach(s => { s.hidden = s.id !== view; });
  const tab = view === 'detalle' ? 'lista' : view;
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-current', b.dataset.view === tab ? 'page' : 'false'));
  scrollTo(0, 0);
  $('#viewError').hidden = true;
  ({ lista: renderList, mapa: renderMap, estudiar: nextCard })[view]?.().catch(e => {
    $('#viewError').textContent = tr('No se pudieron leer tus datos: {0}. Cierra la app y vuelve a abrirla.', e.message);
    $('#viewError').hidden = false;
  });
}
$('#goRec').onclick = () => show('grabar');
$('#goList').onclick = $('#dBack').onclick = () => show('lista');
document.querySelectorAll('nav button').forEach(b => { b.onclick = () => show(b.dataset.view); });

const estimate = () => { $('#estimate').textContent = tr('≈ {0} MB por hora · {1} MB por clase de 2 h', (S.kbps * 0.45).toFixed(1), Math.round(S.kbps * 0.9)); };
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
  b.disabled = true; b.textContent = tr('Cargando modelos…');
  try { $('#models').replaceChildren(...(await ai.listModels(S)).map(id => new Option(id, id))); alert(tr('Modelos cargados: toca el campo para elegir.')); }
  catch (e) { alert(e.message); }
  finally { b.disabled = false; b.textContent = tr('Cargar modelos de Groq'); }
};

// ---------- grabación
// En la app de Android graba un servicio nativo: sigue con la pantalla apagada y sin la app abierta.
const G = window.Capacitor?.isNativePlatform() ? window.Capacitor.Plugins.Grabadora : null;
const useNative = !!G && (await G.available().then(r => r.value, () => false));
document.documentElement.dataset.rec = useNative ? 'native' : 'web';
let cur = null;
const STATES = { idle: tr('Lista para grabar'), starting: tr('Abriendo el micrófono…'), recording: tr('Grabando'), paused: tr('En pausa'), saving: tr('Guardando la clase…'), saved: tr('Clase guardada') };
function setState(s) {
  if ($('#grabar').dataset.state === s) return;
  $('#grabar').dataset.state = s;
  $('#recState').textContent = STATES[s];
  document.body.classList.toggle('recording', s === 'recording' || s === 'paused');
}
// Cinta de nivel: la barra más vieja pasa al final con el valor nuevo.
$('#trace').append(...Array.from({ length: 48 }, () => document.createElement('i')));
function showLevel(v) {
  $('#level').value = v;
  const bar = $('#trace').firstElementChild;
  $('#trace').append(bar);
  bar.style.setProperty('--h', Math.max(0.04, Math.sqrt(v)));
}
const elapsed = () => (cur.native ? cur.sec : (Date.now() - cur.t0 - cur.paused - (cur.pauseAt ? Date.now() - cur.pauseAt : 0)) / 1000);
const lockScreen = async () => { try { cur.wake = await navigator.wakeLock?.request('screen'); } catch { /* sin wake lock */ } };
let starting = false; // un doble toque no debe arrancar dos grabaciones
// Recarga para repintar todo en el otro idioma; con una grabación en marcha la cortaría.
$('#lang').onchange = async e => {
  if (cur || starting) { e.target.value = S.lang; return alert(tr('Detén la grabación antes de cambiar el idioma.')); }
  S.lang = e.target.value;
  await save();
  location.reload();
};
let resumePart = 0; // parte que falta empezar cuando la app vuelva a verse
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (cur && !cur.native) lockScreen();
  else if (resumePart) startRec(resumePart);
});
addEventListener('beforeunload', e => { if (cur) e.preventDefault(); });

$('#rec').onclick = () => { $('#recNote').textContent = ''; startRec(1); };

async function startRec(part) {
  if (cur || starting) return;
  starting = true;
  setState('starting');
  try { await beginRec(part); } finally { starting = false; if (!cur) setState('idle'); }
}

async function beginRec(part) {
  resumePart = 0;
  navigator.storage?.persist?.();
  const meta = {
    id: crypto.randomUUID(), name: tr('Clase {0}', new Date().toLocaleString(lang)) + (part > 1 ? tr(' (parte {0})', part) : ''), created: Date.now(),
    duration: 0, size: 0, kbps: S.kbps, subject: S.subject, status: 'recording',
  };
  if (useNative) {
    try {
      const r = await startNativeRecorder(G, { id: meta.id, kbps: S.kbps, lang });
      Object.assign(meta, { native: true, dir: r.dir });
      cur = { r, meta, native: true, sec: 0 };
    } catch (e) { alert(tr('No se pudo usar el micrófono: {0}', tr(e.message))); return; }
    await db.put('recordings', meta);
    return showRecording();
  }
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
        }).catch(e => alert(tr('No se pudo guardar un trozo: {0}', e.message)));
      },
      onEnd: () => interrupted(part + 1),
    });
    cur = { r, meta, t0: Date.now(), paused: 0, pauseAt: 0, writes: () => writes };
  } catch (e) { alert(tr('No se pudo usar el micrófono: {0}', tr(e.message))); return; }
  await db.put('recordings', meta);
  showRecording();
}

function showRecording() {
  if (cur.native) { cur.tick = setInterval(nativeTick, 250); }
  else {
    lockScreen();
    cur.tick = setInterval(() => {
      $('#clock').textContent = T.fmtTime(elapsed());
      $('#size').textContent = mb(cur.meta.size);
      if (!cur.pauseAt) showLevel(cur.r.level());
    }, 250);
  }
  $('#rec').disabled = true; $('#pause').disabled = $('#stop').disabled = false;
  setState('recording');
  if (document.activeElement === document.body) $('#pause').focus(); // el botón Grabar se ocultó con el foco puesto
}

/** Reloj, nivel y pausa salen del servicio; si se detuvo desde la notificación, se termina aquí. */
async function nativeTick() {
  const c = cur;
  if (!c || c.busy || c.stopping) return;
  c.busy = true;
  try {
    const s = await c.r.status();
    if (cur !== c || c.stopping) return;
    if (s.state === 'idle') { finishRec(); return; }
    c.sec = s.elapsed;
    c.pauseAt = s.state === 'paused';
    $('#clock').textContent = T.fmtTime(s.elapsed);
    if (!c.pauseAt) showLevel(s.level);
    setState(s.state);
    $('#pause').textContent = c.pauseAt ? tr('Continuar') : tr('Pausar');
  } catch { /* el próximo tick vuelve a preguntar */ } finally { c.busy = false; }
}

$('#pause').onclick = () => {
  // Nativo: el tick actualiza el botón; si falla, el servicio ya guardó lo grabado y el tick lo termina.
  if (cur.native) (cur.pauseAt ? cur.r.resume() : cur.r.pause()).catch(e => alert(tr(e.message)));
  else if (cur.pauseAt) { cur.r.resume(); cur.paused += Date.now() - cur.pauseAt; cur.pauseAt = 0; $('#pause').textContent = tr('Pausar'); setState('recording'); }
  else { cur.r.pause(); cur.pauseAt = Date.now(); $('#pause').textContent = tr('Continuar'); setState('paused'); }
};

$('#stop').onclick = async () => openDetail((await finishRec()).id);

async function finishRec() {
  $('#stop').disabled = $('#pause').disabled = true;
  setState('saving');
  cur.stopping = true;
  const { meta } = cur, dur = elapsed();
  const paths = await cur.r.stop();
  await cur.writes?.(); // solo la grabación web escribe trozos
  clearInterval(cur.tick);
  cur.wake?.release();
  cur = null;
  meta.duration = dur;
  let end = 'saved';
  try { await finalize(meta, false, paths); }
  catch (e) { alert(tr('No se pudo guardar la clase: {0}. Lo grabado sigue en el teléfono y se recupera al volver a abrir la app.', e.message)); end = 'idle'; }
  $('#rec').disabled = false; $('#pause').textContent = tr('Pausar'); $('#clock').textContent = '00:00'; $('#level').value = 0;
  for (const bar of $('#trace').children) bar.style.removeProperty('--h');
  setState(end);
  return meta;
}

/** El sistema cortó el micrófono: guarda lo grabado y sigue en una parte nueva apenas se pueda. */
async function interrupted(part) {
  if (!cur) return;
  await finishRec();
  $('#recNote').textContent = tr('El teléfono cortó el micrófono. Lo grabado quedó guardado y la grabación sigue en la “parte {0}”.', part);
  navigator.vibrate?.(300);
  // Sin la app a la vista el navegador no deja abrir el micrófono: espera a que vuelva.
  if (document.visibilityState === 'visible') startRec(part); else resumePart = part;
}

const readFile = async p => {
  const r = await fetch(window.Capacitor.convertFileSrc(p));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(tr('error {0} al leer el audio', r.status));
  return new Uint8Array(await r.arrayBuffer());
};
/** Audio de una grabación nativa, o null si la app murió antes de cerrar el primer segmento. */
async function nativeBlob(meta, paths) {
  const parts = await readSegments(readFile, meta.dir, paths);
  try { return new Blob([mergeWebm(parts)], { type: 'audio/webm' }); } catch { return null; }
}

/** Une los trozos en un solo audio. Primero guarda el audio y después borra los trozos. */
async function finalize(meta, recovered, paths) {
  const chunks = meta.native ? [] : await db.all('chunks', db.chunkRange(meta.id));
  const blob = meta.native ? await nativeBlob(meta, paths)
    : new Blob(chunks.map(c => c.data), { type: chunks[0]?.data.type || 'audio/webm' });
  if (!blob) {
    Object.assign(meta, { status: 'done', size: 0, name: meta.name + tr(' (sin audio)') });
    return db.put('recordings', meta);
  }
  if (recovered) {
    meta.name += tr(' (recuperada)');
    try { const w = parseWebm(new Uint8Array(await blob.arrayBuffer())); meta.duration = (w.blocks.at(-1)?.time ?? 0) * w.tickSec; } catch { /* queda la duración guardada */ }
  }
  await db.put('blobs', blob, meta.id);
  Object.assign(meta, { status: 'done', size: blob.size, mime: blob.type });
  await db.put('recordings', meta);
  await db.del('chunks', db.chunkRange(meta.id));
  if (meta.native) await G.remove({ id: meta.id }).catch(() => {}); // ya está guardado en la app: libera el espacio
}

{
  const recs = await db.all('recordings'), st = useNative ? await G.status() : { state: 'idle' };
  const { resume, recover } = planResume(st, recs);
  for (const m of [...recs.filter(r => r.status === 'recording' && !r.native), ...recover]) {
    try { await finalize(m, true, st.id === m.id ? st.paths : null); }
    catch (e) { alert(tr('No se pudo recuperar "{0}": {1}. Se intentará de nuevo al volver a abrir la app.', m.name, e.message)); }
  }
  // La app se cerró pero el servicio sigue grabando: se retoma sin pedir permisos de nuevo.
  if (resume) { cur = { r: nativeControls(G), meta: resume, native: true, sec: st.elapsed }; showRecording(); }
}

// ---------- lista
async function renderList() {
  const recs = (await db.all('recordings')).filter(r => r.status === 'done').sort((a, b) => b.created - a.created);
  $('#recs').replaceChildren(...recs.map(r => {
    const li = document.createElement('li');
    const info = [new Date(r.created).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' }), r.shared ? tr('de un compañero') : mb(r.size), r.subject].filter(Boolean).join(' · ');
    li.innerHTML = `<button><b>${esc(r.name)}</b>${r.shared ? '' : `<time>${T.fmtTime(r.duration)}</time>`}<span class="muted">${esc(info)}</span></button>`;
    li.querySelector('button').onclick = () => openDetail(r.id);
    return li;
  }));
  $('#recsEmpty').hidden = recs.length > 0;
  const est = await navigator.storage?.estimate?.();
  if (est) $('#storage').textContent = tr('Usado: {0} de {1} GB disponibles.', mb(est.usage), (est.quota / 1e9).toFixed(1));
}

$('#importBtn').onclick = () => $('#import').click();
$('#import').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    if (f.size > 20e6) throw new Error(tr('el archivo es demasiado grande.'));
    const x = T.parseShared(JSON.parse(await f.text()));
    const old = await db.get('recordings', x.meta.id);
    if (old && !old.shared) return alert(tr('Esa clase ya es tuya: está en tu lista con su audio.'));
    await db.put('recordings', x.meta);
    if (x.segments) await db.put('kv', { segments: x.segments }, 't:' + x.meta.id);
    if (x.summary) await db.put('kv', { text: x.summary }, 's:' + x.meta.id);
    openDetail(x.meta.id);
  } catch (err) { alert(tr('No se pudo importar: {0}', err.message)); }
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
  const n = prompt(tr('Nuevo nombre'), meta.name)?.trim();
  if (n) { meta.name = n; await db.put('recordings', meta); $('#dName').textContent = n; }
};
const ext = () => (blob.type.includes('ogg') ? 'ogg' : 'webm');
const b64 = data => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => no(r.error);
  r.readAsDataURL(data);
});
/** El WebView de Android no descarga ni comparte archivos: el plugin los recibe por partes y los guarda o comparte. */
async function sendNative(data, name, save) {
  try {
    const step = 1.5e6;
    for (let at = 0; at < data.size; at += step) await G.writeFile({ name, data: await b64(data.slice(at, at + step)), first: at === 0 });
    const { saved } = await G.sendFile({ name, mime: data.type.split(';')[0], save });
    if (saved) alert(tr('Guardado en Descargas: {0}', name));
  } catch (e) { alert(tr('No se pudo preparar el archivo: {0}', tr(e.message))); }
}
function download(data, name) {
  if (G) return sendNative(data, fileName(name), true);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data); a.download = fileName(name); a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
$('#dDownload').onclick = () => download(blob, `${meta.name}.${ext()}`);
async function shareFile(file) {
  if (G) return sendNative(file, file.name, false);
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: meta.name }); } catch { /* el usuario canceló */ }
  } else download(file, file.name);
}
$('#dShare').onclick = () => shareFile(new File([blob], fileName(`${meta.name}.${ext()}`), { type: `audio/${ext()}` }));
// Sin audio: pesa poco y el compañero lo abre en su app con "Importar clase".
$('#dSend').onclick = async () => {
  const t = await kvGet('t:'), s = await kvGet('s:');
  if (!t?.segments) return alert(tr('Primero transcribe la clase.'));
  const { id, name, subject, created, duration } = meta;
  const data = JSON.stringify({ app: 'grabadora-ligera', v: 1, meta: { id, name, subject, created, duration }, segments: t.segments, summary: s?.text });
  shareFile(new File([data], fileName(`${meta.name}.clase.json`), { type: 'application/json' }));
};
$('#dDelete').onclick = async () => {
  if (!confirm(tr('¿Borrar "{0}" con su transcripción y resumen?', meta.name))) return;
  for (const [s, k] of [['recordings', meta.id], ['blobs', meta.id], ['kv', 't:' + meta.id], ['kv', 's:' + meta.id]]) await db.del(s, k);
  if (meta.native) await G?.remove({ id: meta.id }).catch(() => {});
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
  $('#dTranscribe').textContent = t?.segments ? tr('Transcribir de nuevo') : t ? tr('Continuar transcripción') : tr('Transcribir');
  const q = T.norm($('#tSearch').value);
  const shown = q ? paras.filter(p => T.norm(p.text).includes(q)) : paras;
  const re = q && new RegExp(`(${esc($('#tSearch').value.trim()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  $('#transcript').innerHTML = shown.map(p =>
    `<p><button class="ts" data-t="${p.start}">${T.fmtTime(p.start)}</button>${re ? esc(p.text).replace(re, '<mark>$1</mark>') : esc(p.text)}</p>`).join('')
    || (q ? `<p class="muted">${tr('Sin resultados.')}</p>` : '');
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
    if (blob.size > 18e6) throw new Error(tr('No se pudo dividir este audio (formato no WebM).'));
    pieces = [{ start: 0 }];
  }
  let t = await db.get('kv', key);
  if (!t || t.segments || t.provider !== S.provider || t.n !== pieces.length) t = { provider: S.provider, n: pieces.length, parts: [] };
  for (let i = 0; i < pieces.length; i++) {
    if (t.parts[i]) continue;
    status(tr('Transcribiendo parte {0} de {1}…', i + 1, pieces.length));
    const file = w ? new Blob(buildPiece(w, pieces[i]), { type: 'audio/webm' }) : blob;
    const prev = (t.parts[i - 1] || []).map(s => s.text).join(' ').slice(-200);
    const prompt = `${meta.subject ? tr('Clase de {0}. ', meta.subject.slice(0, 200)) : ''}${prev}`;
    t.parts[i] = T.shiftSegments(await ai.transcribe(S, file, prompt, status), pieces[i].start);
    await db.put('kv', t, key);
  }
  t.segments = t.parts.flat();
  await db.put('kv', t, key);
  status(tr('Listo.'));
}
async function runTranscribe() {
  if (busy) return;
  busy = true;
  $('#dTranscribe').disabled = true;
  const id = meta.id;
  try { await transcribe(); if (meta.id === id) await renderTranscript(); }
  catch (e) {
    const offline = !navigator.onLine || e instanceof TypeError;
    $('#tStatus').textContent = offline ? tr('Sin conexión: seguirá sola cuando vuelva internet.') : e.message;
    if (offline) addEventListener('online', () => meta.id === id && runTranscribe(), { once: true });
  } finally { busy = false; $('#dTranscribe').disabled = false; }
}
$('#dTranscribe').onclick = runTranscribe;

document.querySelectorAll('[data-export]').forEach(b => {
  b.onclick = async () => {
    const t = await kvGet('t:'), s = await kvGet('s:');
    if (!t?.segments) return alert(tr('Primero transcribe la clase.'));
    const kind = b.dataset.export;
    const text = kind === 'srt' ? T.toSRT(t.segments) : kind === 'txt' ? T.toTXT(paras) : T.toMD(meta.name, meta.subject, paras, s?.text);
    download(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${meta.name}.${kind}`);
  };
});

// ---------- resumen y mapa
async function renderSummary() {
  const s = await kvGet('s:');
  $('#summary').innerHTML = T.mdToHtml(s?.text);
  $('#dSummary').textContent = s?.text ? tr('Resumir de nuevo') : s ? tr('Continuar resumen') : tr('Resumir');
}

async function summarize() {
  const status = m => { $('#sStatus').textContent = m; };
  const t = await kvGet('t:');
  if (!t?.segments) throw new Error(tr('Primero transcribe la clase.'));
  const key = 's:' + meta.id, parts = T.splitForNotes(paras, 12000);
  let s = await db.get('kv', key);
  if (!s || s.text || s.n !== parts.length) s = { n: parts.length, notes: [] };
  const ctx = tr('Materia: {0}. Clase: {1}.', meta.subject || tr('no indicada'), meta.name);
  let source = parts[0];
  if (parts.length > 1) {
    for (let i = 0; i < parts.length; i++) {
      if (s.notes[i]) continue;
      status(tr('Notas de la parte {0} de {1}…', i + 1, parts.length));
      s.notes[i] = await ai.chat(S, [{ role: 'system', content: PROMPTS.notes }, { role: 'user', content: `${ctx}\n${tr('Parte {0} de {1}:', i + 1, parts.length)}\n${parts[i]}` }], { onWait: status });
      await db.put('kv', s, key);
    }
    source = s.notes.join('\n\n');
  }
  status(tr('Escribiendo el resumen…'));
  s.text = await ai.chat(S, [{ role: 'system', content: PROMPTS.summary }, { role: 'user', content: `${ctx}\n\n${source}` }], { onWait: status });
  await db.put('kv', s, key);
  await renderSummary();
  await addToMap(status);
}

async function addToMap(status) {
  const s = await kvGet('s:');
  if (!s?.text) throw new Error(tr('Primero resume la clase.'));
  status(tr('Extrayendo conceptos…'));
  const ex = T.extractJSON(await ai.chat(S, [{ role: 'system', content: PROMPTS.concepts }, { role: 'user', content: `${tr('Materia: {0}', meta.subject || '?')}\n\n${s.text}` }], { json: true, onWait: status }));
  const conceptos = (ex.conceptos || []).filter(c => c?.nombre).slice(0, 40);
  status(tr('Calculando embeddings…'));
  const vectors = await ai.embed(conceptos.map(c => `${c.nombre}: ${c.definicion || ''}`), S.mlEmbed, status);
  const g = (await db.get('kv', 'graph')) || { concepts: {}, rels: [] };
  T.mergeIntoGraph(g, { ...ex, conceptos }, { recId: meta.id, materia: meta.subject || ex.materia || tr('Sin materia'), paras, vectors });
  await db.put('kv', g, 'graph');
  status(tr('Listo: {0} conceptos en el mapa.', conceptos.length));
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
  if (!s?.text) throw new Error(tr('Primero resume la clase.'));
  status(tr('Creando tarjetas…'));
  const ex = T.extractJSON(await ai.chat(S, [{ role: 'system', content: PROMPTS.cards }, { role: 'user', content: s.text }], { json: true, onWait: status }));
  const now = Date.now();
  const fresh = (ex.tarjetas || []).filter(c => c?.pregunta && c?.respuesta).slice(0, 20)
    .map(c => ({ id: crypto.randomUUID(), recId: meta.id, from: meta.name, q: String(c.pregunta), a: String(c.respuesta), box: 0, due: now }));
  const cards = ((await db.get('kv', 'cards')) || []).filter(c => c.recId !== meta.id);
  await db.put('kv', [...cards, ...fresh], 'cards');
  status(tr('Listo: {0} tarjetas en Estudiar.', fresh.length));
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
    if (!hits.length) return status(docs.length ? tr('No encontré eso en tus clases transcritas.') : tr('Primero transcribe alguna clase.'));
    status(tr('Buscando la respuesta…'));
    const ctx = hits.map((h, i) => `[${i + 1}] (${h.name}, ${T.fmtTime(h.start)}) ${h.text}`).join('\n\n');
    const a = await ai.chat(S, [{ role: 'system', content: PROMPTS.ask }, { role: 'user', content: `${tr('Fragmentos:')}\n${ctx}\n\n${tr('Pregunta: {0}', q)}` }], { onWait: status });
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
  $('#cardStatus').textContent = cards.length ? tr('{0} para repasar ahora · {1} en total', due.length, cards.length) : tr('Aún no hay tarjetas. En una clase resumida, toca "Crear tarjetas".');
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
  const empty = !model.nodes.length;
  $('#mapLoading').hidden = true; $('#mapEmpty').hidden = !empty; $('#mapBody').hidden = empty;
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
      }).join(''))).join(''))).join('') || (q ? `<p class="muted">${tr('Sin resultados.')}</p>` : '');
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
    `<li><button class="link" data-rec="${o.recId}" data-t="${o.t ?? 0}">${esc(names[o.recId])}${o.t != null ? ` · ${tr('minuto {0}', T.fmtTime(o.t))}` : ''}</button></li>`);
  const p = $('#concept');
  p.hidden = false;
  p.innerHTML = `<h3>${esc(c.name)}</h3><p class="muted">${esc([c.materia, c.tema, c.subtema].filter(Boolean).join(' › '))}</p>
    <p>${esc(c.def || tr('Sin definición.'))}</p>
    ${rels.length ? `<h4>${tr('Relaciones')}</h4><ul>${rels.join('')}</ul>` : ''}
    ${sims.length ? `<h4>${tr('Conceptos parecidos')}</h4><ul>${sims.join('')}</ul>` : ''}
    <h4>${tr('Aparece en')}</h4><ul>${occ.join('') || `<li class="muted">${tr('Sin apariciones.')}</li>`}</ul>`;
  p.onclick = e => {
    const b = e.target.closest('button');
    if (b?.dataset.rec) openDetail(b.dataset.rec, +b.dataset.t);
    else if (b?.dataset.key) showConcept(g, links, g.concepts[b.dataset.key]);
  };
  p.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
