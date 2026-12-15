package com.companionintelligence.scan.quest.qr

import android.media.Image
import com.companionintelligence.scan.quest.auth.PairInvite
import com.google.zxing.BinaryBitmap
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.nio.ByteBuffer
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

/** Only active on an explicit Scan QR action. One luma plane at most, in memory only, released after decoding. */
internal class PairQrReader(private val worker: Executor, private val post: (() -> Unit) -> Unit) {
    @Volatile private var listener: ((PairInvite) -> Unit)? = null
    private val busy = AtomicBoolean(false)
    private var nextFrameNs = 0L

    fun start(result: (PairInvite) -> Unit) {
        listener = result
    }

    fun stop() {
        listener = null
    }

    /** Runs on Camera2's thread. The image is closed by the camera when this method returns. */
    fun frame(image: Image) {
        if (listener == null) return
        val y = image.planes[0]
        offer(System.nanoTime(), image.width, image.height, y.buffer, y.rowStride, y.pixelStride)
    }

    internal fun offer(timeNs: Long, width: Int, height: Int, plane: ByteBuffer, stride: Int, pixel: Int) {
        val target = listener ?: return
        if (timeNs < nextFrameNs || !busy.compareAndSet(false, true)) return
        nextFrameNs = timeNs + 250_000_000L
        try {
            val bytes = ByteArray(width * height)
            val input = plane.duplicate()
            val start = input.position()
            for (row in 0 until height) {
                val offset = start + row * stride
                if (pixel == 1) {
                    input.position(offset)
                    input.get(bytes, row * width, width)
                } else {
                    for (column in 0 until width) bytes[row * width + column] = input.get(offset + column * pixel)
                }
            }
            worker.execute {
                try {
                    if (listener !== target) return@execute
                    val source = PlanarYUVLuminanceSource(bytes, width, height, 0, 0, width, height, false)
                    val result = QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)))
                    val invite = PairInvite.fromQr(result.text) ?: return@execute
                    post {
                        if (listener === target) {
                            stop()
                            target(invite)
                        }
                    }
                } catch (_: ReaderException) {
                    // No readable QR yet.
                } finally {
                    bytes.fill(0)
                    busy.set(false)
                }
            }
        } catch (_: RejectedExecutionException) {
            busy.set(false) // Activity shutdown.
        } catch (_: IllegalArgumentException) {
            busy.set(false) // A device returned a shorter plane.
        } catch (_: IndexOutOfBoundsException) {
            busy.set(false)
        } catch (_: java.nio.BufferUnderflowException) {
            busy.set(false)
        }
    }
}
