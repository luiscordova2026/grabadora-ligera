# Grabadora ligera

**[Descargar la app para Android](https://github.com/luiscordova2026/grabadora-ligera/releases/download/android-v1.2.0/grabadora-ligera.apk)** (`grabadora-ligera.apk`). Es la que sigue grabando con la pantalla apagada.

App de Android y app web instalable (PWA) para grabar clases largas gastando poco espacio, y después transcribirlas, resumirlas y sumarlas a un mapa de conceptos. Es HTML/CSS/JS sin build.

La grabadora nativa de Android pesa ~100 MB por hora. Esta graba en **Opus** (WebM): a 48 kbps mono son **~22 MB por hora**, unos **43 MB por clase de 2 horas**.

## Calidades y pesos

| Calidad | Uso | MB por hora | Clase de 2 h |
|---|---|---|---|
| 16 kbps | solo voz, mínimo | ~7 MB | ~14 MB |
| 24 kbps | voz | ~11 MB | ~22 MB |
| 32 kbps | voz clara | ~14 MB | ~29 MB |
| **48 kbps** | **recomendada para clases** | **~22 MB** | **~43 MB** |
| 64 kbps | voz + algo de música | ~29 MB | ~58 MB |
| 96 kbps | música | ~43 MB | ~86 MB |
| Grabadora nativa | (referencia) | ~100 MB | ~200 MB |

Cuenta: kbps × 0,45 = MB por hora. Estéreo usa los mismos kbps repartidos en 2 canales.

## Qué hace

1. **Grabación**: Opus con calidad de 16 a 96 kbps, reducción de ruido, volumen automático y estéreo opcional. Cronómetro, medidor de nivel, tamaño en vivo, pausar y continuar, y pantalla siempre encendida. Cada 3 s guarda un trozo en el teléfono (IndexedDB): si Chrome se cierra, al abrir otra vez la grabación aparece como "(recuperada)". Se puede escuchar, renombrar, descargar, compartir y borrar. Funciona sin internet.
2. **Voz a texto**: Groq Whisper large v3 en español con tu clave gratis (también OpenAI `whisper-1` o Whisper en el propio teléfono con transformers.js). El audio se parte en trozos válidos de menos de 18 MB y 10 minutos, cortando entre paquetes Opus sin recodificar. Las marcas de tiempo se ajustan al audio completo. Cada trozo se guarda al terminar: si se corta internet, sigue sola cuando vuelve. El campo "materia o tema" se manda como pista para los términos técnicos. Tocas la hora de un párrafo y el audio salta ahí. Tiene buscador y exporta a TXT, SRT y MD.
3. **Resumen**: con un modelo de Groq (por defecto `openai/gpt-oss-120b`; en Ajustes puedes cargar la lista y elegir otro). Saca temas, puntos clave, definiciones, fórmulas, tareas y fechas, y preguntas de repaso. En clases largas primero toma notas por partes y luego hace el resumen final. Solo reintenta cuando el servicio pide esperar (error 429 o `Retry-After`).
4. **Mapa de conceptos**: de cada resumen saca conceptos y cómo se conectan, con su verbo ("Clave primaria *identifica a* Fila"), como en un mapa conceptual de Novak. Los conceptos son palabras resaltadas, no círculos: pesa más el que más enlaces importantes recibe (PageRank) y los temas salen de los propios enlaces (Louvain). Al alejarte quedan las palabras que más pesan; al acercarte aparecen las demás y los verbos. Al tocar una ves su definición, qué repasar antes, sus conexiones y el minuto exacto del audio. Si un concepto vuelve a salir en otra clase, la IA reutiliza el nombre y no queda repetido, y cada uno conserva su sitio en el mapa. Además calcula un embedding para cada concepto en el teléfono (modelo multilingüe `paraphrase-multilingual-MiniLM-L12-v2`, ~120 MB que se descargan una vez) y une los parecidos aunque sean de materias distintas. Sin ese modelo usa trigramas de letras, que solo detectan nombres parecidos.

5. **Preguntar a mis clases** (pestaña Estudiar): escribes una pregunta y responde usando solo lo que se dijo en tus clases transcritas, con botones que te llevan a la clase y al minuto exacto. Busca por palabras, así que conviene usar los términos del profesor.
6. **Repaso con tarjetas**: en una clase resumida, "Crear tarjetas" saca de 8 a 15 preguntas. En Estudiar las repasas con repetición espaciada: si la sabías vuelve en 1, 3, 7, 14, 30 y 60 días; si no, en 10 minutos.
7. **Enviar a un compañero**: manda la transcripción y el resumen (sin audio, pesa poco) como archivo `.clase.json`. Tu compañero lo abre en su app con "Importar clase de un compañero" en Clases, y después puede preguntarle, crear tarjetas y sumarla a su mapa.

**Con qué IA**: se elige en Ajustes. Ninguna obliga a pagar.

| Opción | Transcribe | Resumen, mapa y tarjetas | Costo |
|---|---|---|---|
| Groq | sí | sí | clave gratis, con límites |
| Gemini | sí | sí | clave gratis; Google puede usar los datos para mejorar sus productos |
| Mi propia IA (copiar y pegar) | pegando la transcripción | sí, en una sola respuesta | sin clave: sirve cualquier cuenta de Claude, Gemini o ChatGPT |
| Claude | no | sí | clave de pago por uso |
| OpenAI | sí | no | clave de pago por uso |
| En el teléfono | sí, lento | no | gratis y sin internet después de la primera descarga |

Las suscripciones Claude Pro y Gemini Pro no incluyen clave de API: con esas cuentas se usa "Mi propia IA". Los pasos están en [`clave.html`](https://luiscordova2026.github.io/grabadora-ligera/clave.html).

**Idioma**: español o inglés, con el selector de arriba a la derecha. En inglés, los resúmenes, tarjetas y respuestas también salen en inglés, y Groq u OpenAI detectan solos el idioma de la clase.

Todo se guarda en el teléfono. Las claves también, y cada una se envía solo a su propio servicio.

## App Android

1. Descarga `grabadora-ligera.apk` con el enlace de arriba y ábrelo. Si Android lo pide, permite "Instalar apps desconocidas" para tu navegador.
2. Al grabar por primera vez, acepta el micrófono y las notificaciones.
3. Para que el teléfono no la cierre: Ajustes → Apps → Grabadora ligera → Ahorro de batería → **Sin restricciones**. En Xiaomi, activa también **Inicio automático**.

La grabación sigue con la pantalla apagada, en otra app o con la app cerrada, y se controla desde la notificación. El audio se guarda en segmentos de 2 minutos: si Android mata la app, se pierde como mucho el último. Entre segmentos queda un hueco de menos de 1 segundo. Necesita Android 10 para grabar así; en Android 8 y 9 usa la grabación web.

Las clases grabadas en el navegador no pasan a la app.

Para compilarla: JDK 21 y el SDK de Android, `npm run build:app` y, dentro de `android/`, `./gradlew assembleDebug`. La APK va firmada con la clave de depuración de la PC donde se compila: una hecha en otra máquina no se instala encima sin desinstalar antes, y desinstalar borra las clases.

## Usar la versión web

El micrófono solo funciona con HTTPS, así que hay que publicarla en algún hosting:

- **GitHub Pages**: en un repositorio privado necesita GitHub Pro. Si el repositorio es público: Settings → Pages → rama `main`, carpeta `/`.
- **Netlify o Cloudflare Pages**: arrastrar la carpeta sirve, también desde un repositorio privado.

En Chrome para Android: abre la página → menú ⋮ → **Instalar app**. Luego, en Ajustes, pega la clave de Groq (gratis en console.groq.com → API Keys).

Consejos para clases de 2 horas:
- Deja la app abierta y en primer plano. Chrome puede pausar el micrófono si cambias de app mucho rato.
- La primera vez, Chrome pide guardar los datos de forma persistente: acepta, para que Android no los borre si falta espacio.

## Desarrollo

```bash
npm install      # eslint
npm test         # pruebas con node:test
npm run lint     # eslint
npm start        # servidor local en http://localhost:3000
```

| Archivo | Qué hace |
|---|---|
| `app.js` | Interfaz y flujo de grabar, transcribir, resumir y mapa |
| `lib/recorder.js` | Micrófono, MediaRecorder Opus y medidor |
| `lib/webm.js` | Lee el WebM y lo parte en trozos válidos sin recodificar |
| `lib/ai.js` | Groq, OpenAI y modelos locales (transformers.js) |
| `lib/text.js` | Tiempos, párrafos, exportación, reintentos y el grafo (lógica pura, con pruebas) |
| `lib/graph.js` | Mapa: pesos, temas y lugar de cada concepto (lógica pura, con pruebas) |
| `lib/mapview.js` | Mapa: dibujo, zoom, gestos y vista de cerca |
| `lib/demo.js` | Mapa de ejemplo |
| `fonts/` | Atkinson Hyperlegible Next y cifras de Hanken Grotesk (licencia OFL) |
| `lib/i18n.js` | Traducción al inglés: el texto en español es la clave |
| `lib/db.js` | IndexedDB |
| `sw.js` | Uso sin internet |
| `android/` | App Android (Capacitor) con la grabación nativa en `RecService.java` |

## Límites conocidos

- Whisper local corre en el hilo principal: la pantalla se traba mientras transcribe y en una clase de 2 h tarda bastante. Para clases largas conviene Groq.
- Groq gratis permite unas 2 horas de audio por hora: una clase de 2 h puede quedar esperando al final; la app espera sola.
