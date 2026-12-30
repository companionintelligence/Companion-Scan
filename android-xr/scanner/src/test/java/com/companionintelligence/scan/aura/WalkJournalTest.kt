package com.companionintelligence.scan.aura

import com.companionintelligence.scan.quest.pose.PinholeIntrinsics
import com.companionintelligence.scan.quest.pose.RigidPose
import com.companionintelligence.scan.quest.upload.KeyframeMeta
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

class WalkJournalTest {
    @get:Rule val tmp = TemporaryFolder()
    private val lens = PinholeIntrinsics(1440.0, 1440.0, 960.0, 540.0, 1920, 1080)
    private val frame = KeyframeMeta(0, 10.0, 1_800_000_000_000L, RigidPose.IDENTITY, 2, lens, 1920, 1080)
    private val bytes = byteArrayOf(-1, -40, -1, -39)

    @Test fun aPhotoIsReadableByFilenameWhenProgressAdvances() {
        val folder = tmp.newFolder()
        val writer = WalkJournal(folder)
        writer.append(frame, bytes)
        writer.append(frame.copy(index = 1, timestampMs = 520.0), bytes)
        val rows = File(folder, "keyframes.jsonl").readLines()
        assertEquals(2, rows.size)
        assertEquals(rows.size, writer.count)
        rows.forEachIndexed { i, line ->
            val row = Json.parseToJsonElement(line).jsonObject
            val name = row.getValue("file").jsonPrimitive.content
            assertEquals("kf-0000$i.jpg", name)
            assertArrayEquals(bytes, File(folder, name).readBytes())
            assertFalse(File(folder, "$name.tmp").exists())
            assertEquals("2", row.getValue("epoch").toString())
            assertNull(row.getValue("intrinsics").jsonObject["calibrationSource"])
        }
    }

    @Test fun previousWalkCannotBeClobbered() {
        val folder = tmp.newFolder()
        WalkJournal(folder).append(frame, bytes)
        val first = File(folder, "keyframes.jsonl").readText()
        assertThrows(IOException::class.java) { WalkJournal(folder) }
        assertEquals(first, File(folder, "keyframes.jsonl").readText())
    }

    @Test fun noNewOriginOrStaleTimeCanBeAddedToTheSameRoom() {
        val folder = tmp.newFolder()
        val writer = WalkJournal(folder)
        writer.append(frame, bytes)
        for (bad in listOf(frame, frame.copy(index = 1), frame.copy(index = 1, timestampMs = 520.0, epoch = 3))) {
            assertThrows(IllegalArgumentException::class.java) { writer.append(bad, bytes) }
        }
        assertFalse(File(folder, "kf-00001.jpg").exists())
        assertEquals(1, writer.count)
    }

    @Test fun orphanedPhotoDoesNotOverwriteOrPublishMetadata() {
        val folder = tmp.newFolder()
        val writer = WalkJournal(folder)
        val photo = File(folder, "kf-00000.jpg").apply { writeText("keep") }
        assertThrows(IOException::class.java) { writer.append(frame, bytes) }
        assertEquals("keep", photo.readText())
        assertEquals(0, writer.count)
        assertEquals(0L, File(folder, "keyframes.jsonl").length())
    }
}
