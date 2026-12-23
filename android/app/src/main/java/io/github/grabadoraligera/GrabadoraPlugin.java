package io.github.grabadoraligera;

import android.Manifest;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.annotation.RequiresApi;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "Grabadora",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class GrabadoraPlugin extends Plugin {

    // El id va al nombre de la carpeta: nada de rutas.
    private static final String ID = "[A-Za-z0-9_-]{1,100}";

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
        if (id == null || !id.matches(ID)) {
            call.reject("Id de grabación no válido");
            return;
        }
        int kbps = call.getInt("kbps", 48);
        if (kbps < 6 || kbps > 510) {
            call.reject("Calidad no válida");
            return;
        }
        try {
            RecService.begin(getContext(), id, kbps, "en".equals(call.getString("lang")));
        } catch (IllegalStateException e) {
            call.reject(e.getMessage());
            return;
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()), e);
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

    /** Borra los segmentos de una grabación que la web ya guardó. */
    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id");
        if (id == null || !id.matches(ID)) {
            call.reject("Id de grabación no válido");
            return;
        }
        if (RecService.remove(getContext(), id)) call.resolve();
        else call.reject("No se pudo borrar la grabación");
    }

    /** Archivo temporal para guardar o compartir; null si el nombre trae rutas. */
    private File outFile(PluginCall call) {
        String name = call.getString("name", "");
        if (name.isEmpty() || !name.equals(new File(name).getName()) || name.equals("..") || name.equals(".")) return null;
        File d = new File(getContext().getCacheDir(), "compartir");
        d.mkdirs();
        return new File(d, name);
    }

    /** Recibe un archivo por partes en base64 (el puente no aguanta una clase entera de una vez). */
    @PluginMethod
    public void writeFile(PluginCall call) {
        File f = outFile(call);
        String data = call.getString("data");
        if (f == null || data == null) {
            call.reject("Archivo no válido");
            return;
        }
        boolean first = Boolean.TRUE.equals(call.getBoolean("first", false));
        if (first) {
            File[] old = f.getParentFile().listFiles();
            if (old != null) for (File o : old) o.delete();
        }
        try (FileOutputStream out = new FileOutputStream(f, !first)) {
            out.write(Base64.decode(data, Base64.DEFAULT));
            call.resolve();
        } catch (IOException | IllegalArgumentException e) {
            call.reject("No se pudo escribir el archivo", e);
        }
    }

    /** save: lo copia a Descargas. Si no (o en Android 9 o anterior), abre el menú de compartir. */
    @PluginMethod
    public void sendFile(PluginCall call) {
        File f = outFile(call);
        String mime = call.getString("mime", "application/octet-stream");
        if (f == null || !f.exists()) {
            call.reject("Archivo no válido");
            return;
        }
        boolean save = Boolean.TRUE.equals(call.getBoolean("save", false)) && Build.VERSION.SDK_INT >= 29;
        try {
            if (save) saveToDownloads(f);
            else {
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
                Intent i = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                i.setClipData(ClipData.newRawUri(null, uri));
                getActivity().startActivity(Intent.createChooser(i, null));
            }
            call.resolve(new JSObject().put("saved", save));
        } catch (Exception e) {
            call.reject(save ? "No se pudo guardar en Descargas" : "No se pudo compartir", e);
        }
    }

    @RequiresApi(29)
    private void saveToDownloads(File f) throws IOException {
        ContentResolver cr = getContext().getContentResolver();
        ContentValues v = new ContentValues();
        // Sin MIME_TYPE: si no coincide con la extensión, Android le agrega otra (clase.srt.txt).
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, f.getName());
        Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri == null) throw new IOException("MediaStore no creó el archivo");
        try (OutputStream out = cr.openOutputStream(uri)) {
            Files.copy(f.toPath(), out);
        } catch (IOException e) {
            cr.delete(uri, null, null);
            throw e;
        }
        f.delete();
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
