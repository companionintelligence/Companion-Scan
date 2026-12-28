package com.companionintelligence.scan;

import android.net.Uri;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.IOException;

/** Stage a file to share in private cache (src/shared/save-file.ts). Capacitor Share grants the receiver read access through FileProvider. */
@CapacitorPlugin(name = "ScanExport")
public class ScanExportPlugin extends Plugin {
    @PluginMethod
    public void prepare(PluginCall call) {
        try {
            File file = ScanExportFiles.prepare(getContext().getCacheDir(), call.getString("name"),
                call.getString("base64"), chunk -> Base64.decode(chunk, Base64.NO_WRAP));
            JSObject result = new JSObject();
            result.put("uri", Uri.fromFile(file).toString());
            call.resolve(result);
        } catch (IllegalArgumentException invalid) {
            call.reject("Invalid export.", "INVALID_EXPORT");
        } catch (IOException | SecurityException failure) {
            call.reject("Could not prepare the export.", "EXPORT_FAILED");
        }
    }
}
