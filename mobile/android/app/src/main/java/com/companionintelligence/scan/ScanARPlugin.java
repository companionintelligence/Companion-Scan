package com.companionintelligence.scan;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.net.Uri;
import android.opengl.GLSurfaceView;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.Size;
import android.view.Display;
import android.view.Surface;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;

import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.ar.core.ArCoreApk;
import com.google.ar.core.CameraConfig;
import com.google.ar.core.CameraConfigFilter;
import com.google.ar.core.Config;
import com.google.ar.core.Session;
import com.google.ar.core.exceptions.UnavailableException;
import com.google.ar.core.exceptions.UnavailableUserDeclinedInstallationException;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * The ScanAR plugin on Android: ARCore, the native half of the web app's NativeARProvider
 * (src/ar/native.ts). The web side is the contract, so keep the method and event names in step
 * with src/ar/native-bridge.ts and with mobile/ios/App/App/ScanARPlugin.swift.
 *
 * It runs an ARCore session on a GLSurfaceView placed beneath the WebView (which is made
 * transparent while the session runs). The camera image is fitted whole into the WebView
 * ("contain"), the same rect the web overlay covers. When the WebView gets another size or the display
 * turns, it is fitted again, and a `viewport` event tells the page the new rect. Frames, hits and depth are
 * answered from the GL thread, which is the only thread that may call session.update().
 *
 * start() keeps the iOS plugin's contract (ScanARRules.startPlan): the same options answer with the
 * running session, a new hit grid is applied to it, and a different depth setting starts the session
 * again, so the reply describes the session the caller asked for. Depth the device cannot give is
 * refused, not dropped. start() and everything that changes the session run on the UI thread, so no
 * two of them overlap.
 *
 * ARCore that can run here but is missing or too old is installed through Google Play
 * (ArCoreApk.requestInstall). Google Play pauses the activity; the start() call waits, and
 * handleOnResume() asks again and finishes it. Each call is resolved or rejected exactly once: on a
 * decline, on stop() and on handleOnDestroy() as well. capabilities() says so with `installable`, and
 * keeps `supported` for "a session can start right now", so the page's choice of runtime is as before.
 *
 * Camera permission: start() asks for android.permission.CAMERA through Capacitor's permission
 * alias "camera" before it opens the session. A refusal rejects start() with "Camera permission was
 * not granted". The start ends there: the web runtime needs the camera too, so the page does not try it
 * (NativeARProvider.start in src/ar/native.ts). (On iOS there is no such step: ARKit asks for
 * the camera itself when the session runs, and a refusal arrives as the `failed` event.)
 *
 * Planes: plane finding is on (horizontal and vertical), and besides serving the hit tests the planes
 * are sent to the page as `planes` events (ScanARRenderer), which capabilities() announces with
 * `planes: true`. The web side turns them into the scan's room structure (src/ar/native-scene.ts).
 *
 * Poses are display-oriented: pose events and captureFrame() send camera.getDisplayOrientedPose(),
 * whose +X and +Y are the right and the top of the display as it is turned, the same orientation as the
 * projection (getProjectionMatrix follows setDisplayGeometry) and the JPEG (ScanARRules.imageTurn). getPose()
 * is the sensor's pose, "relative to the image readout", and differs from it by a multiple of 90° about Z.
 * Pose events send its rotation too (`sensorRotation`), which stays as it is when the display turns.
 *
 * Capacitor calls handleOnPause(), handleOnResume() and handleOnDestroy() with the activity, and the
 * AR session follows them. It calls removeAllListeners() when the WebView loads another page, and the
 * session ends with the page that ran it. Not yet run on a device. The Gradle build compiles it; a real
 * ARCore phone has not exercised it.
 */
@CapacitorPlugin(
    name = "ScanAR",
    permissions = {
        @Permission(strings = { Manifest.permission.CAMERA }, alias = "camera"),
    }
)
public class ScanARPlugin extends Plugin {
    static final String CAMERA_ALIAS = "camera";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private GLSurfaceView glView;
    private int[] cameraRect;
    private float cameraAspect;
    /** How far the camera's image was turned for the display when it was last fitted, in degrees. */
    private int cameraTurn;
    /** The running session's camera, and the size of its image: what fitCamera() works from. */
    private String cameraId;
    private Size cameraImage;
    private final View.OnLayoutChangeListener webLayout = (v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
        if (r - l != oldR - oldL || b - t != oldB - oldT) refitLater();
    };
    private volatile ScanARRenderer renderer;
    private Session session;
    /** The depth setting the running session was started with. Refused depth is never started, so it is also what runs. */
    private boolean depthRequested;
    /** The start() call waiting for Google Play to finish installing ARCore, or null. Touched on the UI thread only. */
    private PluginCall installCall;
    private WebView savedWebView;
    private Drawable savedWebBackground;
    /** Whether the activity is in front. Starts false, and the first handleOnResume() sets it. */
    private boolean activityResumed;
    /** The origin this AR session placed, or null. Set on the GL thread, and cleared when the session is released. */
    private volatile OriginAnchorStore.Record sessionOrigin;
    /**
     * Counts the pages the bridge has let go (removeAllListeners). start() reads it on the plugin's thread and hands it to the UI
     * thread, so a start that a page reset overtook on its way there starts nothing. Written on the UI thread only.
     */
    private volatile int pageGeneration;

    // Capacitor dispatches these calls on its plugin thread. Only opening the chooser needs the UI thread.
    private KeptModels keptModels;

    private KeptModels models() throws IOException {
        if (keptModels == null) {
            keptModels = new KeptModels(getContext().getFilesDir(), data -> Base64.decode(data, Base64.NO_WRAP));
        }
        return keptModels;
    }

    private static List<String> modelNames(PluginCall call) {
        JSONArray names = call.getArray("names");
        if (names == null || names.length() < 1 || names.length() > 2) throw new IllegalArgumentException();
        List<String> result = new ArrayList<>();
        for (int i = 0; i < names.length(); i++) {
            if (!(names.opt(i) instanceof String)) throw new IllegalArgumentException();
            result.add((String) names.opt(i));
        }
        return result;
    }

    /** Do not launch another permission request alongside the camera. */
    @PluginMethod
    public void locationGrant(PluginCall call) {
        Context context = getContext();
        int granted = android.content.pm.PackageManager.PERMISSION_GRANTED;
        JSObject result = new JSObject();
        result.put("granted", context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == granted
                || context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == granted);
        call.resolve(result);
    }

    @PluginMethod
    public void writeKeptFile(PluginCall call) {
        try {
            models().write(call.getString("name"), call.getString("data"), call.getInt("index"), call.getBoolean("last"));
            call.resolve();
        } catch (IllegalArgumentException | IOException | SecurityException failure) {
            call.reject("The model could not be written.");
        }
    }

    @PluginMethod
    public void listKeptFiles(PluginCall call) {
        try {
            SimpleDateFormat utc = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            utc.setTimeZone(TimeZone.getTimeZone("UTC"));
            JSONArray files = new JSONArray();
            for (File file : models().list()) {
                JSObject item = new JSObject();
                item.put("name", file.getName());
                item.put("bytes", file.length());
                item.put("createdAt", utc.format(new Date(file.lastModified())));
                files.put(item);
            }
            JSObject result = new JSObject();
            result.put("files", files);
            call.resolve(result);
        } catch (IOException | SecurityException failure) {
            call.reject("The models could not be listed.");
        }
    }

    @PluginMethod
    public void deleteKeptFiles(PluginCall call) {
        try {
            models().delete(modelNames(call));
            call.resolve();
        } catch (IllegalArgumentException | IOException | SecurityException failure) {
            call.reject("The model could not be deleted.");
        }
    }

    @PluginMethod
    public void shareKeptFiles(PluginCall call) {
        try {
            Context context = getContext();
            ArrayList<Uri> uris = new ArrayList<>();
            for (File file : models().existing(modelNames(call))) {
                uris.add(FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file));
            }
            if (uris.isEmpty()) {
                call.reject("No such model.");
                return;
            }
            Intent send = new Intent();
            if (uris.size() == 1) {
                send.setAction(Intent.ACTION_SEND).setType("model/gltf-binary");
                send.putExtra(Intent.EXTRA_STREAM, uris.get(0));
            } else {
                send.setAction(Intent.ACTION_SEND_MULTIPLE).setType("*/*");
                send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
            }
            ClipData clip = ClipData.newRawUri("Model", uris.get(0));
            for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
            send.setClipData(clip);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().startActivity(Intent.createChooser(send, "Share model"));
                    call.resolve();
                } catch (ActivityNotFoundException | SecurityException failure) {
                    call.reject("The share sheet could not open.");
                }
            });
        } catch (IllegalArgumentException | IOException | SecurityException failure) {
            call.reject("The model could not be shared.");
        }
    }

    // ── Lifecycle ────────────────────────────────────────────────────────────

    /** The activity is leaving the front: stop the GL loop, release the camera, and say so to the web layer. */
    @Override
    protected void handleOnPause() {
        pauseAR();
    }

    /**
     * The activity is back in front: the GL loop runs again, and the next frame resumes the session. A start() that sent
     * the person to Google Play for ARCore is finished here: ARCore's documentation says the next requestInstall() after
     * INSTALL_REQUESTED either returns INSTALLED or throws.
     */
    @Override
    protected void handleOnResume() {
        resumeAR();
        PluginCall waiting = installCall;
        if (waiting != null) {
            installCall = null;
            askToInstall(waiting, false);
        }
    }

    /** The activity is being destroyed: the AR session is released for good, and a start() still waiting for ARCore is answered. */
    @Override
    protected void handleOnDestroy() {
        rejectWaitingInstall("The app closed before ARCore finished installing.");
        releaseAR();
    }

    /**
     * Capacitor calls this, with no call, when the WebView starts to load another page (a link, a reload): Bridge.reset(),
     * from BridgeWebViewClient.onPageStarted, drops the old page's listeners and saved calls. The page's AR session ends here
     * too, as stop() ends it. Nothing else would end it: a page that is going cannot count on its own stop() getting through
     * (src/main.ts asks on pagehide, the last moment it runs), and a session left running holds the camera with no page to
     * show it to. The first page load resets the bridge as well, and finds nothing to end. A navigation to a #fragment is not
     * a page load (WebViewClient.onPageStarted), so it ends nothing. The page's own removeAllListeners() call is the other
     * method, Capacitor's, and ends nothing: only the iOS plugin ends its session on that one.
     */
    @Override
    public void removeAllListeners() {
        super.removeAllListeners();
        // Before the release, so a start() still on its way to the UI thread finds the page gone and starts nothing.
        pageGeneration++;
        // onPageStarted runs on the UI thread, where runOnUiThread runs this at once; anywhere else it is queued there.
        getActivity().runOnUiThread(() -> {
            rejectWaitingInstall("The page that started AR has gone.");
            releaseAR();
        });
    }

    /** Parks the GL loop and pauses the session, so the camera is released. Runs on the UI thread. */
    private void pauseAR() {
        activityResumed = false;
        ScanARRenderer current = renderer;
        GLSurfaceView view = glView;
        if (current == null || view == null) {
            return;
        }
        // Returns once the GL thread is parked, so no frame is inside session.update() while the session pauses.
        view.onPause();
        current.pauseSession();
    }

    /** Lets the GL loop run again. The next frame resumes the session. Runs on the UI thread. */
    private void resumeAR() {
        activityResumed = true;
        GLSurfaceView view = glView;
        if (view != null) {
            view.onResume();
        }
    }

    // ── Capabilities ─────────────────────────────────────────────────────────

    @PluginMethod
    public void capabilities(PluginCall call) {
        JSObject result = new JSObject();
        result.put("platform", "android");
        ArCoreApk.Availability availability = ArCoreApk.getInstance().checkAvailability(getContext());
        boolean installed = availability == ArCoreApk.Availability.SUPPORTED_INSTALLED;
        result.put("engine", availability.isSupported() ? "arcore" : "none");
        result.put("supported", installed);
        result.put("depth", installed && sessionSupportsDepth());
        if (!installed) {
            result.put("reason", reasonFor(availability));
        }
        result.put("checking", stillChecking(availability));
        // start() would ask Google Play to install or update ARCore first. `supported` stays false until it is installed.
        result.put("installable", ScanARRules.installStep(availability) == ScanARRules.InstallStep.REQUEST_INSTALL);
        // A running session sends its planes as `planes` events (ScanARRenderer); the iOS plugin sends none and says nothing.
        result.put("planes", true);
        call.resolve(result);
    }

    private boolean sessionSupportsDepth() {
        try {
            Session probe = new Session(getContext());
            boolean depth = probe.isDepthModeSupported(Config.DepthMode.AUTOMATIC);
            probe.close();
            return depth;
        } catch (Exception e) {
            return false;
        }
    }

    private static String reasonFor(ArCoreApk.Availability availability) {
        switch (availability) {
            case UNSUPPORTED_DEVICE_NOT_CAPABLE:
                return "This device does not support ARCore.";
            case SUPPORTED_NOT_INSTALLED:
                return "ARCore is not installed. Install or update Google Play Services for AR.";
            case SUPPORTED_APK_TOO_OLD:
                return "ARCore needs an update. Update Google Play Services for AR.";
            default:
                return "ARCore is still checking this device. Try again in a moment.";
        }
    }

    /** The answers reasonFor() words as "still checking": every state it does not name. */
    private static boolean stillChecking(ArCoreApk.Availability availability) {
        switch (availability) {
            case UNSUPPORTED_DEVICE_NOT_CAPABLE:
            case SUPPORTED_NOT_INSTALLED:
            case SUPPORTED_APK_TOO_OLD:
            case SUPPORTED_INSTALLED:
                return false;
            default:
                return true;
        }
    }

    /**
     * Opens this app's page in the phone's settings, where its camera is turned on. The page asks for it once the camera was
     * refused (src/ui/fp/cant-start.ts): Android answers a second refusal for good, without asking again.
     */
    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(intent);
                call.resolve();
            } catch (ActivityNotFoundException e) {
                call.reject("This phone has no settings page for the app.");
            }
        });
    }

    // ── Session ──────────────────────────────────────────────────────────────

    @PluginMethod
    public void start(PluginCall call) {
        final boolean wantDepth = Boolean.TRUE.equals(call.getBoolean("depth", false));
        final int hitGrid = ScanARRules.clampHitGrid(call.getInt("hitGrid", ScanARRules.DEFAULT_HIT_GRID));
        final int generation = pageGeneration;
        getActivity().runOnUiThread(() -> startOnUiThread(call, wantDepth, hitGrid, generation));
    }

    /**
     * start() on the UI thread, where begin(), stop() and the lifecycle hooks run too, so a start never races a stop. A page
     * reset between start() and this (`generation` is the count start() read) has released AR already, for a page that has
     * gone: nothing is started for it.
     */
    private void startOnUiThread(PluginCall call, boolean wantDepth, int hitGrid, int generation) {
        if (generation != pageGeneration) {
            call.reject("The page that started AR has gone.");
            return;
        }
        ScanARRenderer current = renderer;
        int runningGrid = current != null ? current.hitGrid() : hitGrid;
        switch (ScanARRules.startPlan(current != null, depthRequested, runningGrid, wantDepth, hitGrid)) {
            case REUSE:
                call.resolve(startResult());
                return;
            case REUSE_WITH_NEW_GRID:
                current.setHitGrid(hitGrid);
                call.resolve(startResult());
                return;
            case RESTART:
                // Depth is part of the ARCore config, so the running session cannot take the new setting: it stops, and one
                // with the options asked for starts.
                releaseAR();
                break;
            case START:
                break;
        }
        if (installCall != null) {
            call.reject("AR is waiting for ARCore to finish installing. Start again once it has.", "INSTALL_PENDING");
            return;
        }
        ArCoreApk.Availability availability = ArCoreApk.getInstance().checkAvailability(getContext());
        switch (ScanARRules.installStep(availability)) {
            case READY:
                openWithCamera(call);
                return;
            case REQUEST_INSTALL:
                askToInstall(call, true);
                return;
            case CHECKING:
            case UNSUPPORTED:
            default:
                call.reject(reasonFor(availability));
        }
    }

    /**
     * Asks Google Play to install or update ARCore (ARCore's own install flow). `userRequestedInstall` is true for the
     * page's start() and false for the ask again in handleOnResume(), as ARCore's documentation has it. The call is finished
     * here, or kept for handleOnResume() while Google Play has the screen. Runs on the UI thread.
     */
    private void askToInstall(PluginCall call, boolean userRequestedInstall) {
        ArCoreApk.InstallStatus status;
        try {
            status = ArCoreApk.getInstance().requestInstall(getActivity(), userRequestedInstall);
        } catch (UnavailableUserDeclinedInstallationException e) {
            call.reject("ARCore was not installed, so AR cannot start. Install Google Play Services for AR to scan with ARCore.", "INSTALL_DECLINED");
            return;
        } catch (UnavailableException e) {
            call.reject("ARCore could not be installed: " + e.getMessage(), "INSTALL_FAILED");
            return;
        } catch (RuntimeException e) {
            call.reject("ARCore could not be installed: " + e.getMessage(), "INSTALL_FAILED");
            return;
        }
        if (status == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
            // Google Play takes the screen and this activity pauses; handleOnResume() asks again and finishes the call.
            installCall = call;
            return;
        }
        openWithCamera(call);
    }

    /** Rejects the start() that is waiting for ARCore to install, if there is one. Runs on the UI thread. */
    private void rejectWaitingInstall(String message) {
        PluginCall waiting = installCall;
        installCall = null;
        if (waiting != null) {
            waiting.reject(message, "INSTALL_INTERRUPTED");
        }
    }

    /** ARCore is installed: asks for the camera if the app does not hold it yet, then opens the session. */
    private void openWithCamera(PluginCall call) {
        if (getPermissionState(CAMERA_ALIAS) != PermissionState.GRANTED) {
            requestPermissionForAlias(CAMERA_ALIAS, call, "cameraPermissionCallback");
            return;
        }
        begin(call);
    }

    @PermissionCallback
    private void cameraPermissionCallback(PluginCall call) {
        // No call: the page that asked has gone while the prompt was up, and the bridge's reset dropped its call
        // (removeAllListeners). Nothing is started for it.
        if (call == null) {
            return;
        }
        if (getPermissionState(CAMERA_ALIAS) == PermissionState.GRANTED) {
            begin(call);
        } else {
            call.reject("Camera permission was not granted, so AR cannot start.");
        }
    }

    private void begin(PluginCall call) {
        final boolean wantDepth = Boolean.TRUE.equals(call.getBoolean("depth", false));
        final int hitGrid = ScanARRules.clampHitGrid(call.getInt("hitGrid", ScanARRules.DEFAULT_HIT_GRID));
        getActivity().runOnUiThread(() -> {
            if (renderer != null) {
                // A start that raced this one through the permission prompt already opened a session.
                call.resolve(startResult());
                return;
            }
            try {
                Session created = new Session(getContext());
                if (wantDepth && !created.isDepthModeSupported(Config.DepthMode.AUTOMATIC)) {
                    // Refused, as iOS refuses depth without LiDAR, rather than started without it.
                    created.close();
                    call.reject("This device has no ARCore depth support, so depth capture is unavailable.");
                    return;
                }
                chooseHighestResCameraConfig(created);
                Config config = new Config(created);
                config.setFocusMode(Config.FocusMode.AUTO);
                config.setUpdateMode(Config.UpdateMode.LATEST_CAMERA_IMAGE);
                config.setPlaneFindingMode(Config.PlaneFindingMode.HORIZONTAL_AND_VERTICAL);
                if (wantDepth) {
                    config.setDepthMode(Config.DepthMode.AUTOMATIC);
                }
                created.configure(config);
                depthRequested = wantDepth;

                CameraConfig cameraConfig = created.getCameraConfig();
                cameraImage = cameraConfig.getImageSize();
                cameraId = cameraConfig.getCameraId();

                WebView web = getBridge().getWebView();
                fitCamera(web);

                GLSurfaceView view = new GLSurfaceView(getContext());
                view.setEGLContextClientVersion(2);
                view.setPreserveEGLContextOnPause(true);
                renderer = new ScanARRenderer(this, view, created, wantDepth, hitGrid);
                view.setRenderer(renderer);
                // Only after setRenderer, which makes the GL thread. Called before it, setRenderMode throws, the start fails
                // and the app falls back to the web runtime.
                view.setRenderMode(GLSurfaceView.RENDERMODE_CONTINUOUSLY);
                // Layout can offset either sibling (padding or RTL). The reported rect is web-local.
                view.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
                    int[] fitted = cameraRect;
                    if (fitted == null) return;
                    v.setX(web.getX() + fitted[0]);
                    v.setY(web.getY() + fitted[1]);
                });
                ViewGroup parent = (ViewGroup) web.getParent();
                parent.addView(view, 0, new ViewGroup.LayoutParams(cameraRect[2], cameraRect[3]));
                // The GL loop runs only while the activity is in front. resumeAR() and pauseAR() keep it so.
                if (activityResumed) {
                    view.onResume();
                } else {
                    view.onPause();
                }

                // Let the camera show through the WebView while AR runs.
                savedWebView = web;
                savedWebBackground = web.getBackground();
                web.setBackgroundColor(Color.TRANSPARENT);
                web.addOnLayoutChangeListener(webLayout);

                glView = view;
                session = created;
                call.resolve(startResult());
            } catch (UnavailableException e) {
                call.reject("ARCore could not create a session: " + e.getMessage());
            } catch (Exception e) {
                call.reject("AR could not start: " + e.getMessage());
            }
        });
    }

    /** Works out where the whole camera image goes in the WebView, with the display turned as it is now. */
    private void fitCamera(WebView web) {
        DisplayMetrics metrics = getContext().getResources().getDisplayMetrics();
        int webWidth = web.getWidth() > 0 ? web.getWidth() : metrics.widthPixels;
        int webHeight = web.getHeight() > 0 ? web.getHeight() : metrics.heightPixels;
        Display display = web.getDisplay();
        cameraTurn = ScanARRules.imageTurn(sensorOrientation(), display != null ? display.getRotation() : Surface.ROTATION_0);
        cameraAspect = ScanARRules.displayAspect(cameraImage.getWidth(), cameraImage.getHeight(), cameraTurn);
        Insets safe = webInsets(web, webWidth, webHeight);
        cameraRect = ScanARRules.cameraRect(webWidth, webHeight, cameraAspect, metrics.density,
            safe.left, safe.top, safe.right, safe.bottom);
    }

    /**
     * The display was turned (the GL thread sees that), or the WebView has another size, as after a turn, a fold or in split
     * screen. Posted, because the WebView is still in its layout when it says so.
     */
    void refitLater() {
        mainHandler.post(this::refitCamera);
    }

    /**
     * Fits the camera view again and tells the page where it is now. After half a turn that is often the same place. The page
     * is told all the same: the last pose and hits it has are for the display as it was. The on-screen keyboard shortens the
     * WebView too, but only for a while: the picture stays where it is then. A keyboard that floats, or that is over another
     * app, takes no room here.
     * Runs on the UI thread.
     */
    private void refitCamera() {
        GLSurfaceView view = glView;
        WebView web = savedWebView;
        if (view == null || web == null) return;
        WindowInsetsCompat window = ViewCompat.getRootWindowInsets(web);
        if (window != null && window.getInsets(WindowInsetsCompat.Type.ime()).bottom > 0) return;
        int[] before = cameraRect;
        int turnBefore = cameraTurn;
        fitCamera(web);
        if (Arrays.equals(before, cameraRect) && turnBefore == cameraTurn) return;
        ViewGroup.LayoutParams size = view.getLayoutParams();
        size.width = cameraRect[2];
        size.height = cameraRect[3];
        view.setLayoutParams(size);
        emit("viewport", startResult());
    }

    /** The rect is sent in CSS pixels. The WebView maps one CSS pixel to one density-independent pixel. */
    private JSObject startResult() {
        // A second start can arrive before the surface's first layout.
        int[] fitted = cameraRect;
        if (fitted == null) return new JSObject();
        float density = getContext().getResources().getDisplayMetrics().density;
        JSObject rect = new JSObject();
        rect.put("x", fitted[0] / density);
        rect.put("y", fitted[1] / density);
        rect.put("width", fitted[2] / density);
        rect.put("height", fitted[3] / density);
        JSObject result = new JSObject();
        result.put("rect", rect);
        result.put("cameraAspect", cameraAspect);
        return result;
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            rejectWaitingInstall("AR was stopped before ARCore finished installing.");
            releaseAR();
            call.resolve();
        });
    }

    /** Stops the AR session and gives the WebView its background back. Runs on the UI thread. */
    private void releaseAR() {
        GLSurfaceView view = glView;
        ScanARRenderer current = renderer;
        Session currentSession = session;
        glView = null;
        cameraRect = null;
        renderer = null;
        session = null;
        sessionOrigin = null;
        if (view != null) {
            view.onPause();   // parks the GL thread before the session is paused
            ViewGroup parent = (ViewGroup) view.getParent();
            if (parent != null) {
                parent.removeView(view);
            }
        }
        if (current != null) {
            current.pauseSession();
        }
        if (currentSession != null) {
            currentSession.close();
        }
        if (savedWebView != null) {
            savedWebView.removeOnLayoutChangeListener(webLayout);
            savedWebView.setBackground(savedWebBackground);
            savedWebView = null;
            savedWebBackground = null;
        }
    }

    // ── Frames, hits ─────────────────────────────────────────────────────────

    @PluginMethod
    public void captureFrame(PluginCall call) {
        final int page = pageGeneration;
        final ScanARRenderer current = renderer;
        if (current == null) {
            call.reject("AR is not running yet. Call start() and wait for tracking.");
            return;
        }
        final int run = current.captureGeneration();
        mainHandler.post(() -> {
            if (!acceptCapture(call, current, page, run)) return;
            current.capture(call.getBoolean("depth", false), (result, error) -> mainHandler.post(() -> {
                if (!acceptCapture(call, current, page, run)) return;
                if (error != null) {
                    call.reject(error);
                } else {
                    call.resolve(result);
                }
            }));
        });
    }

    /** The UI thread also owns page reset, pause and renderer teardown. An abandoned page has
     * no listener left for either success or failure. A live page still gets an error. */
    private boolean acceptCapture(PluginCall call, ScanARRenderer current, int page, int run) {
        if (page != pageGeneration) return false;
        if (renderer != current || current.captureGeneration() != run || !activityResumed) {
            call.reject("The scan paused while capturing the frame.");
            return false;
        }
        return true;
    }

    @PluginMethod
    public void hitTest(PluginCall call) {
        ScanARRenderer current = renderer;
        if (current == null) {
            JSObject miss = new JSObject();
            miss.put("hit", false);
            call.resolve(miss);
            return;
        }
        double x = call.getDouble("x", 0.5);
        double y = call.getDouble("y", 0.5);
        current.hitAt(x, y, (result, error) -> call.resolve(result != null ? result : missing()));
    }

    private static JSObject missing() {
        JSObject miss = new JSObject();
        miss.put("hit", false);
        return miss;
    }

    // ── Origin anchor ────────────────────────────────────────────────────────

    /**
     * Places the origin on the first feature point or plane under (x, y), a point of the overlay rect
     * in 0..1, and saves the record on the device. Resolves { anchor }, the origin this session has
     * just placed. Rejects when no surface is under the point.
     */
    @PluginMethod
    public void setOriginAnchor(PluginCall call) {
        ScanARRenderer current = renderer;
        if (current == null) {
            call.reject("AR is not running yet. Call start() and wait for tracking.");
            return;
        }
        Double x = call.getDouble("x");
        Double y = call.getDouble("y");
        if (x == null || y == null) {
            call.reject("setOriginAnchor needs x and y, each from 0 to 1 across the camera rect.");
            return;
        }
        Double heading = call.getDouble("heading");
        current.placeOrigin(x, y, (position, rotation, error) -> {
            if (error != null) {
                call.reject(error);
                return;
            }
            OriginAnchorStore.Record record;
            try {
                record = new OriginAnchorStore.Record(position, rotation, heading);
                OriginAnchorStore.write(originFile(), record);
            } catch (IOException | RuntimeException e) {
                call.reject("The origin could not be saved: " + e.getMessage());
                return;
            }
            sessionOrigin = record;
            call.resolve(anchorReply(anchorJson(record, null)));
        });
    }

    /**
     * The origin this AR session placed, as { anchor }, or { anchor: null } when this session has placed
     * none. Its position is the anchor's pose as ARCore last refined it. A record saved by an earlier
     * session is not returned: v1 does not restore an origin across sessions.
     */
    @PluginMethod
    public void getOriginAnchor(PluginCall call) {
        OriginAnchorStore.Record placed = sessionOrigin;
        if (placed == null) {
            call.resolve(anchorReply(null));
            return;
        }
        ScanARRenderer current = renderer;
        double[] live = current != null ? current.liveOriginPose() : null;
        call.resolve(anchorReply(anchorJson(placed, live)));
    }

    private File originFile() {
        return new File(getContext().getFilesDir(), OriginAnchorStore.FILE_NAME);
    }

    /** The record as the web layer reads it. When `live` is given, its pose replaces the saved one. */
    private static JSObject anchorJson(OriginAnchorStore.Record record, double[] live) {
        JSObject anchor = new JSObject();
        if (live != null) {
            anchor.put("position", numbers(Arrays.copyOfRange(live, 0, 3)));
            anchor.put("rotation", numbers(Arrays.copyOfRange(live, 3, 7)));
        } else {
            anchor.put("position", numbers(record.position));
            anchor.put("rotation", numbers(record.rotation));
        }
        anchor.put("heading", record.heading != null ? record.heading : JSONObject.NULL);
        return anchor;
    }

    /** { anchor } as the web layer reads it, where anchor is null when there is none. */
    private static JSObject anchorReply(JSObject anchor) {
        JSObject reply = new JSObject();
        reply.put("anchor", anchor != null ? anchor : JSONObject.NULL);
        return reply;
    }

    private static JSONArray numbers(double[] values) {
        JSONArray array = new JSONArray();
        try {
            for (double value : values) {
                array.put(value);
            }
        } catch (org.json.JSONException e) {
            // Unreachable: the record holds only finite numbers.
            throw new IllegalStateException("an origin holds a number JSON cannot carry", e);
        }
        return array;
    }

    // ── Events (called from the GL thread, delivered on the main thread) ─────

    void emit(String eventName, JSObject data) {
        final boolean pose = "pose".equals(eventName);
        final long queuedNs = pose ? SystemClock.elapsedRealtimeNanos() : 0;
        final int page = pageGeneration;
        final ScanARRenderer source = renderer;
        final int run = source != null ? source.captureGeneration() : -1;
        mainHandler.post(() -> {
            if (page != pageGeneration || source != renderer) return;
            if (pose) {
                if (source == null || !activityResumed || run != source.captureGeneration()) return;
                data.put("ageMs", (SystemClock.elapsedRealtimeNanos() - queuedNs) / 1e6);
            }
            notifyListeners(eventName, data);
        });
    }

    void fail(String message) {
        JSObject data = new JSObject();
        data.put("message", message);
        emit("error", data);
    }

    // ── Geometry helpers ─────────────────────────────────────────────────────

    /** Capacitor may already have padded the window. Reserve only bars overlapping the WebView. */
    private static Insets webInsets(WebView web, int width, int height) {
        WindowInsetsCompat window = ViewCompat.getRootWindowInsets(web);
        if (window == null) return Insets.NONE;
        Insets bars = window.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
        View root = web.getRootView();
        int[] position = new int[2];
        web.getLocationInWindow(position);
        return Insets.of(
            Math.max(0, bars.left - position[0]),
            Math.max(0, bars.top - position[1]),
            Math.max(0, bars.right - (root.getWidth() - position[0] - width)),
            Math.max(0, bars.bottom - (root.getHeight() - position[1] - height)));
    }

    private static void chooseHighestResCameraConfig(Session session) {
        CameraConfigFilter filter = new CameraConfigFilter(session)
            .setTargetFps(EnumSet.of(CameraConfig.TargetFps.TARGET_FPS_30))
            .setFacingDirection(CameraConfig.FacingDirection.BACK);
        List<CameraConfig> configs = session.getSupportedCameraConfigs(filter);
        if (configs == null || configs.isEmpty()) {
            configs = session.getSupportedCameraConfigs(
                new CameraConfigFilter(session).setFacingDirection(CameraConfig.FacingDirection.BACK));
        }
        if (configs == null || configs.isEmpty()) {
            return;
        }
        int[] widths = new int[configs.size()];
        int[] heights = new int[configs.size()];
        for (int i = 0; i < configs.size(); i++) {
            Size size = configs.get(i).getImageSize();
            widths[i] = size.getWidth();
            heights[i] = size.getHeight();
        }
        int best = ScanARRules.selectBestCameraConfigIndex(widths, heights, ScanARRules.MAX_CAMERA_IMAGE_LONG_EDGE);
        if (best >= 0) {
            session.setCameraConfig(configs.get(best));
        }
    }

    /** Asked again whenever the display changes: a foldable may give its camera another orientation once it is folded or opened. */
    int sensorOrientation() {
        try {
            CameraManager manager = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
            CameraCharacteristics characteristics = manager.getCameraCharacteristics(cameraId);
            Integer orientation = characteristics.get(CameraCharacteristics.SENSOR_ORIENTATION);
            return orientation != null ? orientation : 90;
        } catch (Exception e) {
            return 90;
        }
    }

}
