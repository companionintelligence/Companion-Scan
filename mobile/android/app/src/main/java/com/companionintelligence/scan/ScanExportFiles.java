package com.companionintelligence.scan;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.regex.Pattern;

/** A separate directory for each share keeps even repeated filenames readable until their recipient opens them. */
final class ScanExportFiles {
    private static final int MAX_BYTES = 32 * 1024 * 1024;
    private static final int CHUNK = 64 * 1024; // Always a whole number of Base64 quartets.
    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9_-]{1,180}\\.(glb|json|geojson|las|svg|ifc|dxf|ply|sog|zip|md|fbx|usdz|png|mp4|webm)");
    private static final Pattern DIRECTORY = Pattern.compile("[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}");
    private static final Pattern DATA = Pattern.compile("[A-Za-z0-9+/]+={0,2}");
    private static final String ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    private ScanExportFiles() {}

    static File prepare(File cache, String name, String base64, Function<String, byte[]> decode) throws IOException {
        if (name == null || !NAME.matcher(name).matches()) throw new IllegalArgumentException();
        validateBase64(base64, MAX_BYTES);
        if (cache == null) throw new IOException();
        File root = new File(cache.getCanonicalFile(), "ScanSimulationExports");
        if ((!root.mkdir() && !root.isDirectory()) || !root.equals(root.getCanonicalFile())) throw new IOException();
        cleanExpired(root);
        File directory = new File(root, UUID.randomUUID().toString());
        if (!directory.mkdir()) throw new IOException();
        File file = new File(directory, name);
        if (!file.createNewFile()) throw new IOException();
        try (FileOutputStream output = new FileOutputStream(file)) {
            // Bound peak memory on phones. Never allocate a second full-size copy of the bridge payload.
            for (int offset = 0; offset < base64.length(); offset += CHUNK) {
                String chunk = base64.substring(offset, Math.min(offset + CHUNK, base64.length()));
                output.write(decode.apply(chunk));
            }
        } catch (IOException | RuntimeException failure) {
            file.delete();
            directory.delete();
            throw failure;
        }
        return file;
    }

    static void validateBase64(String base64, int maximumBytes) {
        if (base64 == null || base64.isEmpty()
            || base64.length() % 4 != 0 || base64.length() > (maximumBytes + 2) / 3 * 4) {
            throw new IllegalArgumentException();
        }
        int padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
        int length = base64.length() / 4 * 3 - padding;
        // Android's decoder skips arbitrary non-alphabet characters. Require canonical padded Base64 instead.
        if (length > maximumBytes || !DATA.matcher(base64).matches() || (padding > 0
            && (ALPHABET.indexOf(base64.charAt(base64.length() - padding - 1)) & (padding == 2 ? 15 : 3)) != 0)) {
            throw new IllegalArgumentException();
        }
    }

    private static void cleanExpired(File root) throws IOException {
        File[] directories = root.listFiles();
        if (directories == null) return;
        long cutoff = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(1);
        for (File directory : directories) {
            if (!DIRECTORY.matcher(directory.getName()).matches() || !directory.isDirectory()
                || directory.lastModified() > cutoff || !directory.equals(directory.getCanonicalFile())) continue;
            File[] files = directory.listFiles();
            if (files == null) continue;
            // Never recurse, follow a linked directory or delete unrelated cache entries.
            for (File file : files) {
                if (NAME.matcher(file.getName()).matches() && file.isFile()) file.delete();
            }
            directory.delete();
        }
    }
}
