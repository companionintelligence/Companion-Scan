package com.companionintelligence.scan;

import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.media.Image;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.opengl.GLSurfaceView;
import android.os.SystemClock;
import android.util.Base64;
import android.view.Display;

import com.getcapacitor.JSObject;
import com.google.ar.core.Anchor;
import com.google.ar.core.Camera;
import com.google.ar.core.CameraIntrinsics;
import com.google.ar.core.Coordinates2d;
import com.google.ar.core.Frame;
import com.google.ar.core.HitResult;
import com.google.ar.core.Plane;
import com.google.ar.core.Point;
import com.google.ar.core.PointCloud;
import com.google.ar.core.Pose;
import com.google.ar.core.Session;
import com.google.ar.core.TrackingState;
import com.google.ar.core.exceptions.CameraNotAvailableException;
import com.google.ar.core.exceptions.NotYetAvailableException;

import org.json.JSONArray;
import org.json.JSONException;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.Semaphore;

import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

/**
 * The GL side of the ScanAR plugin. It owns the frame loop: session.update() runs here, the camera
 * image is drawn full-bleed behind the WebView, and pose, points, hit samples and planes are sent as
 * events. Captures and hit tests are queued onto this thread with GLSurfaceView.queueEvent(), so they
 * see the same frame the loop last produced and never race session.update().
 *
 * Planes (the `planes` event, src/ar/native-bridge.ts NativePlanesEvent): every plane ARCore tracks and
 * no other plane has taken over, with an id that stays for the plane's life in the session, its type,
 * its centre pose and its outline in its own x, z. Sent at most once a second, and only after a frame
 * reported a plane change or tracking recovery (ScanARPlanes). A plane taken over by another is named once in
 * `subsumed`, so the web side drops it; one that is only paused is left out, and the web side keeps it.
 */
class ScanARRenderer implements GLSurfaceView.Renderer {

    interface Callback {
        void done(JSObject result, String error);
    }

    /** A placed origin: its position (x, y, z) and rotation (x, y, z, w), or an error. */
    interface OriginCallback {
        void done(double[] position, double[] rotation, String error);
    }

    private static final float NEAR_M = 0.01f;
    private static final float FAR_M = 100f;
    private static final long POINTS_INTERVAL_MS = 200;
    private static final long HITS_INTERVAL_MS = 500;
    private static final int POINTS_PER_EVENT = 1500;
    private static final int JPEG_QUALITY = 85;

    private static final String VERTEX_SHADER =
        "attribute vec4 a_Position;\n" +
        "attribute vec2 a_TexCoord;\n" +
        "varying vec2 v_TexCoord;\n" +
        "void main() {\n" +
        "  gl_Position = a_Position;\n" +
        "  v_TexCoord = a_TexCoord;\n" +
        "}\n";

    private static final String FRAGMENT_SHADER =
        "#extension GL_OES_EGL_image_external : require\n" +
        "precision mediump float;\n" +
        "uniform samplerExternalOES u_Texture;\n" +
        "varying vec2 v_TexCoord;\n" +
        "void main() {\n" +
        "  gl_FragColor = texture2D(u_Texture, v_TexCoord);\n" +
        "}\n";

    /** Full-screen quad as a triangle strip, in normalised device coordinates. */
    private static final float[] QUAD_COORDS = { -1f, -1f, +1f, -1f, -1f, +1f, +1f, +1f };

    private final ScanARPlugin plugin;
    private final GLSurfaceView view;
    private final Session session;
    private final boolean depthEnabled;
    /** Samples per side of the hits grid. start() may change it on a running session, from the UI thread. */
    private volatile int hitGrid;
    // The view's size in pixels, the display's rotation (Surface.ROTATION_0 to 270, which are 0 to 3) and the sensor's orientation
    // that the last frame was taken with. Touched on the GL thread only.
    private int viewWidth;
    private int viewHeight;
    private int displayRotation;
    private int sensorOrientation;
    private boolean viewResized;

    private int textureId = -1;
    private int program;
    private int positionAttribute;
    private int texCoordAttribute;
    private final FloatBuffer quadVertices;
    private final float[] quadTexCoordsTransformed = new float[8];
    private volatile boolean sessionResumed;
    private Frame lastFrame;
    /** Whether this session has tracked once: until it has, a pause with no reason is the session starting (ScanARRules.trackingName). */
    private boolean everTracked;
    private TrackingState lastTrackingState;
    private String lastTrackingName = "";
    private long lastPoseNs;
    private volatile int captureGeneration;
    // One encode at a time, plus at most one waiting snapshot if the page retries a timeout.
    private static final Semaphore ENCODE_SLOTS = new Semaphore(2);
    private static final ThreadPoolExecutor ENCODER = new ThreadPoolExecutor(
        1, 1, 10, TimeUnit.SECONDS, new ArrayBlockingQueue<>(1), task -> new Thread(task, "ScanAR-encode"));
    static {
        ENCODER.allowCoreThreadTimeOut(true);
    }
    private long lastPointsMs;
    private long lastHitsMs;
    /** The origin anchor. Touched on the GL thread only, and detached when a new origin replaces it. */
    private Anchor origin;
    /** The origin's pose as ARCore last refined it, as x, y, z, qx, qy, qz, qw. Read from other threads. */
    private volatile double[] originPose;
    /** True while a camera failure is being reported, so it is reported once rather than on every frame. */
    private boolean cameraFailureReported;
    /** The id each plane is sent with. Touched on the GL thread only; a new session has a new renderer. */
    private final Map<Plane, String> planeIds = new HashMap<>();
    /** Planes already named in `subsumed`, so each is named once. */
    private final Set<Plane> subsumedSent = new HashSet<>();
    private int nextPlaneId = 1;
    /** Plane change or tracking recovery since the last planes event. */
    private boolean planesDirty;
    private long lastPlanesMs;

    ScanARRenderer(ScanARPlugin plugin, GLSurfaceView view, Session session, boolean depthEnabled, int hitGrid) {
        this.plugin = plugin;
        this.view = view;
        this.session = session;
        this.depthEnabled = depthEnabled;
        this.hitGrid = ScanARRules.clampHitGrid(hitGrid);
        this.quadVertices = ByteBuffer.allocateDirect(QUAD_COORDS.length * 4)
            .order(ByteOrder.nativeOrder()).asFloatBuffer();
        this.quadVertices.put(QUAD_COORDS).position(0);
    }

    // ── GLSurfaceView.Renderer ───────────────────────────────────────────────

    @Override
    public void onSurfaceCreated(GL10 unused, EGLConfig config) {
        int[] textures = new int[1];
        GLES20.glGenTextures(1, textures, 0);
        textureId = textures[0];
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        session.setCameraTextureName(textureId);
        program = buildProgram(VERTEX_SHADER, FRAGMENT_SHADER);
        positionAttribute = GLES20.glGetAttribLocation(program, "a_Position");
        texCoordAttribute = GLES20.glGetAttribLocation(program, "a_TexCoord");
        GLES20.glClearColor(0f, 0f, 0f, 0f);
    }

    @Override
    public void onSurfaceChanged(GL10 unused, int width, int height) {
        GLES20.glViewport(0, 0, width, height);
        viewWidth = width;
        viewHeight = height;
        viewResized = true;
    }

    /**
     * Tells ARCore the view's size and how the display is turned, before the frame that is drawn with them. The picture, the
     * display-oriented pose, the projection and the hit tests all follow that. Read for every frame: half a turn of the device
     * changes the rotation alone, and no surface change reports it.
     */
    private void followDisplay() {
        Display display = view.getDisplay();
        int rotation = display != null ? display.getRotation() : displayRotation;
        if (!viewResized && rotation == displayRotation) {
            return;
        }
        if (rotation != displayRotation) {
            plugin.refitLater();
        }
        viewResized = false;
        displayRotation = rotation;
        sensorOrientation = plugin.sensorOrientation();
        session.setDisplayGeometry(rotation, viewWidth, viewHeight);
    }

    @Override
    public void onDrawFrame(GL10 unused) {
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT | GLES20.GL_DEPTH_BUFFER_BIT);
        if (!sessionResumed) {
            try {
                session.resume();
                sessionResumed = true;
                cameraFailureReported = false;
            } catch (CameraNotAvailableException e) {
                reportCameraFailure("The camera is not available to AR: " + e.getMessage());
                return;
            }
        }
        followDisplay();
        Frame frame;
        try {
            frame = session.update();
        } catch (CameraNotAvailableException e) {
            reportCameraFailure("The camera was lost: " + e.getMessage());
            return;
        }
        cameraFailureReported = false;
        lastFrame = frame;
        drawBackground(frame);

        Camera camera = frame.getCamera();
        TrackingState state = camera.getTrackingState();
        if (state == TrackingState.TRACKING) {
            everTracked = true;
        }
        String name = ScanARRules.trackingName(state, camera.getTrackingFailureReason(), everTracked);
        if (state == TrackingState.TRACKING && state != lastTrackingState) {
            // Tracking can recover into a new epoch over a completely stationary floor.
            planesDirty = true;
        }
        if (state != lastTrackingState || !name.equals(lastTrackingName)) {
            lastTrackingState = state;
            lastTrackingName = name;
            JSObject tracking = new JSObject();
            tracking.put("state", name);
            plugin.emit("tracking", tracking);
        }

        if (origin != null && origin.getTrackingState() == TrackingState.TRACKING) {
            originPose = poseVector(origin.getPose());
        }

        long now = SystemClock.uptimeMillis();
        long timestamp = frame.getTimestamp();
        boolean sentPose = ScanARRules.poseDue(timestamp, lastPoseNs);
        if (sentPose) {
            lastPoseNs = timestamp;
            plugin.emit("pose", poseEvent(frame, camera, name));
        }
        if (!planesDirty && !frame.getUpdatedTrackables(Plane.class).isEmpty()) {
            planesDirty = true;
        }
        // The camera can repeat a frame while tracking recovers. Do not stall GL with
        // stale point reads or a full grid of casts before a fresh tracked pose.
        if (!sentPose || state != TrackingState.TRACKING) {
            return;
        }
        if (now - lastPointsMs >= POINTS_INTERVAL_MS) {
            lastPointsMs = now;
            JSObject points = pointsEvent(frame);
            if (points != null) {
                plugin.emit("points", points);
            }
        }
        if (now - lastHitsMs >= HITS_INTERVAL_MS) {
            lastHitsMs = now;
            plugin.emit("hits", hitsEvent(frame));
        }
        if (sentPose && state == TrackingState.TRACKING && ScanARPlanes.due(planesDirty, now, lastPlanesMs)) {
            lastPlanesMs = now;
            planesDirty = false;
            plugin.emit("planes", planesEvent(frame));
        }
    }

    // ── Lifecycle ────────────────────────────────────────────────────────────

    /**
     * Pauses the ARCore session, which releases the camera, and reports tracking as notAvailable. The
     * caller has already parked the GL loop, so no frame is inside update(). The next resumed frame
     * reports the tracking state again.
     */
    void pauseSession() {
        captureGeneration++;
        if (sessionResumed) {
            session.pause();
            sessionResumed = false;
        }
        lastFrame = null;
        lastTrackingState = TrackingState.STOPPED;
        lastTrackingName = "notAvailable";
        JSObject tracking = new JSObject();
        tracking.put("state", "notAvailable");
        plugin.emit("tracking", tracking);
    }

    /** The origin's pose as ARCore last refined it, as x, y, z, qx, qy, qz, qw, or null when no origin is set. */
    double[] liveOriginPose() {
        return originPose;
    }

    int hitGrid() {
        return hitGrid;
    }

    /** The next hits event samples a grid of this side, kept to 2 to 40. */
    void setHitGrid(int side) {
        hitGrid = ScanARRules.clampHitGrid(side);
    }

    /** Reports a camera failure once, and again only after a frame gets through. */
    private void reportCameraFailure(String message) {
        if (cameraFailureReported) {
            return;
        }
        cameraFailureReported = true;
        plugin.fail(message);
    }

    /** A pose as x, y, z, qx, qy, qz, qw. */
    private static double[] poseVector(Pose pose) {
        return new double[] { pose.tx(), pose.ty(), pose.tz(), pose.qx(), pose.qy(), pose.qz(), pose.qw() };
    }

    // ── Captures and hits (queued onto the GL thread) ────────────────────────

    int captureGeneration() {
        return captureGeneration;
    }

    void capture(boolean wantDepth, Callback callback) {
        view.queueEvent(() -> {
            Frame frame = lastFrame;
            if (frame == null) {
                callback.done(null, "AR has no frame yet. Wait for tracking and try again.");
                return;
            }
            try {
                if (frame.getCamera().getTrackingState() != TrackingState.TRACKING) {
                    callback.done(null, "Tracking lost — hold still, then tap again");
                    return;
                }
                ScanARRules.submitCapture(ENCODER, ENCODE_SLOTS, () -> snapshot(frame, wantDepth, callback));
            } catch (RejectedExecutionException e) {
                callback.done(null, "Capture already pending");
            } catch (NotYetAvailableException e) {
                callback.done(null, "The camera image is not ready yet. Try again in a moment.");
            } catch (Exception e) {
                callback.done(null, "Could not capture the frame: " + e.getMessage());
            }
        });
    }

    void hitAt(double x, double y, Callback callback) {
        view.queueEvent(() -> {
            Frame frame = lastFrame;
            if (frame == null || frame.getCamera().getTrackingState() != TrackingState.TRACKING) {
                callback.done(null, null);
                return;
            }
            callback.done(sample(frame, (float) (x * viewWidth), (float) (y * viewHeight)), null);
        });
    }

    /**
     * Places the origin on the first feature point or plane under the point (x, y) of the overlay rect,
     * with x and y from 0 to 1. Queued onto the GL thread like the captures, so it sees the frame the
     * loop last produced. The previous origin, if there is one, is detached.
     */
    void placeOrigin(double x, double y, OriginCallback callback) {
        view.queueEvent(() -> {
            Frame frame = lastFrame;
            if (frame == null) {
                callback.done(null, null, "AR has no frame yet. Wait for tracking and try again.");
                return;
            }
            HitResult hit = surfaceHit(frame, (float) (x * viewWidth), (float) (y * viewHeight));
            if (hit == null) {
                callback.done(null, null, "No feature point or plane is under that point. Aim at a surface and try again.");
                return;
            }
            Anchor anchor;
            try {
                anchor = hit.createAnchor();
            } catch (Exception e) {
                callback.done(null, null, "ARCore could not anchor that point: " + e.getMessage());
                return;
            }
            Anchor previous = origin;
            origin = anchor;
            if (previous != null) {
                previous.detach();
            }
            double[] pose = poseVector(anchor.getPose());
            originPose = pose;
            callback.done(Arrays.copyOfRange(pose, 0, 3), Arrays.copyOfRange(pose, 3, 7), null);
        });
    }

    private static ScanARRules.PlaneCopy copy(Image.Plane plane) {
        return new ScanARRules.PlaneCopy(plane.getBuffer(), plane.getRowStride(), plane.getPixelStride());
    }

    /** GL owns the frame, pose and camera images. Return a job using only independent copies,
     * so the next session.update() never waits on pixel loops, JPEG compression or Base64. */
    private Runnable snapshot(Frame frame, boolean wantDepth, Callback callback) throws NotYetAvailableException {
        int generation = captureGeneration;
        int imageW, imageH;
        ScanARRules.PlaneCopy y, u, v;
        try (Image image = frame.acquireCameraImage()) {
            imageW = image.getWidth();
            imageH = image.getHeight();
            Image.Plane[] planes = image.getPlanes();
            y = copy(planes[0]);
            u = copy(planes[1]);
            v = copy(planes[2]);
        }
        int turn = ScanARRules.imageTurn(sensorOrientation, displayRotation);
        boolean quarterTurn = ScanARRules.isQuarterTurn(turn);
        int width = quarterTurn ? imageH : imageW;
        int height = quarterTurn ? imageW : imageH;
        Camera camera = frame.getCamera();
        JSObject result = new JSObject();
        result.put("timestamp", frame.getTimestamp() / 1e9);
        result.put("width", width);
        result.put("height", height);
        result.put("sourceWidth", width);
        result.put("sourceHeight", height);
        // The display-oriented pose, the orientation of the projection and of this JPEG (see ScanARPlugin).
        result.put("transform", transformOf(camera.getDisplayOrientedPose()));
        result.put("projection", projectionOf(camera));
        float[] uprightIntrinsics = rotatedImageIntrinsics(camera, imageW, imageH, turn);
        if (uprightIntrinsics != null) {
            JSObject lens = new JSObject();
            lens.put("fx", uprightIntrinsics[0]);
            lens.put("fy", uprightIntrinsics[1]);
            lens.put("cx", uprightIntrinsics[2]);
            lens.put("cy", uprightIntrinsics[3]);
            result.put("intrinsics", lens);
        }
        DepthCopy depth = wantDepth && depthEnabled ? snapshotDepth(frame) : null;
        return () -> {
            if (generation != captureGeneration) {
                callback.done(null, "The scan paused while capturing the frame.");
                return;
            }
            try {
                byte[] nv21 = ScanARRules.toNv21(imageW, imageH, y, u, v);
                byte[] upright = ScanARRules.rotateNv21(nv21, imageW, imageH, turn);
                YuvImage yuv = new YuvImage(upright, ImageFormat.NV21, width, height, null);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                if (!yuv.compressToJpeg(new Rect(0, 0, width, height), JPEG_QUALITY, out)) {
                    throw new IllegalStateException("JPEG compression failed");
                }
                result.put("jpegBase64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                if (depth != null) {
                    result.put("depth", depth.encode(turn));
                }
            } catch (Exception e) {
                callback.done(null, "Could not encode the frame: " + e.getMessage());
                return;
            }
            if (generation != captureGeneration) {
                callback.done(null, "The scan paused while capturing the frame.");
            } else {
                callback.done(result, null);
            }
        };
    }

    private static DepthCopy snapshotDepth(Frame frame) {
        try (Image image = frame.acquireDepthImage16Bits()) {
            return new DepthCopy(image.getWidth(), image.getHeight(), copy(image.getPlanes()[0]));
        } catch (NotYetAvailableException e) {
            return null;
        }
    }

    /** Millimetres become little-endian Float32 metres, turned as the JPEG is, on the encoder thread. */
    private static final class DepthCopy {
        final int width, height;
        final ScanARRules.PlaneCopy data;

        DepthCopy(int width, int height, ScanARRules.PlaneCopy data) {
            this.width = width;
            this.height = height;
            this.data = data;
        }

        JSObject encode(int orientation) {
            float[] rotated = rotateFloats(data.metres(width, height), width, height, orientation);
            boolean turn = ScanARRules.isQuarterTurn(orientation);
            ByteBuffer bytes = ByteBuffer.allocate(rotated.length * 4).order(ByteOrder.LITTLE_ENDIAN);
            bytes.asFloatBuffer().put(rotated);
            JSObject depth = new JSObject();
            depth.put("width", turn ? height : width);
            depth.put("height", turn ? width : height);
            depth.put("metersBase64", Base64.encodeToString(bytes.array(), Base64.NO_WRAP));
            return depth;
        }
    }

    private JSObject poseEvent(Frame frame, Camera camera, String tracking) {
        JSObject event = new JSObject();
        event.put("timestamp", frame.getTimestamp() / 1e9);
        event.put("transform", transformOf(camera.getDisplayOrientedPose()));
        event.put("projection", projectionOf(camera));
        event.put("tracking", tracking);
        // The same however the display turns, so the page can tell a turned display from tracking that slipped.
        event.put("sensorRotation", toJson(camera.getPose().getRotationQuaternion()));
        return event;
    }

    private JSObject pointsEvent(Frame frame) {
        PointCloud cloud = null;
        try {
            cloud = frame.acquirePointCloud();
            FloatBuffer points = cloud.getPoints();
            int count = points.remaining() / 4;
            int step = Math.max(1, count / POINTS_PER_EVENT);
            JSONArray flat = new JSONArray();
            for (int i = 0; i < count; i += step) {
                putNumber(flat, points.get(i * 4));
                putNumber(flat, points.get(i * 4 + 1));
                putNumber(flat, points.get(i * 4 + 2));
            }
            JSObject event = new JSObject();
            event.put("timestamp", frame.getTimestamp() / 1e9);
            event.put("points", flat);
            return event;
        } catch (Exception e) {
            return null;
        } finally {
            if (cloud != null) {
                cloud.release();
            }
        }
    }

    /**
     * Every plane ARCore tracks and no other plane has taken over, and the ids of those taken over since the last event.
     * The centre pose is in the world frame of the pose events; its +Y is the plane's normal, and the outline is in its x, z.
     */
    private JSObject planesEvent(Frame frame) {
        JSONArray planes = new JSONArray();
        JSONArray subsumed = new JSONArray();
        for (Plane plane : session.getAllTrackables(Plane.class)) {
            String id = planeIds.get(plane);
            if (plane.getSubsumedBy() != null) {
                if (id != null && subsumedSent.add(plane)) {
                    subsumed.put(id);
                }
                continue;
            }
            if (plane.getTrackingState() != TrackingState.TRACKING || planes.length() >= ScanARPlanes.MAX_PLANES) {
                continue;
            }
            if (id == null) {
                id = ScanARPlanes.idFor(nextPlaneId++);
                planeIds.put(plane, id);
            }
            FloatBuffer outline = plane.getPolygon().duplicate();
            float[] xz = new float[outline.remaining()];
            outline.get(xz);
            Pose centre = plane.getCenterPose();
            JSONArray position = new JSONArray();
            putNumber(position, centre.tx());
            putNumber(position, centre.ty());
            putNumber(position, centre.tz());
            JSONArray rotation = new JSONArray();
            putNumber(rotation, centre.qx());
            putNumber(rotation, centre.qy());
            putNumber(rotation, centre.qz());
            putNumber(rotation, centre.qw());
            JSObject entry = new JSObject();
            entry.put("id", id);
            entry.put("type", plane.getType().name());
            entry.put("position", position);
            entry.put("rotation", rotation);
            entry.put("polygon", toJson(ScanARPlanes.limitPolygon(xz, ScanARPlanes.MAX_POLYGON_VERTICES)));
            planes.put(entry);
        }
        JSObject event = new JSObject();
        event.put("timestamp", frame.getTimestamp() / 1e9);
        event.put("planes", planes);
        if (subsumed.length() > 0) {
            event.put("subsumed", subsumed);
        }
        return event;
    }

    private JSObject hitsEvent(Frame frame) {
        int side = hitGrid; // read once, so a change from start() never splits one event between two grids
        JSONArray samples = new JSONArray();
        for (int row = 0; row < side; row++) {
            for (int col = 0; col < side; col++) {
                float x = (col + 0.5f) / side * viewWidth;
                float y = (row + 0.5f) / side * viewHeight;
                samples.put(sample(frame, x, y));
            }
        }
        JSObject event = new JSObject();
        event.put("timestamp", frame.getTimestamp() / 1e9);
        event.put("cols", side);
        event.put("rows", side);
        event.put("samples", samples);
        return event;
    }

    /** One hit sample at view pixels (x, y): the nearest feature point or plane, or a miss. */
    private JSObject sample(Frame frame, float x, float y) {
        HitResult hit = surfaceHit(frame, x, y);
        if (hit == null) {
            JSObject miss = new JSObject();
            miss.put("hit", false);
            return miss;
        }
        Pose pose = hit.getHitPose();
        JSObject sample = new JSObject();
        sample.put("hit", true);
        JSONArray position = new JSONArray();
        putNumber(position, pose.tx());
        putNumber(position, pose.ty());
        putNumber(position, pose.tz());
        JSONArray rotation = new JSONArray();
        putNumber(rotation, pose.qx());
        putNumber(rotation, pose.qy());
        putNumber(rotation, pose.qz());
        putNumber(rotation, pose.qw());
        sample.put("position", position);
        sample.put("rotation", rotation);
        sample.put("distance", hit.getDistance());
        return sample;
    }

    /** The first feature point or plane hit at view pixels (x, y), or null when there is none. */
    private HitResult surfaceHit(Frame frame, float x, float y) {
        if (viewWidth <= 0 || viewHeight <= 0) {
            return null;
        }
        List<HitResult> hits = frame.hitTest(x, y);
        for (HitResult hit : hits) {
            if (hit.getTrackable() instanceof Point || hit.getTrackable() instanceof Plane) {
                return hit;
            }
        }
        return null;
    }

    // ── Background ───────────────────────────────────────────────────────────

    private void drawBackground(Frame frame) {
        frame.transformCoordinates2d(
            Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES, QUAD_COORDS,
            Coordinates2d.TEXTURE_NORMALIZED, quadTexCoordsTransformed);
        FloatBuffer texCoords = ByteBuffer.allocateDirect(quadTexCoordsTransformed.length * 4)
            .order(ByteOrder.nativeOrder()).asFloatBuffer();
        texCoords.put(quadTexCoordsTransformed).position(0);

        GLES20.glDisable(GLES20.GL_DEPTH_TEST);
        GLES20.glDepthMask(false);
        GLES20.glUseProgram(program);
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId);
        GLES20.glVertexAttribPointer(positionAttribute, 2, GLES20.GL_FLOAT, false, 0, quadVertices);
        GLES20.glVertexAttribPointer(texCoordAttribute, 2, GLES20.GL_FLOAT, false, 0, texCoords);
        GLES20.glEnableVertexAttribArray(positionAttribute);
        GLES20.glEnableVertexAttribArray(texCoordAttribute);
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        GLES20.glDisableVertexAttribArray(positionAttribute);
        GLES20.glDisableVertexAttribArray(texCoordAttribute);
        GLES20.glDepthMask(true);
        GLES20.glEnable(GLES20.GL_DEPTH_TEST);
    }

    private static int buildProgram(String vertexSource, String fragmentSource) {
        int vertex = compileShader(GLES20.GL_VERTEX_SHADER, vertexSource);
        int fragment = compileShader(GLES20.GL_FRAGMENT_SHADER, fragmentSource);
        int id = GLES20.glCreateProgram();
        GLES20.glAttachShader(id, vertex);
        GLES20.glAttachShader(id, fragment);
        GLES20.glLinkProgram(id);
        int[] status = new int[1];
        GLES20.glGetProgramiv(id, GLES20.GL_LINK_STATUS, status, 0);
        if (status[0] == 0) {
            String log = GLES20.glGetProgramInfoLog(id);
            GLES20.glDeleteProgram(id);
            throw new RuntimeException("camera shader did not link: " + log);
        }
        return id;
    }

    private static int compileShader(int type, String source) {
        int shader = GLES20.glCreateShader(type);
        GLES20.glShaderSource(shader, source);
        GLES20.glCompileShader(shader);
        int[] status = new int[1];
        GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, status, 0);
        if (status[0] == 0) {
            String log = GLES20.glGetShaderInfoLog(shader);
            GLES20.glDeleteShader(shader);
            throw new RuntimeException("camera shader did not compile: " + log);
        }
        return shader;
    }

    // ── Conversions ──────────────────────────────────────────────────────────

    /** Rotates a row-major float grid clockwise by a multiple of 90 degrees. */
    static float[] rotateFloats(float[] src, int w, int h, int degrees) {
        int turns = ((degrees % 360) + 360) % 360 / 90;
        if (turns == 0) {
            return src;
        }
        float[] out = new float[src.length];
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                float value = src[y * w + x];
                switch (turns) {
                    case 1: // 90 clockwise: (x, y) -> (h-1-y, x), output width h
                        out[x * h + (h - 1 - y)] = value;
                        break;
                    case 2: // 180: (x, y) -> (w-1-x, h-1-y)
                        out[(h - 1 - y) * w + (w - 1 - x)] = value;
                        break;
                    default: // 270 clockwise: (x, y) -> (y, w-1-x), output width h
                        out[(w - 1 - x) * h + y] = value;
                        break;
                }
            }
        }
        return out;
    }

    /** Column-major 4×4 of a pose, as the web side reads it. */
    private static JSONArray transformOf(Pose pose) {
        float[] matrix = new float[16];
        pose.toMatrix(matrix, 0);
        return toJson(matrix);
    }

    private static JSONArray projectionOf(Camera camera) {
        float[] matrix = new float[16];
        camera.getProjectionMatrix(matrix, 0, NEAR_M, FAR_M);
        return toJson(matrix);
    }

    private static float[] rotatedImageIntrinsics(Camera camera, int imageW, int imageH, int turn) {
        CameraIntrinsics intrinsics = camera.getImageIntrinsics();
        if (intrinsics == null || imageW <= 0 || imageH <= 0) {
            return null;
        }
        float[] focal = intrinsics.getFocalLength();
        float[] principal = intrinsics.getPrincipalPoint();
        int[] dims = intrinsics.getImageDimensions();
        if (focal == null || principal == null || dims == null
            || focal.length < 2 || principal.length < 2 || dims.length < 2
            || dims[0] <= 0 || dims[1] <= 0 || focal[0] <= 0f || focal[1] <= 0f) {
            return null;
        }
        float sx = (float) imageW / dims[0];
        float sy = (float) imageH / dims[1];
        return ScanARRules.rotateIntrinsics(
            focal[0] * sx, focal[1] * sy, principal[0] * sx, principal[1] * sy, imageW, imageH, turn);
    }

    private static JSONArray toJson(float[] values) {
        JSONArray array = new JSONArray();
        for (float value : values) {
            putNumber(array, value);
        }
        return array;
    }

    /** JSON cannot carry NaN or infinity, so a non-finite number is sent as 0. */
    private static void putNumber(JSONArray array, double value) {
        double safe = Double.isFinite(value) ? value : 0.0;
        try {
            array.put(safe);
        } catch (JSONException e) {
            // Unreachable for a finite double; the array is left as it is.
        }
    }
}
