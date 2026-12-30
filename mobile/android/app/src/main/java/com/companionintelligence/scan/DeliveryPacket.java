package com.companionintelligence.scan;

import java.io.*;
import java.net.URI;
import javax.net.ssl.HttpsURLConnection;

/** No cookie, sign-in token, refresh, redirect, application log or ambient server choice.
 * The authorization can only insert these exact bytes under the issuing account. */
final class DeliveryPacket {
    static final int MAX = 4 * 1024 * 1024;
    static final String NAME = "delivery/body/v1"; // cannot be read via ScanKeystore.get
    final String origin, grant, id;
    final long expires;
    private final byte[] body;

    DeliveryPacket(String origin, String grant, String id, long expires, byte[] body) {
        URI uri = URI.create(origin);
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getRawUserInfo() != null
                || !uri.getRawPath().isEmpty() || uri.getRawQuery() != null || uri.getRawFragment() != null
                || uri.getPort() == 0 || uri.getPort() > 65535 || origin.length() > 512
                || !grant.matches("[a-f0-9]{64}") || !id.matches("[a-f0-9-]{36}")
                || body.length < 1 || body.length > MAX) throw new IllegalArgumentException("Invalid delivery");
        this.origin = origin;
        this.grant = grant;
        this.id = id;
        this.expires = expires;
        this.body = body;
    }

    byte[] encode() throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (DataOutputStream out = new DataOutputStream(bytes)) {
            out.writeUTF(origin);
            out.writeUTF(grant);
            out.writeUTF(id);
            out.writeLong(expires);
            out.writeInt(body.length);
            out.write(body);
        }
        return bytes.toByteArray();
    }

    static DeliveryPacket decode(byte[] payload) throws IOException {
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(payload))) {
            String origin = in.readUTF(), grant = in.readUTF(), id = in.readUTF();
            long expires = in.readLong();
            int length = in.readInt();
            if (length < 1 || length > MAX || length != in.available()) throw new IOException("Invalid size");
            byte[] body = new byte[length];
            in.readFully(body);
            return new DeliveryPacket(origin, grant, id, expires, body);
        }
    }

    interface Monitor {
        boolean active(HttpsURLConnection connection);
    }

    /** True only on a transient transport failure that may merit an OS retry.
     * The app independently reconciles success against the private, durable receipt. */
    boolean retry(Monitor monitor) {
        if (System.currentTimeMillis() >= expires) return false;
        HttpsURLConnection connection = null;
        try {
            URI endpoint = URI.create(origin + "/api/scan/observation-delivery");
            connection = (HttpsURLConnection) endpoint.toURL().openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(20000);
            connection.setDoOutput(true);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type","application/json");
            connection.setRequestProperty("X-Scan-Delivery",grant);
            connection.setFixedLengthStreamingMode(body.length);
            if (!monitor.active(connection)) return false;
            try (OutputStream out = connection.getOutputStream()) {
                for (int i=0; i<body.length; i+=65536) {
                    if (!monitor.active(connection) || System.currentTimeMillis() >= expires) return false;
                    out.write(body, i, Math.min(body.length-i, 65536));
                }
            }
            int status = connection.getResponseCode();
            return status == 408 || status == 429 || status >= 500;
        } catch (IOException failure) {
            return System.currentTimeMillis() < expires;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
