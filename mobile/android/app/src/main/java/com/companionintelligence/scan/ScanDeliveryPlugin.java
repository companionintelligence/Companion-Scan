package com.companionintelligence.scan;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.util.AtomicFile;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.Key;

/** A single encrypted dispatch slot. The authoritative draft stays in IndexedDB.
 * Never put a grant or payload in JobScheduler extras, a URI or shared storage. */
@CapacitorPlugin(name = "ScanDelivery")
public class ScanDeliveryPlugin extends Plugin {
    static final Object LOCK = new Object();
    static final int JOB = 0x5343414e;
    static long generation;

    static AtomicFile file(Context context) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "field-delivery"));
    }

    static DeliveryPacket read(Context context) throws Exception {
        AtomicFile file = file(context);
        if (file.getBaseFile().length() > DeliveryPacket.MAX + 4096) throw new IOException();
        Key key = ScanKeystorePlugin.storedKey();
        if (key == null) throw new IOException();
        return DeliveryPacket.decode(KeystoreSeal.open(key, DeliveryPacket.NAME, file.readFully()));
    }

    static void cancel(Context context) {
        synchronized (LOCK) {
            generation++;
            file(context).delete();
            try {
                context.getSystemService(JobScheduler.class).cancel(JOB);
            } catch (RuntimeException unavailable) {
                // Already invalidated and removed the packet. Never block sign-out.
            }
        }
    }

    @PluginMethod
    public void cancelOne(PluginCall call) {
        synchronized (LOCK) {
            try {
                DeliveryPacket packet = read(getContext());
                if (packet.id.equals(call.getString("id")) && packet.origin.equals(call.getString("origin"))) {
                    cancel(getContext());
                }
            } catch (Exception unavailable) {
                // Check the server even when no staged packet can be opened.
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void cancelAll(PluginCall call) {
        cancel(getContext());
        call.resolve();
    }

    @PluginMethod
    public void stage(PluginCall call) {
        try {
            String text = call.getString("body");
            if (text == null || text.length() > DeliveryPacket.MAX) throw new IOException();
            long expires = call.getLong("expires",0L);
            long remaining = expires - System.currentTimeMillis();
            if (remaining < 1000 || remaining > 660000) throw new IOException();
            DeliveryPacket packet = new DeliveryPacket(call.getString("origin"), call.getString("grant"),
                    call.getString("id"), expires, text.getBytes(StandardCharsets.UTF_8));
            synchronized (LOCK) {
                Context context = getContext();
                JobScheduler scheduler = context.getSystemService(JobScheduler.class);
                AtomicFile file = file(context);
                if (scheduler.getPendingJob(JOB) != null && file.getBaseFile().exists()) {
                    DeliveryPacket existing = read(context);
                    if (existing.expires > System.currentTimeMillis()) throw new IOException();
                    cancel(context);
                }
                byte[] sealed = KeystoreSeal.seal(ScanKeystorePlugin.deliveryKey(), DeliveryPacket.NAME, packet.encode());
                generation = Math.max(generation + 1, SystemClock.elapsedRealtimeNanos());
                FileOutputStream stream = file.startWrite();
                try {
                    stream.write(sealed);
                    file.finishWrite(stream);
                } catch (IOException failed) {
                    file.failWrite(stream);
                    throw failed;
                }
                // Android supplies fresh parameters on stop. Only scheduling
                // metadata, never the grant, origin, account or capture ID.
                PersistableBundle schedule = new PersistableBundle();
                schedule.putLong(ScanDeliveryService.DISPATCH, generation);
                schedule.putLong(ScanDeliveryService.EXPIRES, expires);
                JobInfo info = new JobInfo.Builder(JOB, new ComponentName(context, ScanDeliveryService.class))
                        .setExtras(schedule)
                        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                        .setBackoffCriteria(30000,JobInfo.BACKOFF_POLICY_LINEAR)
                        .build();
                try {
                    if (scheduler.schedule(info) != JobScheduler.RESULT_SUCCESS) throw new IOException();
                } catch (Exception failed) {
                    file.delete();
                    throw failed;
                }
            }
            call.resolve();
        } catch (Exception failed) {
            call.reject("Background send unavailable. Your capture stays on this phone.");
        }
    }
}
