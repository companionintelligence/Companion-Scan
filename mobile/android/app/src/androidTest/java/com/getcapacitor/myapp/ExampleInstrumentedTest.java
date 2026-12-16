package com.getcapacitor.myapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.companionintelligence.scan.MainActivity;
import com.companionintelligence.scan.R;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;

/**
 * What the installed app declares, read back from the device's package manager: its id, the sign-in return that opens
 * it, the camera permission ScanAR asks for, and ARCore kept optional. Runs on a phone or an emulator only:
 * ./gradlew :app:connectedDebugAndroidTest. The workflow compiles it (:app:assembleDebugAndroidTest).
 *
 * The file keeps the name and folder of Capacitor's template, whose one check asserted the template's own package name.
 */
@RunWith(AndroidJUnit4.class)
public class ExampleInstrumentedTest {
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();

    private static final String BASE = "com.companionintelligence.scan";

    // Read the installed page independently of the merged Android manifest and resource overlay.
    private String runtimeSuffix() throws IOException {
        try (BufferedReader page = new BufferedReader(new InputStreamReader(
                context.getAssets().open("public/index.html"), StandardCharsets.UTF_8))) {
            for (String line; (line = page.readLine()) != null; ) {
                if (line.contains("<meta name=\"scan-ar-runtime\" content=\"8thwall\"")) return ".eighthwall";
                if (line.contains("<meta name=\"scan-ar-runtime\" content=\"webxr\"")) return ".webxr";
            }
        }
        return "";
    }

    @Test
    public void thePackageAndLauncherMatchTheBundledRuntime() throws IOException {
        String suffix = runtimeSuffix();
        String label = suffix.equals(".eighthwall") ? "Scan 8W" : suffix.equals(".webxr") ? "Scan WebXR" : "Companion Scan";
        assertEquals(BASE + suffix, context.getPackageName());
        assertEquals(label, context.getApplicationInfo().loadLabel(context.getPackageManager()).toString());
        assertEquals(label, context.getString(R.string.title_activity_main));
        assertEquals(BASE + suffix, context.getString(R.string.custom_url_scheme));
    }

    /** The return from the browser sheet (src/shared/shell-sign-in.ts, SHELL_RETURN_PREFIX) reaches MainActivity and nothing else in the app. */
    @Test
    public void onlyThisVariantsSignInReturnOpensTheApp() throws IOException {
        assertSchemeHandlers("://auth?code=x");
        assertSchemeHandlers("://pair#example");
    }

    private void assertSchemeHandlers(String suffix) throws IOException {
        String expected = BASE + runtimeSuffix();
        for (String scheme : Arrays.asList(BASE, BASE + ".eighthwall", BASE + ".webxr")) {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(scheme + suffix));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.setPackage(context.getPackageName());
            List<ResolveInfo> handlers = context.getPackageManager().queryIntentActivities(intent, 0);
            if (scheme.equals(expected)) {
                assertEquals(scheme, 1, handlers.size());
                assertEquals(MainActivity.class.getName(), handlers.get(0).activityInfo.name);
            } else {
                assertTrue(scheme, handlers.isEmpty());
            }
        }
    }

    @Test
    public void theAppAsksForTheCameraAndKeepsArcoreOptional() throws PackageManager.NameNotFoundException {
        PackageManager packages = context.getPackageManager();
        PackageInfo info = packages.getPackageInfo(context.getPackageName(), PackageManager.GET_PERMISSIONS);
        assertNotNull(info.requestedPermissions);
        assertTrue(Arrays.asList(info.requestedPermissions).contains(Manifest.permission.CAMERA));
        ApplicationInfo app = packages.getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA);
        assertEquals("optional", app.metaData.getString("com.google.ar.core"));
    }
}
