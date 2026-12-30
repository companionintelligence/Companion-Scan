package com.companionintelligence.scan;

import java.io.*;
import java.nio.file.*;
import java.net.CookieHandler;
import java.net.URI;
import java.util.List;
import java.util.Map;
import java.security.*;
import java.security.cert.CertificateFactory;
import java.util.Base64;
import javax.crypto.spec.SecretKeySpec;


/** Host only. Test key in stdin stands in for the Android Keystore. */
public final class PacketProcess {
    public static void main(String[] args) throws Exception {
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in));
        Key key = new SecretKeySpec(Base64.getDecoder().decode(input.readLine()), "AES");
        Path packet = Path.of(args[1], "slot");
        if (args[0].equals("stage")) {
            DeliveryPacket job = new DeliveryPacket(input.readLine(), input.readLine(), input.readLine(),
                    Long.parseLong(input.readLine()), Base64.getDecoder().decode(input.readLine()));
            Files.write(packet, KeystoreSeal.seal(key, DeliveryPacket.NAME, job.encode()));
            Runtime.getRuntime().halt(23);
        }
        DeliveryPacket job = DeliveryPacket.decode(KeystoreSeal.open(key, DeliveryPacket.NAME, Files.readAllBytes(packet)));
        KeyStore trust = KeyStore.getInstance("JKS");
        trust.load(null, null);
        try (InputStream in = Files.newInputStream(Path.of(args[1], "cert.pem"))) {
            trust.setCertificateEntry("loopback", CertificateFactory.getInstance("X.509").generateCertificate(in));
        }
        // Run with a loopback trust store in this test-only JVM. The app still
        // uses normal platform trust and hostname checks, with no test hooks.
        Path store = Path.of(args[1], "loopback.jks");
        try (OutputStream out = Files.newOutputStream(store)) {
            trust.store(out, new char[0]);
        }
        System.setProperty("javax.net.ssl.trustStore", store.toString());
        System.setProperty("javax.net.ssl.trustStoreType", "JKS");

        // Simulate Capacitor's WebView CookieHandler even when the request
        // runs while the shell is signed in under an unrelated account.
        class Ambient extends CookieHandler {
            int reads;
            int writes;
            public Map<String, List<String>> get(URI uri, Map<String, List<String>> headers) {
                reads++;
                return Map.of("Cookie", List.of("session=unrelated-account"));
            }
            public void put(URI uri, Map<String, List<String>> headers) { writes++; }
        }
        Ambient ambient = new Ambient();
        CookieHandler.setDefault(ambient);
        java.net.Authenticator.setDefault(new java.net.Authenticator() {
            @Override protected java.net.PasswordAuthentication getPasswordAuthentication() {
                throw new AssertionError("Unexpected login prompt");
            }
        });
        boolean retry = job.retry(cancel -> {
            if (CookieHandler.getDefault() != ambient) throw new AssertionError("Global cookie handler mutated");
            if (args[0].equals("cancel")) {
                cancel.run();
                return false;
            }
            return true;
        });
        if (CookieHandler.getDefault() != ambient || ambient.reads != 0 || ambient.writes != 0) {
            throw new AssertionError("Ambient WebView cookies accessed");
        }
        if (retry) System.exit(12);
    }
}
