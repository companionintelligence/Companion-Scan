package com.companionintelligence.scan.aura

import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class WalkStoreTest {
    @get:Rule val storage = TemporaryFolder()
    private val root by lazy { storage.newFolder("walks") }
    private val store by lazy { WalkStore(root) }

    private fun create(): File {
        val d = store.allocate()
        assertTrue(d.mkdir())
        File(d, "kf-00000.jpg").writeBytes(byteArrayOf(1,2,3))
        File(d, "keyframes.jsonl").writeText("{\"file\":\"kf-00000.jpg\"}\n")
        return d
    }

    @Test fun retainsOnlyCommittedPhotosAfterAnInterruption() {
        val d = create()
        File(d,"kf-00001.jpg").writeBytes(byteArrayOf(4))
        File(d,"keyframes.jsonl").appendText("{\"file\":")
        val recovered = store.entries().single()
        assertTrue(recovered.recovered)
        assertEquals("kf-00000.jpg", recovered.photos.single().name)
    }

    @Test fun renameAndRemoveDoNotChangeOtherWalks() {
        val d = create()
        val other = create()
        store.complete(d)
        store.rename(d, "  Kitchen  ")
        assertEquals("Kitchen",store.read(d).title)
        assertFalse(store.read(d).recovered)
        assertEquals(2,store.entries().size)
        store.delete(d)
        assertEquals(other,store.entries().single().dir)
    }

    @Test fun disallowPathsOutsideTheLibrary() {
        val d = create()
        File(d,"keyframes.jsonl").appendText("{\"file\":\"../other.jpg\"}\n")
        assertEquals(1,store.read(d).photos.size)
        assertThrows(IllegalArgumentException::class.java) { store.delete(storage.root) }
        assertTrue(storage.root.exists())
    }

    @Test fun switchingLibrariesNeverAdoptsExistingOfflineOrUnverifiedWalks() {
        val offline = create()
        val other = create()
        val legacy = File(root, other.name)
        check(other.renameTo(legacy))
        val alice = WalkStore.connected(root, "https://scan.test", "alice")
        val bob = WalkStore.connected(root, "https://scan.test", "bob")
        assertTrue(alice.entries().isEmpty())
        assertTrue(bob.entries().isEmpty())
        assertFalse(store.owns(legacy))
        assertThrows(IllegalArgumentException::class.java) { alice.importOffline(legacy) }
        val moved = alice.importOffline(offline)
        assertFalse(store.owns(moved.dir))
        assertThrows(IllegalArgumentException::class.java) { bob.rename(moved.dir, "new") }
        assertThrows(IllegalArgumentException::class.java) { bob.delete(moved.dir) }
        assertThrows(IllegalArgumentException::class.java) { bob.importOffline(moved.dir) }
        assertEquals(moved, WalkStore.connected(root, "https://scan.test", "alice").entries().single())
        assertTrue(legacy.exists())
    }
}
