package com.companionintelligence.local;

import android.app.ActivityManager;
import android.content.Context;
import android.net.ConnectivityManager;
import android.os.Build;
import android.os.PowerManager;

import java.io.*;
import java.net.*;
import java.security.MessageDigest;

import java.util.Locale;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Optional crop naming only. The installer has a fixed URL and never receives any camera bytes. */
public final class LocalNames {
    private static final long SIZE = 2481831936L;
    private static final String HASH = "3bbd6af6e175fec302cf1a0ebbbf13a0dd15a446215e20abec980042d9f27415";
    private static final String URL_BASE = "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/c6a1202a829ddd234650c1adaebfa7215c935c8b/gemma-4-E2B-it.litertlm";
    private final Context context;
    private final File model, part, cache;
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private final AtomicBoolean busy = new AtomicBoolean();
    private volatile boolean cancel;
    private volatile String progress;
    /** Download was pressed on a connection that may cost money. The next press downloads. */
    private volatile boolean asked;
    private ScheduledFuture<?> unload;
    private Gemma engine;
    private static LocalNames instance;
    public static synchronized LocalNames get(Context context) {
        if (instance == null) instance = new LocalNames(context.getApplicationContext());
        return instance;
    }
    private LocalNames(Context app) {
        context = app;
        model = new File(app.getNoBackupFilesDir(), "gemma-" + HASH + ".litertlm");
        part = new File(model.getPath()+".part");
        cache = new File(app.getCacheDir(), "scan-local-names");
        // The app can end during a download and leave up to 2.48 GB. No download of this process runs yet.
        worker.execute(part::delete);
    }
    public boolean installed() { return model.length() == SIZE; }
    /** False when Android does not say. The Quest app gives up the permission that this question needs. */
    private boolean metered() {
        try {
            ConnectivityManager network = context.getSystemService(ConnectivityManager.class);
            return network != null && network.isActiveNetworkMetered();
        } catch (SecurityException refused) { return false; }
    }
    private boolean asking() { return asked && !busy.get() && !installed() && metered(); }
    public String status() {
        if (asking()) return "You may pay for data on this connection. The download is 2.48 GB.";
        String value = progress;
        return value != null ? value : installed() ? "Ready" : "Optional · 2.48 GB";
    }
    public String action() {
        return busy.get() ? "Cancel" : installed() ? "Remove" : asking() ? "Download anyway" : "Download";
    }
    public synchronized void manage() {
        if (!asked && !busy.get() && !installed() && metered()) { asked = true; return; }
        asked = false;
        if (!busy.compareAndSet(false, true)) { cancel = true; progress = "Cancelling…"; return; }
        cancel = false;
        boolean remove = installed();
        progress = remove ? "Removing…" : "Downloading…";
        worker.execute(() -> {
            try {
                closeModel();
                if (remove) {
                    if (!model.delete()) throw new IOException();
                    File[] items = cache.listFiles();
                    if (items != null) for (File item : items) item.delete();
                } else {
                    part.delete();
                    if (context.getNoBackupFilesDir().getUsableSpace() < SIZE + 1500000000L) {
                        progress = "Free 4 GB to install"; return;
                    }
                    MessageDigest hash = MessageDigest.getInstance("SHA-256");
                    HttpURLConnection connection = (HttpURLConnection)new URL(URL_BASE).openConnection();
                    connection.setConnectTimeout(15000);
                    connection.setReadTimeout(30000);
                    connection.setUseCaches(false);
                    try {
                        if (connection.getResponseCode()!=200 || !"https".equals(connection.getURL().getProtocol()))
                            throw new IOException();
                        try (InputStream input=connection.getInputStream(); FileOutputStream file=new FileOutputStream(part)) {
                            byte[] buf=new byte[131072]; long total=0; int n;
                            while (!cancel && (n=input.read(buf))!=-1) {
                                total+=n;
                                if (total>SIZE) throw new IOException();
                                file.write(buf,0,n); hash.update(buf,0,n);
                                progress="Downloading "+(total*100/SIZE)+"%";
                            }
                            file.getFD().sync();
                        }
                    } finally { connection.disconnect(); }
                    StringBuilder digest=new StringBuilder();
                    for (byte b:hash.digest()) digest.append(String.format(Locale.ROOT,"%02x",b&255));
                    if (!cancel && (part.length()!=SIZE || !HASH.contentEquals(digest) || !part.renameTo(model)))
                        throw new IOException();
                }
                progress=null;
            } catch (Exception ex) { progress=cancel ? null : remove ? "Could not remove" : "Install failed · retry"; }
            finally { part.delete(); busy.set(false); }
        });
    }
    private void closeModel() {
        if (unload!=null) unload.cancel(false);
        Gemma last=engine; engine=null;
        if (last!=null) last.close();
    }
    public void release() { worker.execute(this::closeModel); }
    public interface Reply { void accept(String text); }
    /** Exactly one active request. Never queue pictures behind the model download or contact a server. */
    public Runnable suggest(byte[] crop, Reply reply) {
        AtomicBoolean dropped=new AtomicBoolean();
        if (!installed() || !busy.compareAndSet(false,true)) { reply.accept(null); return () -> {}; }
        cancel=false;
        worker.execute(() -> {
            String result=null;
            try {
                ActivityManager.MemoryInfo memory=new ActivityManager.MemoryInfo();
                context.getSystemService(ActivityManager.class).getMemoryInfo(memory);
                if (memory.lowMemory || (engine==null && memory.availMem<3000000000L) ||
                    (Build.VERSION.SDK_INT>=29 && context.getSystemService(PowerManager.class).getCurrentThermalStatus()>=PowerManager.THERMAL_STATUS_SEVERE)) {
                    closeModel(); return;
                }
                if (engine==null) {
                    cache.mkdirs();
                    engine=new Gemma(model.getPath(),cache.getPath());
                }
                if (unload!=null) unload.cancel(false);
                if (!dropped.get() && !cancel) result=engine.name(crop);
                unload=worker.schedule(this::closeModel,45,TimeUnit.SECONDS);
            } catch (Exception | LinkageError failure) { closeModel(); }
            finally {
                busy.set(false);
                if(cancel) progress=null;
                if (!dropped.get()) reply.accept(cancel ? null : result);
            }
        });
        return () -> dropped.set(true);
    }
}
