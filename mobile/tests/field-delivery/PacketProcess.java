package com.companionintelligence.scan;

import java.io.*;
import java.nio.file.*;
import java.security.*;
import java.security.cert.CertificateFactory;
import java.util.Base64;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.*;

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
        KeyStore trust = KeyStore.getInstance(KeyStore.getDefaultType());
        trust.load(null, null);
        try (InputStream in = Files.newInputStream(Path.of(args[1], "cert.pem"))) {
            trust.setCertificateEntry("loopback", CertificateFactory.getInstance("X.509").generateCertificate(in));
        }
        TrustManagerFactory manager = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        manager.init(trust);
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, manager.getTrustManagers(), null);
        HttpsURLConnection.setDefaultSSLSocketFactory(tls.getSocketFactory());
        if (job.retry(connection -> true)) System.exit(12);
    }
}
