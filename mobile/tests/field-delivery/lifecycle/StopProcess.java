package com.companionintelligence.scan;

import android.app.job.JobParameters;
import java.io.File;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Exercise the real service callbacks with a blocked transport and distinct stop parcel. */
public final class StopProcess {
    static void check(boolean ok) {
        if (!ok) throw new AssertionError();
    }

    public static void main(String[] args) throws Exception {
        DeliveryBoundary credentials = new DeliveryBoundary();
        check(DeliveryBoundary.sessionKey("companion-scan-portal-session"));
        check(DeliveryBoundary.sessionKey("companion-scan-shell-session"));
        check(!DeliveryBoundary.sessionKey("companion-scan-preference"));
        check(!credentials.consume(null));
        String before = credentials.snapshot();
        check(before.equals(credentials.snapshot()));
        credentials.reset(); // logout between preflight and stage
        String after = credentials.snapshot();
        check(!before.equals(after));
        check(!credentials.consume(before));
        check(!new DeliveryBoundary().consume(after));
        check(credentials.consume(after));
        check(!credentials.consume(after));
        System.out.println("PASS reservation refused after logout, process replacement and replay");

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

final class DeliveryPacket {
    final long expires;
    final CountDownLatch started = new CountDownLatch(1);
    final CountDownLatch disconnected = new CountDownLatch(1);
    final CountDownLatch resume = new CountDownLatch(1);
    Thread worker;
    DeliveryPacket(long expires) { this.expires = expires; }
    boolean retry(java.util.function.Predicate<Runnable> active) throws Exception {
        worker = Thread.currentThread();
        StopProcess.check(active.test(disconnected::countDown));
        started.countDown();
        resume.await(15, TimeUnit.SECONDS);
        return false;
    }
}
