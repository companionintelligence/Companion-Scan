package com.companionintelligence.scan;

import com.google.ar.core.ArCoreApk;
import com.google.ar.core.TrackingFailureReason;
import com.google.ar.core.TrackingState;

import java.nio.ByteBuffer;
import java.util.concurrent.Callable;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;

/**
 * The ScanAR plugin's rules on Android that need no device: the tracking word a frame is sent with, what start()
 * does about ARCore's availability, and what a start() call does to a session that is already running. Nothing here
 * touches the Android framework or an ARCore session, so the JVM unit tests (app/src/test) run every branch.
 *
 * The iOS plugin (mobile/ios/App/App/ScanARPlugin.swift) keeps the same contract: its describe() sends the same
 * tracking words, and its start() answers the same options the same way.
 */
public final class ScanARRules {
    /** The hit-test grid's side, in samples, when start() names none. Both plugins use 20. */
    public static final int DEFAULT_HIT_GRID = 20;
    /** Target upper bound for CPU camera image long edge when picking ARCore CameraConfig. */
    public static final int MAX_CAMERA_IMAGE_LONG_EDGE = 1920;

    private ScanARRules() {
    }

    /** Fit the whole camera above or beside the controls. All coordinates are WebView pixels.
     * Match ScanCameraDock on iOS, rounding once to the actual surface size. */
    static int[] cameraRect(int width, int height, float aspect, float density,
                            int left, int top, int right, int bottom) {
        boolean portrait = width <= height;
        int trailing = portrait ? right
            : Math.round(Math.min(width * 0.46f, (height < 520 * density ? 292 : 260) * density + right));
        int lower = portrait ? Math.round(Math.min(height * 0.45f, 220 * density + bottom)) : bottom;
        int availableWidth = Math.max(1, width - left - trailing);
        int availableHeight = Math.max(1, height - top - lower);
        float fittedHeight = Math.min(availableHeight, availableWidth / aspect);
        int w = Math.max(1, Math.round(fittedHeight * aspect));
        int h = Math.max(1, Math.round(fittedHeight));
        int x = left + (portrait ? (availableWidth - w) / 2 : 0);
        int y = top + (portrait ? 0 : (availableHeight - h) / 2);
        return new int[] { x, y, w, h };
    }

    /** Pace against camera nanoseconds, including when the GL loop draws the same image twice.
     * Allow up to 1 ms of jitter so slightly early frames at 60 Hz do not halve the pose rate. */
    static boolean poseDue(long timestamp, long previous) {
        return timestamp > previous && (previous == 0 || timestamp - previous >= 1_000_000_000L / 60 - 1_000_000);
    }

    /** Reserve before copying any pixels. A retry while both slots are occupied should cost no
     * camera buffers. Release on snapshot, submission and worker errors as well as success. */
    static void submitCapture(Executor executor, Semaphore slots, Callable<Runnable> snapshot) throws Exception {
        if (!slots.tryAcquire()) throw new RejectedExecutionException("Capture already pending");
        AtomicBoolean released = new AtomicBoolean();
        Runnable release = () -> {
            if (released.compareAndSet(false, true)) slots.release();
        };
        try {
            Runnable encode = snapshot.call();
            executor.execute(() -> {
                try {
                    encode.run();
                } finally {
                    release.run();
                }
            });
        } catch (Exception | Error failure) {
            release.run();
            throw failure;
        }
    }

    /** Detach a plane by a bulk copy before the GL thread releases its ARCore Image. Its buffer
     * can begin at an offset and its final row need not have trailing padding. */
    static final class PlaneCopy {
        private final byte[] bytes;
        private final int rowStride;
        private final int pixelStride;

        PlaneCopy(ByteBuffer buffer, int rowStride, int pixelStride) {
            this.rowStride = rowStride;
            this.pixelStride = pixelStride;
            bytes = new byte[buffer.remaining()];
            buffer.duplicate().get(bytes);
        }

        void copyInto(byte[] dst, int offset, int step, int width, int height) {
            for (int y = 0; y < height; y++) {
                int row = y * rowStride;
                if (step == 1 && pixelStride == 1) {
                    System.arraycopy(bytes, row, dst, offset, width);
                    offset += width;
                } else {
                    for (int x = 0; x < width; x++) {
                        dst[offset] = bytes[row + x * pixelStride];
                        offset += step;
                    }
                }
            }
        }

        float[] metres(int width, int height) {
            float[] result = new float[width * height];
            for (int row = 0; row < height; row++) {
                for (int col = 0; col < width; col++) {
                    int index = row * rowStride + col * pixelStride;
                    int mm = (bytes[index] & 0xff) | ((bytes[index + 1] & 0xff) << 8);
                    result[row * width + col] = mm * 0.001f;
                }
            }
            return result;
        }
    }

    /** YUV_420_888 planes to NV21 on the encoder thread. */
    static byte[] toNv21(int width, int height, PlaneCopy y, PlaneCopy u, PlaneCopy v) {
        int pixels = width * height;
        byte[] out = new byte[pixels + pixels / 2];
        y.copyInto(out, 0, 1, width, height);
        v.copyInto(out, pixels, 2, width / 2, height / 2);
        u.copyInto(out, pixels + 1, 2, width / 2, height / 2);
        return out;
    }

    /**
     * The tracking word for a frame, in the words both plugins send (src/ar/native-codec.ts reads them):
     * normal, notAvailable, limited, limited.initializing, limited.excessiveMotion and limited.insufficientFeatures.
     *
     * - ARCore's INSUFFICIENT_LIGHT is sent as limited.insufficientFeatures, the reason ARKit gives for a scene too
     *   dark or too plain to track.
     * - CAMERA_UNAVAILABLE (another app has the camera) is sent as notAvailable, as the iOS plugin reports an ARKit
     *   interruption.
     * - A pause with no reason is the start of a session, so it reads as initializing until the session has tracked
     *   once ({@code everTracked}). After that it is a loss without a stated cause, sent as plain limited: the session
     *   is not starting over.
     * - BAD_STATE, and a reason this build does not know, are plain limited, as iOS sends a reason it does not know.
     *
     * ARCore has no relocalization state, so limited.relocalizing, which ARKit alone sends, is never sent here.
     */
    public static String trackingName(TrackingState state, TrackingFailureReason reason, boolean everTracked) {
        switch (state) {
            case TRACKING:
                return "normal";
            case STOPPED:
                return "notAvailable";
            case PAUSED:
                if (reason == TrackingFailureReason.EXCESSIVE_MOTION) {
                    return "limited.excessiveMotion";
                }
                if (reason == TrackingFailureReason.INSUFFICIENT_FEATURES || reason == TrackingFailureReason.INSUFFICIENT_LIGHT) {
                    return "limited.insufficientFeatures";
                }
                if (reason == TrackingFailureReason.CAMERA_UNAVAILABLE) {
                    return "notAvailable";
                }
                if (reason == TrackingFailureReason.NONE && !everTracked) {
                    return "limited.initializing";
                }
                return "limited";
            default:
                return "limited";
        }
    }

    /** What start() does about ARCore before it opens a session. */
    public enum InstallStep {
        /** ARCore is installed: open the session. */
        READY,
        /** ARCore can run here but is missing or too old: ask Google Play to install or update it, then open the session. */
        REQUEST_INSTALL,
        /** ARCore is still finding out what this device can do: the answer is not final, so the caller asks again. */
        CHECKING,
        /** ARCore could not find out: it failed, or got no answer in time. Waiting does not change that (#961). */
        CHECK_FAILED,
        /** This device cannot run ARCore. */
        UNSUPPORTED,
    }

    /**
     * ARCore's availability, asked once more when the first answer is UNKNOWN. ARCore forgets an unknown answer once it
     * has given it, so a second call tells a check that fails every time (the same answer at once, #961) from one that
     * failed this time and now answers, or is CHECKING again.
     */
    public static ArCoreApk.Availability availability(Supplier<ArCoreApk.Availability> check) {
        ArCoreApk.Availability first = check.get();
        return installStep(first) == InstallStep.CHECK_FAILED ? check.get() : first;
    }

    /** The step for an ARCore availability. Every state that is not named is one ARCore is still working out. */
    public static InstallStep installStep(ArCoreApk.Availability availability) {
        switch (availability) {
            case SUPPORTED_INSTALLED:
                return InstallStep.READY;
            case SUPPORTED_NOT_INSTALLED:
            case SUPPORTED_APK_TOO_OLD:
                return InstallStep.REQUEST_INSTALL;
            case UNSUPPORTED_DEVICE_NOT_CAPABLE:
                return InstallStep.UNSUPPORTED;
            case UNKNOWN_ERROR:
            case UNKNOWN_TIMED_OUT:
                return InstallStep.CHECK_FAILED;
            default:
                return InstallStep.CHECKING;
        }
    }

    /** Why ARCore is not ready, in words: what capabilities() reports and start() rejects with. */
    public static String reasonFor(ArCoreApk.Availability availability) {
        switch (availability) {
            case UNSUPPORTED_DEVICE_NOT_CAPABLE:
                return "This device does not support ARCore.";
            case SUPPORTED_NOT_INSTALLED:
                return "ARCore is not installed. Install or update Google Play Services for AR.";
            case SUPPORTED_APK_TOO_OLD:
                return "ARCore needs an update. Update Google Play Services for AR.";
            case UNKNOWN_ERROR:
            case UNKNOWN_TIMED_OUT:
                return "ARCore couldn't check this device. Install or update Google Play Services for AR.";
            default:
                return "ARCore is still checking this device. Try again in a moment.";
        }
    }

    /** What a start() call does to the session that is running, if one is. */
    public enum StartPlan {
        /** No session runs: start one with the options given. */
        START,
        /** One runs with these options: answer with it. */
        REUSE,
        /** One runs with the same depth and another hit grid: the hit samples follow the new grid, and the reply is the running session. */
        REUSE_WITH_NEW_GRID,
        /** One runs with the other depth setting, which is a different ARCore configuration: stop it, and start one with these options. */
        RESTART,
    }

    /**
     * The plan for start({ depth, hitGrid }) when a session {@code running} was started with {@code runningDepth} and
     * samples a {@code runningHitGrid} grid. The reply always describes the session the caller asked for, as on iOS.
     */
    public static StartPlan startPlan(boolean running, boolean runningDepth, int runningHitGrid, boolean wantDepth, int wantHitGrid) {
        if (!running) {
            return StartPlan.START;
        }
        if (runningDepth != wantDepth) {
            return StartPlan.RESTART;
        }
        return clampHitGrid(runningHitGrid) == clampHitGrid(wantHitGrid) ? StartPlan.REUSE : StartPlan.REUSE_WITH_NEW_GRID;
    }

    /** The hit grid's side, kept to 2 to 40 samples, the range both plugins keep it to. */
    public static int clampHitGrid(int requested) {
        return Math.max(2, Math.min(requested, 40));
    }

    /** True when turning by {@code degrees} (a multiple of 90) swaps the image's width and height. */
    public static boolean isQuarterTurn(int degrees) {
        return quarterTurns(degrees) % 2 == 1;
    }

    private static int quarterTurns(int degrees) {
        return ((degrees % 360) + 360) % 360 / 90;
    }

    /**
     * The clockwise turn, in degrees, that makes the camera's image upright on the display as it is turned now.
     * {@code sensorOrientation} is that turn for the device's natural orientation, and {@code displayRotation} is
     * Display.getRotation(): Surface.ROTATION_0, 90, 180 or 270, which are 0 to 3. The app asks for portrait, but a large screen
     * need not follow (Android 16 does not), and the natural orientation of many tablets is landscape.
     */
    public static int imageTurn(int sensorOrientation, int displayRotation) {
        return ((sensorOrientation - displayRotation * 90) % 360 + 360) % 360;
    }

    /** Width over height, on the display, of a {@code width} × {@code height} camera image turned by {@code degrees}. */
    public static float displayAspect(int width, int height, int degrees) {
        if (width <= 0 || height <= 0) {
            return isQuarterTurn(degrees) ? 3f / 4 : 4f / 3;
        }
        return isQuarterTurn(degrees) ? (float) height / width : (float) width / height;
    }

    /**
     * An NV21 image ({@code width} × {@code height}: the Y plane, then interleaved V and U at half resolution) turned
     * clockwise by {@code degrees}, a multiple of 90, as NV21 again. A quarter turn gives a {@code height} × {@code width}
     * image. imageTurn() is the turn that makes the camera's image upright, so the frame is turned here, in the YUV data,
     * and compressed to JPEG once. Width and height must be even, as NV21's are. The turn matches
     * ScanARRenderer.rotateFloats(), which turns the depth map the same way.
     */
    public static byte[] rotateNv21(byte[] nv21, int width, int height, int degrees) {
        if (width <= 0 || height <= 0 || width % 2 != 0 || height % 2 != 0) {
            throw new IllegalArgumentException("NV21 needs a positive, even width and height, not " + width + "×" + height);
        }
        int lumaBytes = width * height;
        if (nv21.length < lumaBytes + lumaBytes / 2) {
            throw new IllegalArgumentException("an NV21 image of " + width + "×" + height + " needs " + (lumaBytes + lumaBytes / 2) + " bytes, not " + nv21.length);
        }
        int turns = quarterTurns(degrees);
        if (turns == 0) {
            return nv21;
        }
        byte[] out = new byte[lumaBytes + lumaBytes / 2];
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                out[lumaIndex(x, y, width, height, turns)] = nv21[y * width + x];
            }
        }
        // The chroma plane is a (width / 2) × (height / 2) grid of V, U pairs, turned as one grid of pairs.
        int chromaWidth = width / 2;
        int chromaHeight = height / 2;
        for (int y = 0; y < chromaHeight; y++) {
            for (int x = 0; x < chromaWidth; x++) {
                int from = lumaBytes + y * width + x * 2;
                int to = lumaBytes + 2 * lumaIndex(x, y, chromaWidth, chromaHeight, turns);
                out[to] = nv21[from];
                out[to + 1] = nv21[from + 1];
            }
        }
        return out;
    }

    /** Where the sample at (x, y) of a w × h grid lands, row-major, once the grid is turned clockwise `turns` quarter turns. */
    private static int lumaIndex(int x, int y, int w, int h, int turns) {
        switch (turns) {
            case 1: // 90 clockwise: (x, y) -> (h - 1 - y, x), output width h
                return x * h + (h - 1 - y);
            case 2: // 180: (x, y) -> (w - 1 - x, h - 1 - y), output width w
                return (h - 1 - y) * w + (w - 1 - x);
            default: // 270 clockwise: (x, y) -> (y, w - 1 - x), output width h
                return (w - 1 - x) * h + y;
        }
    }

    /**
     * Picks the best ARCore CameraConfig index from parallel width/height arrays: the highest pixel area whose long edge
     * stays within {@code maxLongEdge}, or, when every candidate exceeds {@code maxLongEdge}, the smallest long edge so
     * high-megapixel YUV CPU readback does not stall capture. Returns -1 when no positive-sized config is present.
     */
    public static int selectBestCameraConfigIndex(int[] widths, int[] heights, int maxLongEdge) {
        if (widths == null || heights == null || widths.length == 0 || widths.length != heights.length) {
            return -1;
        }
        int bestWithin = -1;
        long bestArea = -1L;
        int smallestFallback = -1;
        long smallestArea = Long.MAX_VALUE;
        for (int i = 0; i < widths.length; i++) {
            int w = widths[i];
            int h = heights[i];
            if (w <= 0 || h <= 0) {
                continue;
            }
            long area = (long) w * h;
            int longEdge = Math.max(w, h);
            if (maxLongEdge <= 0 || longEdge <= maxLongEdge) {
                if (area > bestArea) {
                    bestArea = area;
                    bestWithin = i;
                }
            } else if (area < smallestArea) {
                smallestArea = area;
                smallestFallback = i;
            }
        }
        return bestWithin >= 0 ? bestWithin : smallestFallback;
    }

    /**
     * Rotates pinhole intrinsics {@code [fx, fy, cx, cy]} from a {@code width} × {@code height} image rotated clockwise by
     * {@code degrees} (matching {@link #rotateNv21}) into the upright image's pixel frame.
     */
    public static float[] rotateIntrinsics(float fx, float fy, float cx, float cy, int width, int height, int degrees) {
        if (width <= 0 || height <= 0) {
            throw new IllegalArgumentException("intrinsics rotation needs positive dimensions, not " + width + "×" + height);
        }
        switch (quarterTurns(degrees)) {
            case 0:
                return new float[] { fx, fy, cx, cy };
            case 1: // 90 clockwise: (x, y) -> (h - 1 - y, x), output is h × w
                return new float[] { fy, fx, (height - 1) - cy, cx };
            case 2: // 180: (x, y) -> (w - 1 - x, h - 1 - y), output is w × h
                return new float[] { fx, fy, (width - 1) - cx, (height - 1) - cy };
            default: // 270 clockwise: (x, y) -> (y, w - 1 - x), output is h × w
                return new float[] { fy, fx, cy, (width - 1) - cx };
        }
    }
}
