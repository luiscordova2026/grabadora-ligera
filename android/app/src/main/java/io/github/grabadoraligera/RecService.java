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
import android.os.IBinder;
import android.os.SystemClock;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.io.File;

/** Graba el micrófono en un servicio en primer plano para que siga con la pantalla apagada o la app cerrada. */
public class RecService extends Service {

    static final String ACTION_START = "START";
    static final String ACTION_PAUSE = "PAUSE";
    static final String ACTION_RESUME = "RESUME";
    static final String ACTION_STOP = "STOP";
    private static final String CHANNEL = "grabacion";
    private static final int NOTIF_ID = 1;

    // Estado compartido con GrabadoraPlugin; se escribe bajo el lock de la clase.
    static volatile String state = "idle";
    static volatile String id = null;
    static volatile String path = null;
    private static MediaRecorder recorder;
    private static long startedAt, pausedTotal, haltAt;
    private static volatile RecService instance;

    // ---- API estática que usa el plugin ----

    static synchronized void begin(Context ctx, String newId, int kbps) throws Exception {
        if (!"idle".equals(state)) throw new IllegalStateException("Ya hay una grabación en curso");
        Context app = ctx.getApplicationContext();
        File dir = new File(app.getFilesDir(), "rec");
        dir.mkdirs();
        File file = new File(dir, newId + ".webm");
        file.delete();
        MediaRecorder r = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(app) : new MediaRecorder();
        try {
            r.setAudioSource(MediaRecorder.AudioSource.MIC);
            r.setOutputFormat(MediaRecorder.OutputFormat.WEBM);
            r.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS);
            r.setAudioChannels(1);
            r.setAudioSamplingRate(48000);
            r.setAudioEncodingBitRate(kbps * 1000);
            r.setOutputFile(file.getAbsolutePath());
            r.setOnErrorListener((mr, what, extra) -> finish(app));
            r.prepare();
            r.start();
        } catch (Exception e) {
            r.release();
            file.delete();
            throw e;
        }
        recorder = r;
        id = newId;
        path = file.getAbsolutePath();
        startedAt = SystemClock.elapsedRealtime();
        pausedTotal = 0;
        haltAt = 0;
        state = "recording";
        try {
            ContextCompat.startForegroundService(app, new Intent(app, RecService.class).setAction(ACTION_START));
        } catch (RuntimeException e) {
            finish(app);
            throw e;
        }
    }

    static synchronized boolean pause(Context ctx) {
        if (!"recording".equals(state)) return false;
        recorder.pause();
        haltAt = SystemClock.elapsedRealtime();
        state = "paused";
        notifyUpdate(ctx);
        return true;
    }

    static synchronized boolean resume(Context ctx) {
        if (!"paused".equals(state)) return false;
        recorder.resume();
        pausedTotal += SystemClock.elapsedRealtime() - haltAt;
        haltAt = 0;
        state = "recording";
        notifyUpdate(ctx);
        return true;
    }

    /** Cierra el archivo y apaga el servicio. id y path quedan hasta el próximo begin. */
    static synchronized String finish(Context ctx) {
        if (recorder != null) {
            if (haltAt == 0) haltAt = SystemClock.elapsedRealtime();
            try {
                recorder.stop();
            } catch (RuntimeException ignored) {
                // stop() falla si no llegó a grabar datos; el archivo queda igual.
            }
            recorder.release();
            recorder = null;
        }
        state = "idle";
        RecService s = instance;
        if (s != null) {
            ServiceCompat.stopForeground(s, ServiceCompat.STOP_FOREGROUND_REMOVE);
            s.stopSelf();
        }
        return path;
    }

    static synchronized long elapsedMs() {
        if (startedAt == 0) return 0;
        return (haltAt != 0 ? haltAt : SystemClock.elapsedRealtime()) - startedAt - pausedTotal;
    }

    static synchronized double level() {
        if (!"recording".equals(state)) return 0;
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
            ServiceCompat.startForeground(
                this,
                NOTIF_ID,
                build(this),
                Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0
            );
            synchronized (RecService.class) {
                if ("idle".equals(state)) {
                    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
                    stopSelf();
                }
            }
        }
        // Un servicio reiniciado ya no tendría el MediaRecorder.
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        instance = null;
        finish(this);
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
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Grabación", NotificationManager.IMPORTANCE_LOW);
            app.getSystemService(NotificationManager.class).createNotificationChannel(ch);
        }
        boolean paused = "paused".equals(state);
        Intent open = new Intent(app, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        NotificationCompat.Builder b = new NotificationCompat.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_mic)
            .setContentTitle("Grabando clase")
            .setContentIntent(PendingIntent.getActivity(app, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, paused ? "Continuar" : "Pausar", action(app, paused ? ACTION_RESUME : ACTION_PAUSE, 1))
            .addAction(0, "Detener", action(app, ACTION_STOP, 2));
        if (paused) {
            b.setContentText("En pausa");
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
