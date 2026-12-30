package com.companionintelligence.scan;

import android.app.job.JobParameters;
import android.app.job.JobService;
import javax.net.ssl.HttpsURLConnection;

/** Started by Android even when the previous web activity and process are gone. */
public final class ScanDeliveryService extends JobService {
    private volatile JobParameters active;
    private volatile HttpsURLConnection connection;

    @Override public boolean onStartJob(JobParameters params) {
        active = params;
        final long generation;
        synchronized (ScanDeliveryPlugin.LOCK) {
            generation = ScanDeliveryPlugin.generation;
        }
        new Thread(() -> {
            boolean again = false;
            try {
                DeliveryPacket packet;
                synchronized (ScanDeliveryPlugin.LOCK) {
                    if (active != params || generation != ScanDeliveryPlugin.generation) return;
                    packet = ScanDeliveryPlugin.read(this);
                }
                again = packet.retry(link -> {
                    synchronized (ScanDeliveryPlugin.LOCK) {
                        if (active != params || generation != ScanDeliveryPlugin.generation) return false;
                        connection = link;
                        return true;
                    }
                });
            } catch (Exception unavailable) {
                // Never switch accounts or reuse the current session to repair a damaged packet.
            } finally {
                synchronized (ScanDeliveryPlugin.LOCK) {
                    if (active == params && generation == ScanDeliveryPlugin.generation) {
                        connection = null;
                        active = null;
                        if (!again) ScanDeliveryPlugin.file(this).delete();
                        jobFinished(params, again);
                    }
                }
            }
        }, "scan-field-send").start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        synchronized (ScanDeliveryPlugin.LOCK) {
            if (active != params) return false;
            active = null;
            HttpsURLConnection link = connection;
            connection = null;
            if (link != null) new Thread(link::disconnect).start();
            return ScanDeliveryPlugin.file(this).getBaseFile().exists();
        }
    }
}
