package io.github.grabadoraligera;

import android.Manifest;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "Grabadora",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class GrabadoraPlugin extends Plugin {

    // WEBM + OPUS en MediaRecorder existe desde Android 10.
    private static boolean supported() {
        return Build.VERSION.SDK_INT >= 29;
    }

    @PluginMethod
    public void available(PluginCall call) {
        call.resolve(new JSObject().put("value", supported()));
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (!supported()) {
            call.reject("Requiere Android 10 o superior");
            return;
        }
        if (!"idle".equals(RecService.state)) {
            call.reject("Ya hay una grabación en curso");
            return;
        }
        boolean askNotif = Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED;
        if (getPermissionState("microphone") != PermissionState.GRANTED || askNotif) {
            String[] aliases = Build.VERSION.SDK_INT >= 33 ? new String[] { "microphone", "notifications" } : new String[] { "microphone" };
            requestPermissionForAliases(aliases, call, "afterPermissions");
            return;
        }
        doStart(call);
    }

    @PermissionCallback
    private void afterPermissions(PluginCall call) {
        // Sin notificaciones se graba igual; sin micrófono no.
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("Permiso de micrófono denegado");
            return;
        }
        // El callback de permisos llega en el hilo principal; doStart espera al servicio y no puede bloquearlo.
        getBridge().execute(() -> doStart(call));
    }

    private void doStart(PluginCall call) {
        String id = call.getString("id");
        // El id va al nombre del archivo: nada de rutas.
        if (id == null || !id.matches("[A-Za-z0-9_-]{1,100}")) {
            call.reject("Id de grabación no válido");
            return;
        }
        int kbps = call.getInt("kbps", 48);
        if (kbps < 6 || kbps > 510) {
            call.reject("Calidad no válida");
            return;
        }
        try {
            RecService.begin(getContext(), id, kbps);
        } catch (IllegalStateException e) {
            call.reject(e.getMessage());
            return;
        } catch (Exception e) {
            call.reject("No se pudo iniciar la grabación: " + e.getMessage(), e);
            return;
        }
        String fgErr = RecService.awaitForeground();
        if (fgErr != null) {
            call.reject(fgErr);
            return;
        }
        call.resolve(new JSObject().put("dir", RecService.dir));
    }

    @PluginMethod
    public void pause(PluginCall call) {
        String err = RecService.pause(getContext());
        if (err == null) call.resolve();
        else call.reject(err);
    }

    @PluginMethod
    public void resume(PluginCall call) {
        String err = RecService.resume(getContext());
        if (err == null) call.resolve();
        else call.reject(err);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        call.resolve(new JSObject().put("paths", new JSArray(RecService.finish(getContext()))));
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        synchronized (RecService.class) {
            r.put("state", RecService.state);
            r.put("id", RecService.id == null ? JSONObject.NULL : RecService.id);
            r.put("elapsed", RecService.elapsedMs() / 1000.0);
            r.put("level", RecService.level());
            r.put("paths", new JSArray(RecService.paths()));
        }
        call.resolve(r);
    }
}
