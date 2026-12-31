package com.companionintelligence.scan;

import static org.junit.Assert.*;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Base64;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class ScanExportFilesTest {
    @Rule public final TemporaryFolder cache = new TemporaryFolder();

    private File prepare(String name, String data) throws IOException {
        return ScanExportFiles.prepare(cache.getRoot(), name, data, Base64.getDecoder()::decode);
    }

    @Test public void sharesNeverOverwriteOneAnother() throws IOException {
        File first = prepare("room_1-2.glb", "AAECAw==");
        File second = prepare("room_1-2.glb", "+/8=");
        assertNotEquals(first.getParent(), second.getParent());
        assertEquals("ScanSimulationExports", first.getParentFile().getParentFile().getName());
        assertEquals("room_1-2.glb", first.getName());
        assertArrayEquals(new byte[] {0, 1, 2, 3}, Files.readAllBytes(first.toPath()));
        assertArrayEquals(new byte[] {-5, -1}, Files.readAllBytes(second.toPath()));
        assertTrue(prepare("x".repeat(180) + ".json", "e30=").isFile());
    }

    @Test public void takesEveryKindOfFileTheServerMakes() throws IOException {
        for (String ending : "glb json geojson las svg ifc dxf ply sog zip md fbx usdz".split(" ")) {
            assertEquals("Hall-1." + ending, prepare("Hall-1." + ending, "AAAA").getName());
        }
    }

    @Test public void takesTheFrameAndVideoOfARoomTour() throws IOException {
        for (String name : new String[] {"room-tour.png", "room-tour.mp4", "room-tour.webm"}) {
            assertEquals(name, prepare(name, "AAAA").getName());
        }
    }

    @Test public void rejectsPathsExtensionsAndMalformedPayloadsBeforeWriting() {
        for (String name : new String[] {null, "", ".json", "../a.glb", "/a.glb", "a/b.json", "a\\b.json",
                "a.b.glb", "a.GLB", "a.JSON", "a.apk", "a.html", "a.glb\n", "x".repeat(181) + ".json"}) {
            assertThrows(IllegalArgumentException.class, () -> prepare(name, "e30="));
        }
        for (String data : new String[] {null, "", "=", "AA", "A===", "AA=+", "AAA\n", "AA-_", "AAAA====",
                "e31=", "Zh==", "data:application/json;base64,e30="}) {
            assertThrows(IllegalArgumentException.class, () -> prepare("a.json", data));
        }
        assertFalse(new File(cache.getRoot(), "ScanSimulationExports").exists());
    }

    @Test public void enforcesTheDecodedBoundaryEvenWhenEncodedLengthsMatch() throws IOException {
        int limit = 32 * 1024 * 1024;
        int encodedLength = (limit + 2) / 3 * 4;
        assertThrows(IllegalArgumentException.class, () -> prepare("a.glb", "A".repeat(encodedLength)));
        assertEquals(limit, prepare("a.glb", "A".repeat(encodedLength - 1) + "=").length());
    }

    @Test public void reapsOnlyExpiredExports() throws IOException {
        File expired = prepare("old.json", "e30=").getParentFile();
        File fresh = prepare("new.json", "e30=");
        assertTrue(expired.setLastModified(System.currentTimeMillis() - TimeUnit.HOURS.toMillis(25)));
        prepare("again.glb", "AAAA");
        assertFalse(expired.exists());
        assertTrue(fresh.isFile());
    }

    @Test public void reapingDoesNotFollowLinkedDirectories() throws IOException {
        File root = prepare("new.json", "e30=").getParentFile().getParentFile();
        File other = cache.newFolder("other");
        File protectedFile = new File(other, "keep.glb");
        assertTrue(protectedFile.createNewFile());
        TestLinks.symbolicLink(new File(root, UUID.randomUUID().toString()), other);
        assertTrue(other.setLastModified(System.currentTimeMillis() - TimeUnit.HOURS.toMillis(25)));
        prepare("again.glb", "AAAA");
        assertTrue(protectedFile.isFile());
    }
}
