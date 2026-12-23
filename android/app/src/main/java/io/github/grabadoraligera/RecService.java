package io.github.grabadoraligera;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Graba el micrófono en un servicio en primer plano para que siga con la pantalla apagada o la app cerrada.
 * Graba en segmentos WebM: el muxer de Android solo escribe el archivo al cerrarlo, así que si el proceso
 * muere se pierde como mucho el segmento en curso.
 */
public class RecService extends Service {

    static final String ACTION_START = "START";
    static final String ACTION_PAUSE = "PAUSE";
    static final String ACTION_RESUME = "RESUME";
    static final String ACTION_STOP = "STOP";
    static final long SEGMENT_MS = 120_000;
    private static final String CHANNEL = "grabacion";
    private static final int NOTIF_ID = 1;
    private static final String FG_DENIED = "Android no permitió grabar en segundo plano; abre la app y vuelve a intentar";

    // Estado compartido con GrabadoraPlugin; se escribe bajo el lock de la clase.
    static volatile String state = "idle";
    static volatile String id = null;
    static volatile String dir = null;
    private static final List<String> paths = new ArrayList<>();
    private static MediaRecorder recorder;
    private static Context appCtx;
    private static int kbps;
    // Idioma de la notificación: el elegido en la app, no el del teléfono.
    private static boolean english;
    private static long startedAt, pausedTotal, haltAt, segStartElapsed;
    private static volatile RecService instance;
    // Resultado de startForeground para el begin en curso: null = bien.
    private static volatile CountDownLatch fgLatch;
    private static volatile String fgError;
    // Se pone al pedir nosotros stopSelf: su onDestroy llega después y no debe cerrar una grabación nueva.
    private volatile boolean selfStopped;

    // WebM no admite setNextOutputFile (StagefrightRecorder solo lo implementa en MP4), así que se rota
    // cerrando el MediaRecorder y abriendo otro: queda un hueco breve entre segmentos.
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final Runnable tick = new Runnable() {
        @Override
        public void run() {
            synchronized (RecService.class) {
                if ("idle".equals(state)) return;
                if ("recording".equals(state) && elapsedMs() - segStartElapsed >= SEGMENT_MS) rotate();
                if (!"idle".equals(state)) main.postDelayed(this, 1000);
            }
        }
    };

    // ---- API estática que usa el plugin ----

    static synchronized void begin(Context ctx, String newId, int newKbps, boolean inEnglish) throws Exception {
        if (!"idle".equals(state)) throw new IllegalStateException("Ya hay una grabación en curso");
        appCtx = ctx.getApplicationContext();
        kbps = newKbps;
        english = inEnglish;
        File d = new File(appCtx.getFilesDir(), "rec/" + newId);
        String[] old = d.list();
        // Nunca se borra audio: un id repetido se rechaza.
        if (old != null && old.length > 0) throw new IllegalStateException("Ya existe una grabación con ese id");
        d.mkdirs();
        paths.clear();
        id = newId;
        dir = d.getAbsolutePath();
        startedAt = SystemClock.elapsedRealtime();
        pausedTotal = 0;
        haltAt = 0;
        segStartElapsed = 0;
        try {
            recorder = open(0);
        } catch (Exception e) {
            startedAt = 0;
            throw e;
        }
        state = "recording";
        fgError = null;
        fgLatch = new CountDownLatch(1);
        try {
            ContextCompat.startForegroundService(appCtx, new Intent(appCtx, RecService.class).setAction(ACTION_START));
        } catch (RuntimeException e) {
            // Android 12+ no deja iniciarlo con la app en segundo plano.
            finish(appCtx);
            discard();
            throw new IllegalStateException(FG_DENIED, e);
        }
        main.removeCallbacks(tick);
        main.postDelayed(tick, 1000);
    }

    /**
     * Espera a que el servicio pase a primer plano (sin el lock: onStartCommand lo necesita).
     * Devuelve el error si Android no lo permitió; la grabación ya quedó cerrada.
     */
    static String awaitForeground() {
        CountDownLatch l = fgLatch;
        if (l == null) return null;
        try {
            l.await(5, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        return fgError;
    }

    /** Crea y arranca un MediaRecorder sobre el segmento n; lo agrega a paths. */
    private static MediaRecorder open(int n) throws Exception {
        File file = new File(dir, String.format(Locale.ROOT, "%03d.webm", n));
        MediaRecorder r = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(appCtx) : new MediaRecorder();
        try {
            r.setAudioSource(MediaRecorder.AudioSource.MIC);
            r.setOutputFormat(MediaRecorder.OutputFormat.WEBM);
            r.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS);
            r.setAudioChannels(1);
            r.setAudioSamplingRate(48000);
            r.setAudioEncodingBitRate(kbps * 1000);
            r.setOutputFile(file.getAbsolutePath());
            r.setOnErrorListener((mr, what, extra) -> {
                synchronized (RecService.class) {
                    if (mr == recorder) finish(appCtx);
                }
            });
            r.prepare();
            r.start();
        } catch (Exception e) {
            r.release();
            file.delete();
            throw e;
        }
        paths.add(file.getAbsolutePath());
        return r;
    }

    private static void close(MediaRecorder r) {
        try {
            r.stop();
        } catch (RuntimeException ignored) {
            // stop() falla si no llegó a grabar datos; el archivo queda igual.
        }
        r.release();
    }

    private static void rotate() {
        long t0 = SystemClock.elapsedRealtime();
        close(recorder);
        recorder = null;
        try {
            recorder = open(paths.size());
            segStartElapsed = elapsedMs();
            Log.i("RecService", "rotate gap ms=" + (SystemClock.elapsedRealtime() - t0));
        } catch (Exception e) {
            finish(appCtx);
        }
    }

    /** null si pausó; si no, el mensaje de error. */
    static synchronized String pause(Context ctx) {
        if (!"recording".equals(state)) return "No hay una grabación en curso";
        try {
            recorder.pause();
        } catch (RuntimeException e) {
            finish(ctx);
            return "No se pudo pausar; se guardó lo grabado";
        }
        haltAt = SystemClock.elapsedRealtime();
        state = "paused";
        notifyUpdate(ctx);
        return null;
    }

    /** null si continuó; si no, el mensaje de error. */
    static synchronized String resume(Context ctx) {
        if (!"paused".equals(state)) return "No hay una grabación en pausa";
        try {
            recorder.resume();
        } catch (RuntimeException e) {
            finish(ctx);
            return "No se pudo continuar; se guardó lo grabado";
        }
        pausedTotal += SystemClock.elapsedRealtime() - haltAt;
        haltAt = 0;
        state = "recording";
        notifyUpdate(ctx);
        return null;
    }

    /** Cierra el segmento en curso y apaga el servicio. id y paths quedan hasta el próximo begin. */
    static synchronized List<String> finish(Context ctx) {
        main.removeCallbacks(tick);
        if (recorder != null) {
            if (haltAt == 0) haltAt = SystemClock.elapsedRealtime();
            close(recorder);
            recorder = null;
        }
        state = "idle";
        RecService s = instance;
        if (s != null) s.stopNow();
        return paths();
    }

    /** Borra lo poco que grabó un start que se rechazó (JS nunca supo de él), para poder reintentar con el mismo id. */
    private static void discard() {
        for (String p : paths) new File(p).delete();
        paths.clear();
        if (dir != null) new File(dir).delete();
    }

    /** false si se está grabando o si quedó algo sin borrar. */
    static synchronized boolean remove(Context ctx, String oldId) {
        if (!"idle".equals(state) && oldId.equals(id)) return false;
        File d = new File(ctx.getFilesDir(), "rec/" + oldId);
        File[] files = d.listFiles();
        if (files != null) for (File f : files) f.delete();
        return !d.exists() || d.delete();
    }

    static synchronized List<String> paths() {
        return new ArrayList<>(paths);
    }

    static synchronized long elapsedMs() {
        if (startedAt == 0) return 0;
        return (haltAt != 0 ? haltAt : SystemClock.elapsedRealtime()) - startedAt - pausedTotal;
    }

    static synchronized double level() {
        if (!"recording".equals(state) || recorder == null) return 0;
        return Math.min(1.0, recorder.getMaxAmplitude() / 32767.0);
    }

    // ---- Servicio ----

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_PAUSE.equals(action)) pause(this);
        else if (ACTION_RESUME.equals(action)) resume(this);
        else if (ACTION_STOP.equals(action)) finish(this);
        else {
            // startForeground siempre, aunque se haya detenido entre tanto: si no, Android cierra la app.
            try {
                ServiceCompat.startForeground(
                    this,
                    NOTIF_ID,
                    build(this),
                    Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0
                );
            } catch (RuntimeException e) {
                // Android 14+: sin la app en primer plano no deja iniciar un servicio de micrófono.
                fgError = FG_DENIED;
                synchronized (RecService.class) {
                    finish(this);
                    discard();
                }
            }
            CountDownLatch l = fgLatch;
            if (l != null) l.countDown();
            synchronized (RecService.class) {
                if ("idle".equals(state)) stopNow();
            }
        }
        // Un servicio reiniciado ya no tendría el MediaRecorder.
        return START_NOT_STICKY;
    }

    private void stopNow() {
        selfStopped = true;
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        // Solo si lo detuvo el sistema: si lo pedimos nosotros, puede haber ya otra grabación en curso.
        if (!selfStopped) finish(this);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ---- Notificación ----

    private static void notifyUpdate(Context ctx) {
        try {
            NotificationManagerCompat.from(ctx).notify(NOTIF_ID, build(ctx));
        } catch (SecurityException ignored) {
            // Sin permiso de notificaciones la grabación sigue igual.
        }
    }

    private static Notification build(Context ctx) {
        Context app = ctx.getApplicationContext();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, english ? "Recording" : "Grabación", NotificationManager.IMPORTANCE_LOW);
            app.getSystemService(NotificationManager.class).createNotificationChannel(ch);
        }
        boolean paused = "paused".equals(state);
        Intent open = new Intent(app, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        NotificationCompat.Builder b = new NotificationCompat.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_mic)
            .setContentTitle(english ? "Recording class" : "Grabando clase")
            .setContentIntent(PendingIntent.getActivity(app, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, paused ? (english ? "Resume" : "Continuar") : (english ? "Pause" : "Pausar"), action(app, paused ? ACTION_RESUME : ACTION_PAUSE, 1))
            .addAction(0, english ? "Stop" : "Detener", action(app, ACTION_STOP, 2));
        if (paused) {
            b.setContentText(english ? "Paused" : "En pausa");
        } else {
            b.setUsesChronometer(true).setShowWhen(true).setWhen(System.currentTimeMillis() - elapsedMs());
        }
        return b.build();
    }

    private static PendingIntent action(Context app, String act, int req) {
        Intent i = new Intent(app, RecService.class).setAction(act);
        return PendingIntent.getService(app, req, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
