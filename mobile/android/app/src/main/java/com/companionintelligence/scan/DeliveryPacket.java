package com.companionintelligence.scan;

import java.io.*;
import java.net.URI;
import java.util.concurrent.TimeUnit;
import okhttp3.Authenticator;
import okhttp3.Call;
import okhttp3.CookieJar;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.BufferedSink;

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
        boolean active(Runnable cancel);
    }

    // Capacitor installs a process-wide CookieHandler backed by the WebView.
    // Keep this client local to delivery. Never swap the process-wide handler,
    // consult it for a login, accept Set-Cookie, or retry via an authenticator.
    private static final class Transport {
        static final OkHttpClient CLIENT = new OkHttpClient.Builder()
                .cookieJar(CookieJar.NO_COOKIES)
                .authenticator(Authenticator.NONE)
                .proxyAuthenticator(Authenticator.NONE)
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .writeTimeout(20, TimeUnit.SECONDS)
                .callTimeout(45, TimeUnit.SECONDS)
                .build();
    }

    /** True only on a transient transport failure that may merit an OS retry.
     * The app independently reconciles success against the private, durable receipt. */
    boolean retry(Monitor monitor) {
        if (System.currentTimeMillis() >= expires) return false;
        final class Payload extends RequestBody {
            Runnable cancel;
            @Override public MediaType contentType() { return MediaType.get("application/json"); }
            @Override public long contentLength() { return body.length; }
            // A single scheduled attempt may never replay an upload behind our back.
            @Override public boolean isOneShot() { return true; }
            @Override public void writeTo(BufferedSink sink) throws IOException {
                for (int i = 0; i < body.length; i += 65536) {
                    if (!monitor.active(cancel) || System.currentTimeMillis() >= expires) {
                        throw new InterruptedIOException("Dispatch stopped");
                    }
                    sink.write(body, i, Math.min(body.length-i, 65536));
                }
            }
        }
        Payload payload = new Payload();
        Request request = new Request.Builder().url(origin + "/api/scan/observation-delivery")
                .header("X-Scan-Delivery", grant)
                .post(payload)
                .build();
        Call call = Transport.CLIENT.newCall(request);
        payload.cancel = call::cancel;
        if (!monitor.active(payload.cancel)) return false;
        try (Response response = call.execute()) {
            int status = response.code();
            return status == 408 || status == 429 || status >= 500;
        } catch (IOException failure) {
            return System.currentTimeMillis() < expires && monitor.active(payload.cancel);
        }
    }
}
