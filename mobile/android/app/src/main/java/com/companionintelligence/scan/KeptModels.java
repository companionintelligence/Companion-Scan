package com.companionintelligence.scan;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import java.util.regex.Pattern;

/**
 * Models kept without a server, under the app's private files directory. Backup and device transfer
 * exclude this directory. The bridge sends one file at a time (src/ui/kept-models.ts). Only the
 * final rename publishes a file, and a new session cannot resume a previous session's partial file.
 */
final class KeptModels {
    private static final int PART_BYTES = 768 * 1024;
    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9][A-Za-z0-9_-]{0,179}\\.(glb|roomplan\\.json)");
    private final File root;
    private final File staging;
    private final Function<String, byte[]> decode;
    private String writing;
    private int next;

    KeptModels(File files, Function<String, byte[]> decode) throws IOException {
        if (files == null) throw new IOException();
        this.decode = decode;
        root = new File(files.getCanonicalFile(), "scans");
        if (!root.mkdir() && !root.isDirectory()) throw new IOException();
        checkRoot();
        staging = new File(root, ".pending");
        clearPending();
    }

    private void checkRoot() throws IOException {
        if (!root.equals(root.getCanonicalFile())) throw new IOException();
    }

    private void clearPending() throws IOException {
        writing = null;
        next = 0;
        if (staging.exists() && !staging.delete()) throw new IOException();
    }

    private File file(String name) throws IOException {
        if (name == null || !NAME.matcher(name).matches()) throw new IllegalArgumentException();
        checkRoot();
        File file = new File(root, name);
        if (!file.equals(file.getCanonicalFile())) throw new IOException();
        return file;
    }

    synchronized void write(String name, String data, Integer index, Boolean last) throws IOException {
        File target = file(name);
        if (index == null || index < 0 || last == null) throw new IllegalArgumentException();
        if (target.exists()) throw new IOException(); // Never replace a model or reuse an active share URI.
        ScanExportFiles.validateBase64(data, PART_BYTES);
        if (index == 0) {
            clearPending();
            if (!staging.createNewFile()) throw new IOException();
            writing = name;
        }
        if (index != next || !name.equals(writing)) throw new IllegalArgumentException();
        if (!staging.isFile() || !staging.equals(staging.getCanonicalFile())) throw new IOException();
        try {
            try (FileOutputStream output = new FileOutputStream(staging, true)) {
                output.write(decode.apply(data));
                if (last) output.getFD().sync();
            }
            if (last) {
                if (!staging.renameTo(target)) throw new IOException();
                writing = null;
            } else {
                next++;
            }
        } catch (IOException | RuntimeException failure) {
            clearPending();
            throw failure;
        }
    }

    synchronized List<File> list() throws IOException {
        checkRoot();
        File[] files = root.listFiles();
        if (files == null) throw new IOException();
        List<File> result = new ArrayList<>();
        for (File file : files) {
            if (NAME.matcher(file.getName()).matches() && file.equals(file.getCanonicalFile()) && file.isFile()) {
                result.add(file);
            }
        }
        return result;
    }

    /** The optional RoomPlan sidecar may be absent. Validate every name before granting access or deleting anything. */
    synchronized List<File> existing(List<String> names) throws IOException {
        if (names == null || names.isEmpty() || names.size() > 2) throw new IllegalArgumentException();
        List<File> result = new ArrayList<>();
        for (String name : names) {
            File file = file(name);
            if (file.isFile() && !result.contains(file)) result.add(file);
        }
        return result;
    }

    synchronized void delete(List<String> names) throws IOException {
        for (File file : existing(names)) {
            if (!file.delete()) throw new IOException();
        }
    }
}
