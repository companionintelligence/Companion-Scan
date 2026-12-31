package com.companionintelligence.local

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkInfo
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowConnectivityManager
import org.robolectric.shadows.ShadowNetworkInfo

/** The optional model's download, shared by the phone and the headset. No test here opens a connection. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LocalNamesTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    /** As in a new process. LocalNames.get keeps one instance for the life of the old one. */
    private fun launch(): LocalNames = LocalNames::class.java.getDeclaredConstructor(Context::class.java)
        .apply { isAccessible = true }.newInstance(context)

    @Suppress("UNCHECKED_CAST")
    private fun <T> LocalNames.held(name: String) =
        LocalNames::class.java.getDeclaredField(name).apply { isAccessible = true }.get(this) as T

    private fun connect(type: Int) = shadowOf(context.getSystemService(ConnectivityManager::class.java)).run {
        setDefaultNetworkActive(true)
        setActiveNetworkInfo(ShadowNetworkInfo.newInstance(
            NetworkInfo.DetailedState.CONNECTED, type, 0, true, NetworkInfo.State.CONNECTED))
    }

    /** Keeps the worker occupied, so that a download is queued at most, and drops the queue at the end. */
    private fun withoutDownloading(check: (LocalNames) -> Unit) {
        val names = launch()
        val worker = names.held<ExecutorService>("worker")
        worker.execute { runCatching { CountDownLatch(1).await() } }
        try { check(names) } finally { worker.shutdownNow() }
    }

    @Test
    fun whatADownloadLeftBehindIsClearedAtTheNextStart() {
        val model = launch().held<File>("model")
        val part = File(model.path + ".part").apply { writeBytes(ByteArray(64)) }
        model.writeText("kept")
        val names = launch()
        // One thread runs everything in order, so this waits for the constructor's own work.
        names.held<ExecutorService>("worker").submit {}.get(30, TimeUnit.SECONDS)
        assertFalse("the partial download is gone", part.exists())
        assertTrue("the model stays", model.exists())
        assertEquals("Download", names.action())
        model.delete()
    }

    @Test
    fun aConnectionThatMayCostMoneyIsAskedAboutFirst() {
        connect(ConnectivityManager.TYPE_MOBILE)
        withoutDownloading { names ->
            assertEquals("Download", names.action())
            names.manage()
            assertEquals("Download anyway", names.action())
            assertEquals("You may pay for data on this connection. The download is 2.48 GB.", names.status())
            // Back on Wi-Fi there is nothing left to ask.
            connect(ConnectivityManager.TYPE_WIFI)
            assertEquals("Download", names.action())
            assertEquals("Optional · 2.48 GB", names.status())
            connect(ConnectivityManager.TYPE_MOBILE)
            names.manage()
            assertEquals("Cancel", names.action())
            assertEquals("Downloading…", names.status())
        }
    }

    @Test
    fun wiFiDownloadsAtOnce() {
        connect(ConnectivityManager.TYPE_WIFI)
        withoutDownloading { names ->
            names.manage()
            assertEquals("Cancel", names.action())
        }
    }

    /** The Quest app gives up ACCESS_NETWORK_STATE, so Android refuses the question there. */
    @Implements(ConnectivityManager::class)
    class RefusingNetwork : ShadowConnectivityManager() {
        @Implementation
        override fun isActiveNetworkMetered(): Boolean = throw SecurityException("needs ACCESS_NETWORK_STATE")
    }

    @Test
    @Config(sdk = [34], shadows = [RefusingNetwork::class])
    fun withoutThePermissionToAskItDownloadsAtOnce() {
        withoutDownloading { names ->
            names.manage()
            assertEquals("Cancel", names.action())
            assertEquals("Downloading…", names.status())
        }
    }
}
