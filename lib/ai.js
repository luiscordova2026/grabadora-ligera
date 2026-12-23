// Llamadas a Groq / OpenAI y modelos locales (transformers.js).
import { retryAfterMs, trigramVec } from './text.js';
import { lang, tr } from './i18n.js';

const BASE = { groq: 'https://api.groq.com/openai/v1', openai: 'https://api.openai.com/v1' };
const STT_MODEL = { groq: 'whisper-large-v3', openai: 'whisper-1' };
const TF = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
const LOCAL_WHISPER = 'Xenova/whisper-base';
const EMB_MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Las claves del JSON van en español en los dos idiomas: así las lee app.js.
export const PROMPTS = {
  es: {
    notes: 'Eres un asistente de estudio. Toma notas detalladas en español de esta parte de una clase. ' +
      'Conserva definiciones, fórmulas, ejemplos, tareas y fechas, y el minuto [mm:ss] de cada idea. No inventes nada.',
    summary: 'Eres un asistente de estudio. Con la transcripción o las notas de una clase en español, escribe un resumen en Markdown ' +
      'con exactamente estas secciones: ## Temas, ## Puntos clave, ## Definiciones, ## Fórmulas, ## Tareas y fechas, ## Preguntas de repaso. ' +
      'Usa listas con "-". Escribe las fórmulas en texto plano. Si una sección no aplica, escribe "- (no se mencionó)". ' +
      'Agrega el minuto [mm:ss] cuando ayude. No inventes nada que no esté en el texto.',
    concepts: 'Del resumen de una clase, extrae entre 8 y 25 conceptos clave y sus relaciones. Responde solo JSON con esta forma: ' +
      '{"materia":"","conceptos":[{"nombre":"","definicion":"una oración","tema":"","subtema":""}],' +
      '"relaciones":[{"de":"nombre","tipo":"es parte de | se usa para | es un tipo de | causa | depende de | se relaciona con","a":"nombre"}]}. ' +
      'Los nombres de las relaciones deben ser exactamente nombres de la lista de conceptos. Todo en español.',
    ask: 'Eres un asistente de estudio. Responde en español usando solo los fragmentos numerados de las clases del estudiante. ' +
      'Cita cada dato con su número así: [1] [3]. Si los fragmentos no alcanzan para responder, dilo claramente. Sé breve.',
    cards: 'Del resumen de una clase, crea entre 8 y 15 tarjetas de repaso en español. Cada pregunta es concreta y la respuesta es corta. ' +
      'Responde solo JSON con esta forma: {"tarjetas":[{"pregunta":"","respuesta":""}]}. No inventes nada que no esté en el resumen.',
  },
  en: {
    notes: 'You are a study assistant. Take detailed notes in English on this part of a class. ' +
      'Keep definitions, formulas, examples, homework and dates, and the minute [mm:ss] of each idea. Do not make anything up.',
    summary: 'You are a study assistant. From the transcript or notes of a class, write a summary in English, in Markdown, ' +
      'with exactly these sections: ## Topics, ## Key points, ## Definitions, ## Formulas, ## Homework and dates, ## Review questions. ' +
      'Use lists with "-". Write formulas in plain text. If a section does not apply, write "- (not mentioned)". ' +
      'Add the minute [mm:ss] when it helps. Do not make up anything that is not in the text.',
    concepts: 'From the summary of a class, extract between 8 and 25 key concepts and their relations. Answer only with JSON in this shape, keeping these Spanish keys: ' +
      '{"materia":"","conceptos":[{"nombre":"","definicion":"one sentence","tema":"","subtema":""}],' +
      '"relaciones":[{"de":"name","tipo":"is part of | is used for | is a type of | causes | depends on | is related to","a":"name"}]}. ' +
      'The names in the relations must be exactly names from the concept list. Write all values in English.',
    ask: 'You are a study assistant. Answer in English using only the numbered excerpts from the student\'s classes. ' +
      'Cite each fact with its number like this: [1] [3]. If the excerpts are not enough to answer, say so clearly. Be brief.',
    cards: 'From the summary of a class, create between 8 and 15 review flashcards in English. Each question is specific and the answer is short. ' +
      'Answer only with JSON in this shape, keeping these Spanish keys: {"tarjetas":[{"pregunta":"","respuesta":""}]}. Do not make up anything that is not in the summary.',
  },
};

function need(key, who) { if (!key) throw new Error(tr('Falta la clave de {0} en Ajustes', who)); return key; }

/** fetch que reintenta solo cuando el servicio pide esperar (429 o Retry-After). */
async function call(url, key, init, onWait) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${key}` } });
    if (res.ok) return res.json();
    const body = await res.text();
    const wait = retryAfterMs(res.status, res.headers.get('retry-after'), body);
    if (wait == null || i >= 6) throw new Error(`Error ${res.status}: ${body.slice(0, 300)}`);
    onWait?.(tr('El servicio pide esperar {0} s…', Math.ceil(wait / 1000)));
    await sleep(wait);
  }
}

async function tf() { return import(/* @vite-ignore */ TF); }
const progress = onStatus => p => p.status === 'progress' && onStatus?.(tr('Descargando modelo {0}… {1}%', p.file ?? '', Math.round(p.progress)));

let asr;
// shortcut: Whisper local corre en el hilo principal y la pantalla se traba mientras tanto; pasarlo a un Worker si se usa seguido.
async function localWhisper(blob, onStatus) {
  asr ??= await (await tf()).pipeline('automatic-speech-recognition', LOCAL_WHISPER, { progress_callback: progress(onStatus) });
  const ctx = new AudioContext({ sampleRate: 16000 });
  const audio = (await ctx.decodeAudioData(await blob.arrayBuffer())).getChannelData(0);
  ctx.close();
  const out = await asr(audio, { language: lang === 'en' ? 'english' : 'spanish', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5, return_timestamps: true });
  return out.chunks.map(c => ({ start: c.timestamp[0], end: c.timestamp[1] ?? c.timestamp[0], text: c.text }));
}

/** Devuelve [{start, end, text}] en segundos relativos al archivo enviado. */
export async function transcribe(S, blob, prompt, onStatus) {
  if (S.provider === 'local') return localWhisper(blob, onStatus);
  const key = need(S.provider === 'openai' ? S.openaiKey : S.groqKey, S.provider === 'openai' ? 'OpenAI' : 'Groq');
  const fd = new FormData();
  fd.append('file', blob, 'clase.webm');
  fd.append('model', STT_MODEL[S.provider]);
  // En inglés Whisper detecta el idioma: así una clase en español también se transcribe bien.
  if (lang === 'es') fd.append('language', 'es');
  fd.append('response_format', 'verbose_json');
  fd.append('temperature', '0');
  if (prompt) fd.append('prompt', prompt);
  const d = await call(`${BASE[S.provider]}/audio/transcriptions`, key, { method: 'POST', body: fd }, onStatus);
  // Whisper inventa frases en silencios largos; esos segmentos traen no_speech_prob alto.
  return (d.segments || [{ start: 0, end: 0, text: d.text }]).filter(s => !(s.no_speech_prob > 0.9));
}

export async function chat(S, messages, { json, onWait } = {}) {
  const d = await call(`${BASE.groq}/chat/completions`, need(S.groqKey, 'Groq'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: S.chatModel, messages, temperature: 0.2, ...(json && { response_format: { type: 'json_object' } }) }),
  }, onWait);
  return d.choices[0].message.content;
}

export async function listModels(S) {
  const d = await call(`${BASE.groq}/models`, need(S.groqKey, 'Groq'), {});
  return d.data.map(m => m.id).sort();
}

let extractor;
/** Embeddings multilingües en el teléfono; si el modelo no carga, usa trigramas. */
export async function embed(texts, useML, onStatus) {
  if (useML) {
    try {
      extractor ??= await (await tf()).pipeline('feature-extraction', EMB_MODEL, { progress_callback: progress(onStatus) });
      return (await extractor(texts, { pooling: 'mean', normalize: true })).tolist();
    } catch (e) { console.warn('Embeddings locales no disponibles, uso trigramas', e); }
  }
  return texts.map(t => trigramVec(t));
}
