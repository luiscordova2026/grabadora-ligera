import { tr } from './i18n.js';

// Micrófono → MediaRecorder Opus, entregando un trozo cada 3 s, más un medidor de nivel.
// onEnd avisa si la grabación se corta sola (Android quitó el micrófono, llamada, cambio de app).
export async function startRecorder({ kbps, noise, agc, stereo, onData, onEnd }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { noiseSuppression: noise, autoGainControl: agc, echoCancellation: false, channelCount: { ideal: stereo ? 2 : 1 } },
  });
  const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
  if (!mimeType) { stream.getTracks().forEach(t => t.stop()); throw new Error(tr('Este navegador no graba en Opus')); }

  const rec = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: kbps * 1000 });
  rec.ondataavailable = e => e.data.size && onData(e.data);

  const ctx = new AudioContext(), an = ctx.createAnalyser();
  an.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  const level = () => {
    an.getFloatTimeDomainData(buf);
    let s = 0;
    for (const v of buf) s += v * v;
    return Math.min(1, Math.sqrt(s / buf.length) * 4);
  };

  let stopping = false;
  rec.onstop = () => { stream.getTracks().forEach(t => t.stop()); ctx.close(); if (!stopping) onEnd?.(); };
  // Algunos navegadores no detienen el MediaRecorder cuando el micrófono termina.
  for (const t of stream.getTracks()) t.onended = () => { if (rec.state !== 'inactive') rec.stop(); };

  rec.start(3000);
  return {
    level,
    pause: () => rec.pause(),
    resume: () => rec.resume(),
    stop: () => new Promise(res => {
      stopping = true;
      if (rec.state === 'inactive') return res();
      rec.addEventListener('stop', () => res(), { once: true });
      rec.stop();
    }),
  };
}

/** Controles de una grabación que ya hace el servicio nativo de Android (plugin Grabadora). */
export function nativeControls(plugin) {
  let last = { level: 0 };
  return {
    level: () => last.level,
    pause: () => plugin.pause(),
    resume: () => plugin.resume(),
    stop: async () => (await plugin.stop()).paths,
    status: async () => (last = await plugin.status()),
  };
}

export async function startNativeRecorder(plugin, opts) {
  const { dir } = await plugin.start(opts);
  return { dir, ...nativeControls(plugin) };
}

/** Al abrir la app: la grabación nativa que sigue viva se retoma; las demás nativas a medias se recuperan. */
export function planResume(status, recordings) {
  const stuck = recordings.filter(m => m.status === 'recording' && m.native);
  const resume = (status.state !== 'idle' && stuck.find(m => m.id === status.id)) || null;
  return { resume, recover: stuck.filter(m => m !== resume) };
}

/** Segmentos de una grabación nativa. Sin paths (la app murió) recorre la carpeta: 000.webm, 001.webm…
 *  read devuelve null si el archivo no existe; cualquier otro fallo se propaga para no perder audio en silencio. */
export async function readSegments(read, dir, paths) {
  const parts = [];
  if (paths?.length) {
    for (const p of paths) { const b = await read(p); if (b) parts.push(b); }
    return parts;
  }
  for (let i = 0; ; i++) {
    const b = await read(`${dir}/${String(i).padStart(3, '0')}.webm`);
    if (!b) return parts;
    parts.push(b);
  }
}
