package com.companionintelligence.scan;

/**
 * The rules of the ScanAR plugin's `planes` event that need no device: when one is due, what a plane is called, and how
 * long its outline may be. ScanARRenderer reads ARCore's planes and sends the event with these; src/ar/native-scene.ts
 * reads it on the web side. Nothing here touches Android or ARCore, so the JVM unit tests (app/src/test) run every branch.
 */
public final class ScanARPlanes {
    /** At most one planes event a second: a room's planes grow slowly, and each event carries all of them. */
    public static final long INTERVAL_MS = 1000;
    /** The most vertices one plane's outline keeps in an event. ARCore's convex outlines rarely have more. */
    public static final int MAX_POLYGON_VERTICES = 64;
    /** The most planes one event carries, a bound on its size. */
    public static final int MAX_PLANES = 100;

    private ScanARPlanes() {
    }

    /** Whether an event is due: something changed, and the last event went at least INTERVAL_MS ago. */
    public static boolean due(boolean dirty, long nowMs, long lastMs) {
        return dirty && nowMs - lastMs >= INTERVAL_MS;
    }

    /** The id the n-th plane of a session is sent with. */
    public static String idFor(int n) {
        return "arplane-" + n;
    }

    /**
     * An outline given as x, z, x, z, ... with at most {@code maxVertices} vertices: every vertex while it fits, otherwise
     * an even pick that keeps the first. A trailing odd value is dropped. The array given is not changed.
     */
    public static float[] limitPolygon(float[] xz, int maxVertices) {
        int vertices = xz.length / 2;
        if (vertices <= maxVertices || maxVertices < 3) {
            float[] whole = new float[vertices * 2];
            System.arraycopy(xz, 0, whole, 0, whole.length);
            return whole;
        }
        float[] kept = new float[maxVertices * 2];
        for (int i = 0; i < maxVertices; i++) {
            int from = (int) ((long) i * vertices / maxVertices);
            kept[i * 2] = xz[from * 2];
            kept[i * 2 + 1] = xz[from * 2 + 1];
        }
        return kept;
    }
}
