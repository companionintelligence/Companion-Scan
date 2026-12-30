package com.companionintelligence.scan;

import android.app.job.JobParameters;
import android.app.job.JobService;
import javax.net.ssl.HttpsURLConnection;

/** Started by Android even when the previous web activity and process are gone. */
public final class ScanDeliveryService extends JobService {
    static final String DISPATCH = "dispatch";
    static final String EXPIRES = "expires";
    private Attempt active; // Accessed only under ScanDeliveryPlugin.LOCK.

    private static final class Attempt {
        final int job;
        final long generation, expires;
        HttpsURLConnection connection;

        Attempt(JobParameters params) {
            job = params.getJobId();
            generation = params.getExtras().getLong(DISPATCH);
            expires = params.getExtras().getLong(EXPIRES);
        }

        boolean matches(JobParameters params) {
            return job == params.getJobId() && generation == params.getExtras().getLong(DISPATCH);
        }
    }

    private boolean current(Attempt attempt) {
        return active == attempt && attempt.generation == ScanDeliveryPlugin.generation;
    }

    @Override public boolean onStartJob(JobParameters params) {
        final Attempt attempt = new Attempt(params);
        synchronized (ScanDeliveryPlugin.LOCK) {
            if (attempt.job != ScanDeliveryPlugin.JOB || attempt.generation <= 0) return false;
            // A process launched by the scheduler has no in-memory generation.
            if (ScanDeliveryPlugin.generation == 0) ScanDeliveryPlugin.generation = attempt.generation;
            if (attempt.generation != ScanDeliveryPlugin.generation) return false;
            active = attempt;
        }
        new Thread(() -> {
            boolean again = false;
            try {
                DeliveryPacket packet;
                synchronized (ScanDeliveryPlugin.LOCK) {
                    if (!current(attempt)) return;
                    packet = ScanDeliveryPlugin.read(this);
                }
                if (packet.expires != attempt.expires) return;
                again = packet.retry(link -> {
                    synchronized (ScanDeliveryPlugin.LOCK) {
                        if (!current(attempt)) return false;
                        attempt.connection = link;
                        return true;
                    }
                });
            } catch (Exception unavailable) {
                // Never switch accounts or reuse the current session to repair a damaged packet.
            } finally {
                synchronized (ScanDeliveryPlugin.LOCK) {
                    if (current(attempt)) {
                        active = null;
                        again &= System.currentTimeMillis() < attempt.expires;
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
            Attempt stopped = active;
            // A stop callback may carry a newly unmarshalled JobParameters.
            if (stopped == null || !stopped.matches(params)) return false;
            active = null; // Fence this worker even if the same job restarts immediately.
            HttpsURLConnection link = stopped.connection;
            if (link != null) new Thread(link::disconnect, "scan-field-stop").start();
            if (stopped.generation != ScanDeliveryPlugin.generation) return false;
            if (System.currentTimeMillis() >= stopped.expires) {
                ScanDeliveryPlugin.file(this).delete();
                return false;
            }
            return ScanDeliveryPlugin.file(this).getBaseFile().exists();
        }
    }
}
