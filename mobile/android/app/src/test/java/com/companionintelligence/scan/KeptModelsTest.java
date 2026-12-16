package com.companionintelligence.scan;

import static org.junit.Assert.*;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class KeptModelsTest {
    @Rule public final TemporaryFolder files = new TemporaryFolder();
    private static final String MODEL = "room-scan-2026-12-16T11-22-00.glb";
    private static final String ROOM = "room-scan-2026-12-16T11-22-00.roomplan.json";

    private KeptModels open() throws IOException {
        return new KeptModels(files.getRoot(), Base64.getDecoder()::decode);
    }

    @Test public void orderedPartsAreInvisibleUntilCommitAndSurviveReopen() throws IOException {
        KeptModels store = open();
        byte[] first = new byte[768 * 1024];
        Arrays.fill(first, (byte) 5);
        store.write(MODEL, Base64.getEncoder().encodeToString(first), 0, false);
        assertTrue(store.list().isEmpty());
        assertTrue(store.existing(Arrays.asList(MODEL, ROOM)).isEmpty());
        store.write(MODEL, "AQI=", 1, true);
        KeptModels again = open();
        List<File> shared = again.existing(Arrays.asList(MODEL, ROOM));
        assertEquals(1, shared.size());
        assertEquals(shared, again.list());
        assertEquals(new File(files.getRoot(), "scans/" + MODEL).getCanonicalFile(), shared.get(0));
        byte[] expected = Arrays.copyOf(first, first.length + 2);
        expected[first.length] = 1;
        expected[first.length + 1] = 2;
        assertArrayEquals(expected, Files.readAllBytes(shared.get(0).toPath()));
        assertThrows(IOException.class, () -> again.write(MODEL, "Aw==", 0, true));
        assertArrayEquals(expected, Files.readAllBytes(shared.get(0).toPath()));
        again.write(ROOM, "e30=", 0, true);
        assertEquals(2, again.existing(Arrays.asList(MODEL, ROOM)).size());
        again.delete(Arrays.asList(MODEL, ROOM));
        assertTrue(open().list().isEmpty());
    }

    @Test public void interruptedWritesAndBadOrderCannotPublishPartialModels() throws IOException {
        KeptModels store = open();
        assertThrows(IllegalArgumentException.class, () -> store.write(MODEL, "AQ==", 1, true));
        store.write(MODEL, "AQ==", 0, false);
        assertThrows(IllegalArgumentException.class, () -> store.write(MODEL, "Aw==", 2, true));
        assertTrue(store.list().isEmpty());
        KeptModels again = open();
        assertThrows(IllegalArgumentException.class, () -> again.write(MODEL, "Ag==", 1, true));
        again.write(MODEL, "Aw==", 0, true);
        assertArrayEquals(new byte[]{3}, Files.readAllBytes(again.list().get(0).toPath()));
        assertEquals(1, again.list().get(0).getParentFile().list().length);
    }

    @Test public void rejectsTraversalMalformedPartsAndMixedDeleteBeforeTouchingAFile() throws IOException {
        KeptModels store = open();
        store.write(MODEL, "AQ==", 0, true);
        for (String name : new String[]{null, "", "/a.glb", "../a.glb", "a/b.glb", "a\\b.glb", ".glb",
                "a.json", "a.glb.part", "a.glb\n", "a".repeat(181) + ".glb"}) {
            assertThrows(IllegalArgumentException.class, () -> store.write(name, "AQ==", 0, true));
            assertThrows(IllegalArgumentException.class, () -> store.existing(Arrays.asList(name)));
            assertThrows(IllegalArgumentException.class, () -> store.delete(Arrays.asList(MODEL, name)));
        }
        for (String data : new String[]{null, "", "AA", "AA!=", "A===", "AAAA\n", "Zh==", "A".repeat(1024 * 1024 + 4)}) {
            assertThrows(IllegalArgumentException.class, () -> store.write("bad.glb", data, 0, true));
        }
        assertEquals(1, store.list().size());
    }

    @Test public void neverFollowsLinkedFilesOrDirectories() throws IOException {
        KeptModels store = open();
        File outside = files.newFile("private");
        File link = new File(files.getRoot(), "scans/" + MODEL);
        Files.createSymbolicLink(link.toPath(), outside.toPath());
        assertTrue(store.list().isEmpty());
        assertThrows(IOException.class, () -> store.existing(Arrays.asList(MODEL)));
        assertThrows(IOException.class, () -> store.delete(Arrays.asList(MODEL)));
        assertThrows(IOException.class, () -> store.write(MODEL, "AQ==", 0, true));
        assertTrue(outside.isFile());
        assertEquals(0, outside.length());
        Files.delete(link.toPath());
        File root = link.getParentFile();
        Files.delete(root.toPath());
        Files.createSymbolicLink(root.toPath(), files.newFolder("elsewhere").toPath());
        assertThrows(IOException.class, this::open);
        assertThrows(IOException.class, () -> store.write(MODEL, "AQ==", 0, true));
    }
}
