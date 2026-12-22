# App Android con grabación en segundo plano — Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** APK Android de grabadora-ligera que sigue grabando con pantalla apagada, en otra app o con la app quitada de recientes.

**Architecture:** Capacitor 9 envuelve la web actual sin bundler. Un plugin Java `Grabadora` arranca `RecService` (servicio en primer plano tipo microphone) que graba con `android.media.MediaRecorder` en WebM/Opus a un archivo. La web usa el plugin si existe; si no, el MediaRecorder del navegador de hoy.

**Tech Stack:** Capacitor 9.2 (`@capacitor/core`, `@capacitor/cli`, `@capacitor/android`), Java, Gradle del proyecto Capacitor, JDK 21, SDK en `%LOCALAPPDATA%/Android/Sdk`.

**Spec:** `docs/superpowers/specs/2026-12-21-app-android-design.md`

## Global Constraints
- Opus en WebM: `MediaRecorder.OutputFormat.WEBM` + `AudioEncoder.OPUS`; nativo solo si API ≥ 29, si no usa la grabación web.
- Archivo: `getFilesDir()/rec/<id>.webm`.
- Permisos: `RECORD_AUDIO`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE`, `POST_NOTIFICATIONS`; `foregroundServiceType="microphone"`.
- Sin bundler: la web accede al plugin con `window.Capacitor.registerPlugin('Grabadora')`.
- El service worker no se registra cuando `Capacitor.isNativePlatform()`.
- Textos en español, como el resto de la app. Nombre de la app: "Grabadora ligera"; appId `io.github.grabadoraligera`.
- La web en GitHub Pages no cambia de comportamiento.

## Review Focus
- App quitada de recientes mientras graba y vuelta a abrir → la pantalla muestra la grabación en curso con el reloj correcto (Task 3: test `restore`).
- Detener desde la notificación con la app cerrada → al abrir, la clase aparece terminada con su audio (Task 3: test `recover`).
- Permiso de micrófono negado → aviso "No se pudo usar el micrófono", nada queda en estado grabando (Task 2 manual, Task 3 test `start rechazado`).
- Pausar desde la notificación con la app abierta → botón cambia a "Continuar" y el reloj se detiene (Task 3: el tick usa `status().state`).
- Doble toque en Grabar → una sola grabación (Task 3: `start` ignora si `cur`).

---

### Task 1: Proyecto Capacitor que compila

**Files:**
- Create: `capacitor.config.json`, `scripts/build-www.mjs`, `android/` (generado por `npx cap add android`)
- Modify: `package.json` (scripts y dependencias), `.gitignore` (`www/`, `android/app/build/`, `android/.gradle/`), `app.js:19` (no registrar SW en nativo), `eslint.config.js` (ignorar `www/`, `android/`)
- Test: `test/core.test.js`

**Interfaces:**
- Produces: `npm run build:app` → `www/` con los archivos de `SHELL` de `sw.js` + `cap sync android`. `scripts/build-www.mjs` exporta `shellFiles(swSource: string): string[]`.

- [ ] **Step 1: Test** `shellFiles lee la lista de sw.js`: `assert.deepEqual(shellFiles("const SHELL = ['./', 'index.html', 'lib/db.js'];"), ['index.html', 'lib/db.js'])` (descarta `./`).
- [ ] **Step 2:** `npm test` → FAIL (módulo no existe).
- [ ] **Step 3:** `shellFiles` con una regex sobre `SHELL = [...]`; el script, si se ejecuta directo, borra y rellena `www/` copiando esos archivos.
- [ ] **Step 4:** `npm i -D @capacitor/cli@9 && npm i @capacitor/core@9 @capacitor/android@9`; `capacitor.config.json` `{ "appId": "io.github.grabadoraligera", "appName": "Grabadora ligera", "webDir": "www" }`; scripts `"build:www": "node scripts/build-www.mjs"`, `"build:app": "npm run build:www && npx cap sync android"`; `npx cap add android`.
- [ ] **Step 5:** `app.js:19` → `if ('serviceWorker' in navigator && !window.Capacitor?.isNativePlatform()) ...`.
- [ ] **Step 6:** `npm test && npm run lint && npm run build:app && cd android && ./gradlew assembleDebug` → todo verde, existe `android/app/build/outputs/apk/debug/app-debug.apk`. Si falta `local.properties`, crear con `sdk.dir`.
- [ ] **Step 7:** Commit `Proyecto Android con Capacitor`.

### Task 2: Plugin `Grabadora` y `RecService`

**Files:**
- Create: `android/app/src/main/java/io/github/grabadoraligera/GrabadoraPlugin.java`, `.../RecService.java`
- Modify: `.../MainActivity.java` (`registerPlugin(GrabadoraPlugin.class)` antes de `super.onCreate`), `android/app/src/main/AndroidManifest.xml` (permisos y `<service android:name=".RecService" android:foregroundServiceType="microphone" android:exported="false"/>`)

**Interfaces:**
- Produces (JS, todos devuelven Promise):
  - `available() → {value: boolean}` (API ≥ 29)
  - `start({id: string, kbps: number}) → {path: string}` — pide `RECORD_AUDIO` y `POST_NOTIFICATIONS` si faltan; rechaza con mensaje si se niega el micrófono.
  - `pause()`, `resume()`, `stop() → {path}`
  - `status() → {state: 'idle'|'recording'|'paused', id: string|null, elapsed: number /*s*/, level: number /*0..1*/, path: string|null}`
- `RecService` guarda su estado en campos `static` (el plugin los lee); acciones de la notificación por `Intent` con action `PAUSE`/`RESUME`/`STOP`. Nivel: `getMaxAmplitude() / 32767`. Elapsed descuenta pausas. Al detenerse: `stopForeground`, `stopSelf`, estado `idle` pero `id` y `path` se conservan hasta el siguiente `start`.
- Notificación: canal "Grabación", texto "Grabando clase", acciones "Pausar"/"Continuar" y "Detener", toque abre la app, `setOngoing(true)`.

- [ ] **Step 1:** Escribir ambos archivos y el manifiesto.
- [ ] **Step 2:** `npm run build:app && cd android && ./gradlew assembleDebug` → BUILD SUCCESSFUL.
- [ ] **Step 3:** Emulador (API ≥ 29) o teléfono por adb: instalar APK, en DevTools remoto (`chrome://inspect` / `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`) ejecutar `const G = Capacitor.registerPlugin('Grabadora'); await G.start({id:'t1', kbps:48})`; aceptar permisos; ir a inicio 20 s; `await G.status()` → `state:'recording'`, `elapsed ≥ 20`; `await G.stop()`; `adb shell run-as io.github.grabadoraligera ls -l files/rec` → `t1.webm` > 0 bytes. Negar micrófono → `start` rechaza.
- [ ] **Step 4:** Commit `Grabación nativa en servicio en primer plano`.

### Task 3: La web usa la grabación nativa

**Files:**
- Modify: `lib/recorder.js` (agregar `startNativeRecorder`), `app.js` (sección grabación, `finalize`, recuperación al abrir)
- Test: `test/core.test.js`

**Interfaces:**
- Consumes: plugin de Task 2.
- Produces: `startNativeRecorder(plugin, {id, kbps}) → Promise<{level(), pause(), resume(), stop(): Promise<void>, status(): Promise<status>}>` en `lib/recorder.js`; `nativeBlob(plugin, path) → Promise<Blob>` (usa `Capacitor.convertFileSrc` + `fetch`) en `app.js`.
- Registro en IndexedDB: `meta.native = true`, `meta.path`.

Comportamiento en `app.js`:
- `const G = window.Capacitor?.isNativePlatform() && Capacitor.registerPlugin('Grabadora')`; `useNative = G && (await G.available()).value`.
- `startRec`: con `useNative` usa `startNativeRecorder` (sin `onData`; tamaño = no se muestra, o se omite) y no usa `interrupted` (el servicio no se corta).
- Tick de 250 ms con nativo: reloj, nivel y pausa salen de `status()`; si `state === 'idle'` (detenida desde la notificación) → `finishRec()`.
- `finalize(meta)`: si `meta.native`, el Blob viene de `nativeBlob(meta.path)` en vez de los trozos.
- Al abrir: si `status().state !== 'idle'` y hay un registro `recording` con ese `id` → restaurar `cur` (sin pedir permisos de nuevo). Los demás registros `native` en `recording` → `finalize(m, true)`.

- [ ] **Step 1: Tests** con un plugin falso (objeto con funciones async que registran llamadas):
  - `startNativeRecorder llama start con id y kbps y stop espera al plugin`
  - `start rechazado propaga el error` (`assert.rejects`)
  - `restore`: helper puro `planResume(status, recordings) → {resume: meta|null, recover: meta[]}` en `lib/recorder.js`: `status {state:'recording', id:'a'}` con registros `a`(recording,native) y `b`(recording,native) → `{resume: a, recover: [b]}`.
  - `recover`: `status {state:'idle'}` → `{resume: null, recover: [a, b]}`; registros sin `native` no aparecen en `recover` (siguen por el camino de hoy).
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implementar `startNativeRecorder`, `planResume` y los cambios de `app.js`.
- [ ] **Step 4:** `npm test && npm run lint` → PASS. La web en Edge headless sin Capacitor sigue grabando (repetir el script de corte de micrófono de hoy: 2 partes guardadas).
- [ ] **Step 5:** En el emulador/teléfono: grabar 30 s con pantalla apagada → detener → la clase aparece con ~30 s y se reproduce. Grabar, quitar la app de recientes, abrir → reloj sigue. Detener desde la notificación con la app cerrada → al abrir, clase terminada.
- [ ] **Step 6:** Commit `La app usa la grabación nativa en Android`.

### Task 4: Entrega

**Files:**
- Modify: `README.md` (sección "App Android": cómo instalar la APK, quitar restricción de batería), `index.html:74` (en la app el texto de ayuda dice que sigue grabando con la pantalla apagada)

- [ ] **Step 1:** Textos.
- [ ] **Step 2:** `npm run build:app && cd android && ./gradlew assembleDebug`; copiar la APK a `C:/Users/fryuk/Documents/grabadora-ligera.apk`.
- [ ] **Step 3:** Pedido del usuario (lo probará en un Xiaomi): que sea fácil saber qué instalar.
  - Release de GitHub con tag `android-v1.0.0`, título "Grabadora ligera para Android", con un solo archivo `grabadora-ligera.apk` (`gh release create ... --latest`). Enlace fijo: `https://github.com/luiscordova2026/grabadora-ligera/releases/latest/download/grabadora-ligera.apk`.
  - Botón destacado "Descargar app para Android" en la web (`index.html`, visible solo en Android y fuera de la app nativa) y al principio del README, con ese enlace.
  - Pasos para Xiaomi en README y en la ayuda de la app: permitir "Instalar apps desconocidas", Ajustes → Apps → Grabadora ligera → Ahorro de batería → "Sin restricciones" y activar "Inicio automático".
- [ ] **Step 4:** Commit `Instrucciones de la app Android`, merge de `app-android` a `main` y push (Pages publica el botón).

### Task 5: Interfaz de nivel profesional (pedido del usuario: "algo por lo que la gente esté dispuesta a pagar")

**Files:**
- Modify: `style.css`, `index.html`, `app.js` (solo marcado/clases que la interfaz necesite; sin cambiar la lógica), `DESIGN.md`
- Create/Modify: íconos y splash de Android en `android/app/src/main/res/` (a partir de `icon.svg`), color de barra de estado

**Requisitos:**
- Seguir `DESIGN.md` y las skills antislop (antislop, antislop-ui, antislop-human, antislop-layoutmobile, antislop-copywriting): contraste AA en claro y oscuro, toques ≥ 44 px, foco visible, sin aspecto genérico de IA.
- Pantalla de grabación como pieza central: botón de grabar grande y claro, reloj grande, medidor de nivel, estado (grabando / en pausa / guardado) inequívoco.
- Estados vacíos, de carga y de error cuidados en cada vista (lista, detalle, mapa, estudiar, ajustes).
- Se respeta el área segura (`env(safe-area-inset-*)`) en la app; barra de estado del color del tema.
- No romper ninguna función: `npm test`, `npm run lint` y el script de corte de micrófono en Edge headless siguen pasando; capturas a 390 px en claro y oscuro de cada vista sin desbordes ni errores de consola.

- [ ] **Step 1:** Rediseño de `style.css`/`index.html` y actualizar `DESIGN.md` con las decisiones.
- [ ] **Step 2:** Íconos adaptativos y splash de Android; `npm run build:app && ./gradlew assembleDebug`.
- [ ] **Step 3:** Verificación: tests, lint, capturas 390 px claro/oscuro de las 5 vistas guardadas en el workspace.
- [ ] **Step 4:** Commit `Interfaz profesional`.
