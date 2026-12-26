# App Android que graba en segundo plano

## Por qué
En el navegador, Android corta el micrófono al apagar la pantalla o cambiar de app. Solo una app nativa con servicio en primer plano (tipo `microphone`) puede seguir grabando. El usuario quiere una app instalada, no la web.

## Objetivos
- La grabación sigue con pantalla apagada, en otra app y con la app quitada de recientes.
- Notificación fija mientras graba, con Pausar/Continuar y Detener.
- Toda la app actual (transcripción, resúmenes, mapa, estudiar, compartir) igual, mismo código web.
- La versión web en GitHub Pages sigue funcionando como hoy.

## No objetivos
- iPhone. Google Play. Reescribir la interfaz en nativo.

## Anti-objetivo
- Perder audio: si algo falla, lo grabado hasta ahí tiene que quedar recuperable.

## Enfoques
1. **Capacitor + grabación nativa en un servicio (elegido).** Reusa toda la web; solo la grabación es Java.
2. App nativa completa: rehacer todo para ganar solo la grabación. Descartado.
3. Capacitor usando el MediaRecorder del WebView + servicio que solo mantiene vivo el proceso: menos Java, pero no está garantizado que el WebView siga capturando en segundo plano. Descartado.

## Diseño
- **Capacitor 9** en el mismo repo: `android/` versionado, `webDir: www`. Un script `npm run build:app` copia los archivos de la app (la misma lista que `SHELL` en `sw.js`) a `www/` y hace `cap sync`.
- **Plugin propio `Grabadora`** (Java, dentro de `android/`), registrado en `MainActivity`. Métodos: `available()`, `start({kbps, id})`, `pause()`, `resume()`, `stop()`, `status()` → `{state: 'idle'|'recording'|'paused', id, elapsed, level, path}`.
- **`RecService`**: servicio en primer plano tipo `microphone`. `android.media.MediaRecorder`, fuente MIC, salida WEBM + codificador OPUS (API 29+), escribe en `files/rec/<id>.webm`. Nivel con `getMaxAmplitude()`. El servicio lleva el tiempo transcurrido (descontando pausas). Notificación con acciones Pausar/Continuar y Detener.
- **Permisos**: `RECORD_AUDIO`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE`, `POST_NOTIFICATIONS` (pedido al grabar).
- **Lado web** (`lib/recorder.js`/`app.js`): si `window.Capacitor?.isNativePlatform()` y `available()`, usa el plugin; si no, el MediaRecorder de hoy. `status()` es la fuente de verdad del reloj, nivel y pausa (se consulta en el tick de 250 ms). El registro en IndexedDB guarda `native: true` y queda `status: 'recording'` hasta terminar.
- **Al terminar** (botón o notificación): JS lee el archivo con `Capacitor.convertFileSrc(path)` + `fetch` → Blob → `blobs` como hoy, y borra el archivo. Al abrir la app: si `status()` dice grabando, se restaura la pantalla de grabación; si hay registros `native` en `recording` y el servicio está quieto (se detuvo desde la notificación o murió el proceso), se terminan con el archivo — truncado si hizo falta, `parseWebm` ya lo tolera.
- **Service worker**: no se registra dentro de la app (sirve desde el APK).
- **Entrega**: APK debug (`gradlew assembleDebug`) instalada directo, como AlarmaDestino.

## Queda al constructor
- Versiones exactas de SDK/Gradle que pida Capacitor 9; ícono y nombre de la app ("Grabadora ligera"); textos de la notificación.

## Riesgos
- Algunas marcas (Xiaomi, Huawei, Samsung con ahorro agresivo) cierran servicios igual: la ayuda indica quitar la restricción de batería.
- Android < 10 no tiene Opus en MediaRecorder: ahí la app usa la grabación web de hoy.
- Si Android mata el proceso a mitad, el WebM nativo puede quedar sin cerrar; se recupera lo que se pueda leer.
