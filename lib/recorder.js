// Micrófono → MediaRecorder Opus, entregando un trozo cada 3 s, más un medidor de nivel.
export async function startRecorder({ kbps, noise, agc, stereo, onData }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { noiseSuppression: noise, autoGainControl: agc, echoCancellation: false, channelCount: { ideal: stereo ? 2 : 1 } },
  });
  const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
  if (!mimeType) { stream.getTracks().forEach(t => t.stop()); throw new Error('Este navegador no graba en Opus'); }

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

  rec.start(3000);
  return {
    level,
    pause: () => rec.pause(),
    resume: () => rec.resume(),
    stop: () => new Promise(res => {
      rec.onstop = () => { stream.getTracks().forEach(t => t.stop()); ctx.close(); res(); };
      rec.stop();
    }),
  };
}
