package com.companionintelligence.scan;

import java.util.UUID;

/** Single-use marker across the asynchronous reservation. Access only while
 * holding ScanDeliveryPlugin.LOCK. It is neither a session nor a delivery
 * credential. Existing sealed jobs have their own scheduler generation. */
final class DeliveryBoundary {
    private String marker;

    String snapshot() {
        if (marker == null) marker = UUID.randomUUID().toString();
        return marker;
    }

    void reset() { marker = null; }

    boolean consume(String presented) {
        if (marker == null || !marker.equals(presented)) return false;
        reset();
        return true;
    }

    static boolean sessionKey(String name) {
        return "companion-scan-portal-session".equals(name) || "companion-scan-shell-session".equals(name);
    }
}
