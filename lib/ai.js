// Llamadas a Groq, OpenAI, Gemini y Claude, y modelos locales (transformers.js).
import { parseTranscript, retryAfterMs, trigramVec } from './text.js';
import { lang, tr } from './i18n.js';

const BASE = { groq: 'https://api.groq.com/openai/v1', openai: 'https://api.openai.com/v1' };
const STT_MODEL = { groq: 'whisper-large-v3', openai: 'whisper-1' };
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models', CLAUDE = 'https://api.anthropic.com/v1';
const TF = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
const LOCAL_WHISPER = 'Xenova/whisper-base';
const EMB_MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Reglas de mapa conceptual (Novak): cada relación es una frase verdadera, con su verbo, y las ideas forman una sola red.
const MAP_RULES = {
  es: 'Reglas del mapa: cada relación se lee como una frase verdadera, por ejemplo "Clave primaria" "identifica a" "Fila". ' +
    'El tipo es un verbo o frase de 1 a 4 palabras y dice cómo se conectan: "es parte de", "es un tipo de", "depende de" (lo que hay que saber antes), "causa", "se usa para", "produce", "se opone a" u otro más preciso. No uses "se relaciona con". ' +
    'Cada concepto tiene al menos una relación y juntos forman una sola red. Pon solo relaciones que la clase explique. ' +
    'Los nombres son sustantivos de 1 a 4 palabras, y en las relaciones se escriben igual que en la lista. Usa entre 2 y 5 temas en total, de 1 a 4 palabras. Todo en español.',
  en: 'Map rules: each relation reads as a true sentence, for example "Primary key" "identifies" "Row". ' +
    'The type is a verb or phrase of 1 to 4 words that says how they connect: "is part of", "is a type of", "depends on" (what must be learned first), "causes", "is used for", "produces", "is the opposite of" or a more precise one. Do not use "is related to". ' +
    'Every concept has at least one relation and together they form a single network. Include only relations the class explains. ' +
    'Names are nouns of 1 to 4 words, written in the relations exactly as in the list. Use between 2 and 5 topics in total, 1 to 4 words each. Write all values in English.',
};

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
      '"relaciones":[{"de":"nombre","tipo":"verbo o frase corta","a":"nombre"}]}. ' +
      MAP_RULES.es,
    ask: 'Eres un asistente de estudio. Responde en español usando solo los fragmentos numerados de las clases del estudiante. ' +
      'Cita cada dato con su número así: [1] [3]. Si los fragmentos no alcanzan para responder, dilo claramente. Sé breve.',
    cards: 'Del resumen de una clase, crea entre 8 y 15 tarjetas de repaso en español. Cada pregunta es concreta y la respuesta es corta. ' +
      'Responde solo JSON con esta forma: {"tarjetas":[{"pregunta":"","respuesta":""}]}. No inventes nada que no esté en el resumen.',
    pack: 'Eres un asistente de estudio. Con la transcripción de una clase haz dos cosas, sin inventar nada que no esté en el texto.\n\n' +
      '1) Un resumen en español, en Markdown, con exactamente estas secciones: ## Temas, ## Puntos clave, ## Definiciones, ## Fórmulas, ## Tareas y fechas, ## Preguntas de repaso. ' +
      'Usa listas con "-", fórmulas en texto plano y el minuto [mm:ss] cuando ayude. Si una sección no aplica, escribe "- (no se mencionó)".\n\n' +
      '2) Al final, un solo bloque de código JSON con esta forma: ' +
      '{"materia":"","conceptos":[{"nombre":"","definicion":"una oración","tema":"","subtema":""}],' +
      '"relaciones":[{"de":"nombre","tipo":"verbo o frase corta","a":"nombre"}],' +
      '"tarjetas":[{"pregunta":"","respuesta":""}]}. ' +
      `Entre 8 y 25 conceptos y entre 8 y 15 tarjetas de respuesta corta. ${MAP_RULES.es}\n\n` +
      'Escribe todo en el chat, sin crear archivos ni documentos aparte, y sin texto antes ni después.',
    listen: 'Transcribe este audio de una clase palabra por palabra, completo y en su idioma original. No resumas ni inventes nada. ' +
      'Empieza cada párrafo con su minuto así: [mm:ss]. Haz párrafos de menos de un minuto. Escribe solo la transcripción, en el chat.',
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
      '"relaciones":[{"de":"name","tipo":"verb or short phrase","a":"name"}]}. ' +
      MAP_RULES.en,
    ask: 'You are a study assistant. Answer in English using only the numbered excerpts from the student\'s classes. ' +
      'Cite each fact with its number like this: [1] [3]. If the excerpts are not enough to answer, say so clearly. Be brief.',
    cards: 'From the summary of a class, create between 8 and 15 review flashcards in English. Each question is specific and the answer is short. ' +
      'Answer only with JSON in this shape, keeping these Spanish keys: {"tarjetas":[{"pregunta":"","respuesta":""}]}. Do not make up anything that is not in the summary.',
    pack: 'You are a study assistant. From the transcript of a class do two things, without making up anything that is not in the text.\n\n' +
      '1) A summary in English, in Markdown, with exactly these sections: ## Topics, ## Key points, ## Definitions, ## Formulas, ## Homework and dates, ## Review questions. ' +
      'Use lists with "-", plain-text formulas and the minute [mm:ss] when it helps. If a section does not apply, write "- (not mentioned)".\n\n' +
      '2) At the end, a single JSON code block in this shape, keeping these Spanish keys: ' +
      '{"materia":"","conceptos":[{"nombre":"","definicion":"one sentence","tema":"","subtema":""}],' +
      '"relaciones":[{"de":"name","tipo":"verb or short phrase","a":"name"}],' +
      '"tarjetas":[{"pregunta":"","respuesta":""}]}. ' +
      `Between 8 and 25 concepts and between 8 and 15 flashcards with short answers. ${MAP_RULES.en}\n\n` +
      'Write everything in the chat, without creating separate files or documents, and with no text before or after.',
    listen: 'Transcribe this class audio word for word, in full and in its original language. Do not summarize or make anything up. ' +
      'Start each paragraph with its minute like this: [mm:ss]. Keep paragraphs under one minute. Write only the transcript, in the chat.',
  },
};

const KEYS = { groq: ['groqKey', 'Groq'], openai: ['openaiKey', 'OpenAI'], gemini: ['geminiKey', 'Gemini'], claude: ['claudeKey', 'Claude'] };
/** Sin clave, o si la persona lo elige, los textos se copian y pegan en su propia IA. */
export const isManual = S => S.chatProvider === 'manual' || !S[KEYS[S.chatProvider]?.[0]];
/** Groq gratis acepta pocos tokens por minuto; Gemini y Claude leen la clase entera de una vez. */
export const notesSize = S => (S.chatProvider === 'groq' ? 12000 : 200000);
/** Gemini recibe el audio en base64 (un tercio más grande) y admite 20 MB por pedido. */
export const audioLimit = S => (S.provider === 'gemini' ? 13e6 : 18e6);
const keyOf = (S, p) => need(S[KEYS[p][0]], KEYS[p][1]);
const auth = (S, p) => {
  const key = keyOf(S, p);
  if (p === 'gemini') return { 'x-goog-api-key': key };
  if (p === 'claude') return { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
  return { Authorization: `Bearer ${key}` };
};
const post = (headers, body) => ({ method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const toBase64 = async blob => {
  const u = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

function need(key, who) { if (!key) throw new Error(tr('Falta la clave de {0} en Ajustes', who)); return key; }

/** fetch que reintenta solo cuando el servicio pide esperar (429 o Retry-After). */
async function call(url, init, onWait) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, init);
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
  if (S.provider === 'gemini') return geminiTranscribe(S, blob, prompt, onStatus);
  const headers = auth(S, S.provider);
  const fd = new FormData();
  fd.append('file', blob, 'clase.webm');
  fd.append('model', STT_MODEL[S.provider]);
  // En inglés Whisper detecta el idioma: así una clase en español también se transcribe bien.
  if (lang === 'es') fd.append('language', 'es');
  fd.append('response_format', 'verbose_json');
  fd.append('temperature', '0');
  if (prompt) fd.append('prompt', prompt);
  const d = await call(`${BASE[S.provider]}/audio/transcriptions`, { method: 'POST', headers, body: fd }, onStatus);
  // Whisper inventa frases en silencios largos; esos segmentos traen no_speech_prob alto.
  return (d.segments || [{ start: 0, end: 0, text: d.text }]).filter(s => !(s.no_speech_prob > 0.9));
}

async function gemini(S, body, onWait) {
  const d = await call(`${GEMINI}/${encodeURIComponent(S.geminiModel)}:generateContent`, post(auth(S, 'gemini'), body), onWait);
  const c = d.candidates?.[0], text = (c?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('');
  if (!text || c.finishReason === 'MAX_TOKENS') throw new Error(tr('La IA no terminó la respuesta ({0}). Vuelve a intentar.', c?.finishReason || d.promptFeedback?.blockReason || '?'));
  return text;
}

async function geminiTranscribe(S, blob, prompt, onStatus) {
  const text = await gemini(S, {
    contents: [{ role: 'user', parts: [
      { text: `${PROMPTS[lang].listen}${prompt ? `\n${tr('Contexto, no lo transcribas: {0}', prompt)}` : ''}` },
      { inlineData: { mimeType: blob.type.split(';')[0] || 'audio/webm', data: await toBase64(blob) } },
    ] }],
  }, onStatus);
  return parseTranscript(text).segments;
}

export async function chat(S, messages, { json, onWait } = {}) {
  const system = messages[0].content, user = messages[1].content;
  if (S.chatProvider === 'gemini') {
    return gemini(S, { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], ...(json && { generationConfig: { responseMimeType: 'application/json' } }) }, onWait);
  }
  if (S.chatProvider === 'claude') {
    const d = await call(`${CLAUDE}/messages`, post(auth(S, 'claude'), { model: S.claudeModel, max_tokens: 16000, system, messages: [{ role: 'user', content: user }] }), onWait);
    const text = d.content.filter(b => b.type === 'text').map(b => b.text).join('');
    if (!text || d.stop_reason === 'max_tokens') throw new Error(tr('La IA no terminó la respuesta ({0}). Vuelve a intentar.', d.stop_reason));
    return text;
  }
  const d = await call(`${BASE.groq}/chat/completions`, post(auth(S, 'groq'), {
    model: S.chatModel, messages, temperature: 0.2,
    ...(S.chatModel.startsWith('openai/gpt-oss') && { reasoning_effort: 'low' }),
    ...(json && { response_format: { type: 'json_object' } }),
  }), onWait);
  return d.choices[0].message.content;
}

export async function listModels(S) {
  const p = S.chatProvider, headers = auth(S, p);
  if (p === 'gemini') {
    const d = await call(`${GEMINI}?pageSize=200`, { headers });
    return d.models.filter(m => m.supportedGenerationMethods?.includes('generateContent')).map(m => m.name.replace('models/', '')).sort();
  }
  const d = await call(`${p === 'claude' ? CLAUDE : BASE.groq}/models`, { headers });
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
