package com.companionintelligence.scan;

import android.app.job.JobParameters;
import java.io.File;
import java.security.cert.Certificate;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HttpsURLConnection;

/** Exercise the real service callbacks with a blocked transport and distinct stop parcel. */
public final class StopProcess {
    static void check(boolean ok) {
        if (!ok) throw new AssertionError();
    }

    public static void main(String[] args) throws Exception {
        ScanDeliveryPlugin.slot = new File(args[0], "pending");
        ScanDeliveryService service = new ScanDeliveryService();
        final int job = ScanDeliveryPlugin.JOB;
        for (int i = 1; i <= 4; i++) {
            ScanDeliveryPlugin.slot.createNewFile();
            long generation = 200 + i;
            if (i > 1) ScanDeliveryPlugin.generation = generation;
            long expires = System.currentTimeMillis() + (i == 2 ? -1 : 60000);
            DeliveryPacket packet = new DeliveryPacket(expires);
            ScanDeliveryPlugin.packet = packet;
            JobParameters start = new JobParameters(job, generation, expires);
            JobParameters stop = new JobParameters(job, generation, expires);
            try {
                check(service.onStartJob(start));
                check(packet.started.await(10, TimeUnit.SECONDS));
                check(!service.onStopJob(new JobParameters(job + 1, generation, expires)));
                check(!service.onStopJob(new JobParameters(job, generation - 1, expires)));
                if (i == 3) ScanDeliveryPlugin.generation++; // slot replaced
                if (i == 4) check(ScanDeliveryPlugin.slot.delete());
                check(service.onStopJob(stop) == (i == 1));
                check(packet.disconnected.await(10, TimeUnit.SECONDS));
                check(!service.onStopJob(stop));
            } finally {
                packet.resume.countDown();
            }
            packet.worker.join(10000);
            check(!packet.worker.isAlive() && service.finished == 0);
            check(ScanDeliveryPlugin.slot.exists() == (i == 1 || i == 3));
        }
        System.out.println("PASS distinct stop parcel, stale job and generation, disconnect, expiry, replacement, missing file");
    }
}

final class ScanDeliveryPlugin {
    static final Object LOCK = new Object();
    static final int JOB = 42;
    static long generation;
    static File slot;
    static DeliveryPacket packet;
    static DeliveryPacket read(Object service) { return packet; }
    static ScanDeliveryPlugin file(Object service) { return new ScanDeliveryPlugin(); }
    File getBaseFile() { return slot; }
    void delete() { slot.delete(); }
}

final class DeliveryPacket extends HttpsURLConnection {
    final long expires;
    final CountDownLatch started = new CountDownLatch(1);
    final CountDownLatch disconnected = new CountDownLatch(1);
    final CountDownLatch resume = new CountDownLatch(1);
    Thread worker;
    DeliveryPacket(long expires) { super(null); this.expires = expires; }
    boolean retry(java.util.function.Predicate<HttpsURLConnection> active) throws Exception {
        worker = Thread.currentThread();
        StopProcess.check(active.test(this));
        started.countDown();
        resume.await(15, TimeUnit.SECONDS);
        return false;
    }
    public void connect() {}
    public void disconnect() { disconnected.countDown(); }
    public boolean usingProxy() { return false; }
    public String getCipherSuite() { return null; }
    public Certificate[] getLocalCertificates() { return null; }
    public Certificate[] getServerCertificates() { return null; }
}
