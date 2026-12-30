package com.companionintelligence.scan.aura

import android.media.Image
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import com.companionintelligence.scan.androidxr.probe.AuraCamera
import com.companionintelligence.scan.androidxr.probe.CameraChoice
import com.companionintelligence.scan.androidxr.probe.CameraFacts
import com.companionintelligence.scan.androidxr.probe.CaptureTiming
import com.companionintelligence.scan.quest.capture.RateGate
import com.companionintelligence.scan.quest.pose.CameraClock
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.net.URI
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

/** Only the canonical Scan invitation can enter review. No QR can navigate or sign in by itself. */
internal class AuraInvite private constructor(val origin: String, val code: String) {
    companion object {
        private val qr = Regex("""https://([a-z0-9.\[\]:-]{1,261})/pair\.html#([A-Za-z0-9_-]{43})""")

        fun parse(text: String): AuraInvite? {
            val (_, authority, code) = qr.matchEntire(text)?.groupValues ?: return null
            val origin = "https://$authority"
            val uri = runCatching { URI(AuraServer(origin).origin) }.getOrNull() ?: return null
            val host = uri.host ?: return null
            // Require the exact origin the browser would encode, including a non-default port.
            if (uri.port == 443 || host.length > 253 || host.endsWith('.')) return null
            if (authority != host + if (uri.port == -1) "" else ":${uri.port}") return null
            if (!host.startsWith('[')) {
                val labels = host.split('.')
                if (labels.any { it.length !in 1..63 || it.startsWith('-') || it.endsWith('-') }) return null
                // Reject alternate spellings of IPv4 that browser and platform resolvers may read differently.
                if (labels.last().all(Char::isDigit) || labels.last().startsWith("0x")) {
                    if (labels.size != 4 || labels.any {
                        val value = it.toIntOrNull()
                        value == null || value !in 0..255 || value.toString() != it
                    }) return null
                }
            }
            return AuraInvite(origin, code)
        }

        /** Copy the visible Y samples while Camera2 owns the underlying image. */
        fun copyLuma(input: ByteBuffer, width: Int, height: Int, stride: Int, step: Int): ByteArray? {
            if (width !in 1..4096 || height !in 1..4096 || step <= 0 || stride <= 0) return null
            val rowBytes = (width - 1L) * step + 1L
            if (rowBytes > stride || (height - 1L) * stride + rowBytes > input.remaining()) return null
            val src = input.duplicate()
            val start = src.position()
            val out = ByteArray(width * height)
            for (y in 0 until height) {
                val offset = start + y * stride
                if (step == 1) {
                    src.position(offset)
                    src.get(out, y * width, width)
                } else {
                    for (x in 0 until width) out[y * width + x] = src.get(offset + x * step)
                }
            }
            return out
        }

        fun decode(bytes: ByteArray, width: Int, height: Int): AuraInvite? = try {
            val source = PlanarYUVLuminanceSource(bytes, width, height, 0, 0, width, height, false)
            val bitmap = BinaryBitmap(HybridBinarizer(source))
            val result = try {
                QRCodeReader().decode(bitmap, mapOf(DecodeHintType.TRY_HARDER to true))
            } catch (_: ReaderException) {
                // A square code can fill a frame without perspective or other finder marks.
                QRCodeReader().decode(bitmap, mapOf(DecodeHintType.PURE_BARCODE to true))
            }
            parse(result.text)
        } catch (_: ReaderException) {
            null
        } catch (_: IllegalArgumentException) {
            // Malformed QR payloads must not abort the active camera session.
            null
        } finally {
            bytes.fill(0)
        }
    }
}

/** One user-initiated attempt. The Activity grants camera access and confirms the destination separately. */
class AuraQr(
    private val activity: ComponentActivity,
    private val onInvite: (origin: String, code: String) -> Unit,
    private val onError: (String) -> Unit,
) : AuraCamera.Listener {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "aura-pair") }
    private val gate = RateGate(250_000_000L)
    private val busy = AtomicBoolean()
    @Volatile private var closed = false
    private var camera: AuraCamera? = null
    private val timeout = Runnable { fail("No sign-in QR found. Try a fresh code or enter the letters instead.") }

    fun start() {
        if (camera != null || closed) return
        main.postDelayed(timeout, 30_000L)
        try {
            camera = AuraCamera(activity, this)
            camera?.open(CameraChoice.DEFAULT_SIZE)
        } catch (_: RuntimeException) {
            fail("Camera unavailable. Enter the sign-in letters instead.")
        }
    }

    fun stop() {
        if (closed) return
        closed = true
        main.removeCallbacks(timeout)
        camera?.shutdown()
        camera = null
        worker.shutdown()
    }

    private fun fail(message: String) {
        if (closed) return
        stop()
        onError(message)
    }

    override fun onCameraOpened(facts: CameraFacts, clock: CameraClock) = Unit
    override fun onCaptureTiming(timing: CaptureTiming) = Unit
    override fun onCameraState(message: String, isError: Boolean) {
        if (isError) main.post { fail("Camera unavailable. Enter the sign-in letters instead.") }
    }

    override fun onCameraFrame(image: Image, frameRealtimeNs: Long, arrivalRealtimeNs: Long) {
        if (closed || !gate.due(arrivalRealtimeNs) || !busy.compareAndSet(false, true)) return
        var queued = false
        try {
            val y = image.planes.firstOrNull() ?: return
            val w = image.width
            val h = image.height
            val bytes = AuraInvite.copyLuma(y.buffer, w, h, y.rowStride, y.pixelStride) ?: return
            try {
                worker.execute {
                    try {
                        if (!closed) {
                            val invite = AuraInvite.decode(bytes, w, h) ?: return@execute
                            main.post {
                                if (!closed) {
                                    stop()
                                    onInvite(invite.origin, invite.code)
                                }
                            }
                        } else bytes.fill(0)
                    } finally {
                        busy.set(false)
                    }
                }
                queued = true
            } catch (_: RejectedExecutionException) {
                bytes.fill(0)
            }
        } finally {
            if (!queued) busy.set(false)
        }
    }
}
