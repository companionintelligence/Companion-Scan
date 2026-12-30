package com.companionintelligence.scan.quest

import android.app.Instrumentation
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.os.Bundle
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import com.companionintelligence.scan.quest.capture.YuvFrame
import com.companionintelligence.scan.quest.capture.YuvPlane
import com.companionintelligence.scan.quest.vision.OnnxVisionModel
import org.junit.Assume.assumeTrue
import java.io.File
import java.util.Random
import kotlin.math.roundToInt

/*
 * What the instrumented tests share. They run on a plain Android emulator (meta/emulator-tests.sh), where the
 * immersive activity and the Spatial SDK cannot run, so no test starts either.
 */

/** An argument of the run (photoDir, scanServer or scanCert), or null when it was not given. */
internal fun argument(name: String): String? = InstrumentationRegistry.getArguments().getString(name)

/** The app under test. */
internal val app: Context get() = InstrumentationRegistry.getInstrumentation().targetContext

/** A line in the run's output, which am instrument prints, and in logcat. */
internal fun report(line: String) {
    Log.i("EmulatorTest", line)
    InstrumentationRegistry.getInstrumentation()
        .sendStatus(0, Bundle().apply { putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n$line") })
}

/** Runs [work] and reports how long [what] took. */
internal fun <T> timed(what: String, work: () -> T): T {
    val started = System.nanoTime()
    val result = work()
    report("$what: ${(System.nanoTime() - started) / 1_000_000} ms")
    return result
}

/** Skips the test, saying why in the output, unless [condition] holds. */
internal fun requireOrSkip(condition: Boolean, why: String) {
    if (!condition) report("skipped: $why")
    assumeTrue(why, condition)
}

/** [name] from the photo folder the run was given (no photo is in the repository), or null. */
internal fun optionalPhoto(name: String): Bitmap? = argument("photoDir")?.let { File(it, name) }?.takeIf { it.isFile }
    ?.let { requireNotNull(BitmapFactory.decodeFile(it.path)) { "$name could not be decoded" } }

/** As [optionalPhoto], skipping the test without it. */
internal fun photo(name: String): Bitmap {
    val found = optionalPhoto(name)
    requireOrSkip(found != null, "no $name (meta/emulator-tests.sh --photos)")
    return found!!
}

/** A [width] by [height] bitmap drawn by [draw]. */
internal fun picture(width: Int, height: Int, draw: Canvas.() -> Unit): Bitmap =
    Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { Canvas(it).draw() }

/** Flat and patterned pictures with nothing in them. */
internal fun patterns(width: Int, height: Int): List<Pair<String, Bitmap>> {
    val random = Random(7)
    val noise = IntArray(width * height) { random.nextInt() or Color.BLACK }
    val (right, bottom) = width.toFloat() to height.toFloat()
    val fade = LinearGradient(0f, 0f, right, bottom, Color.BLUE, Color.YELLOW, Shader.TileMode.CLAMP)
    fun squares(across: Int, down: Int) = picture(width, height) {
        drawColor(Color.WHITE)
        val paint = Paint().apply { color = Color.BLACK }
        for (row in 0 until down) for (col in 0 until across) {
            if ((row + col) % 2 == 0) continue
            drawRect(
                col * width / across.toFloat(), row * height / down.toFloat(),
                (col + 1) * width / across.toFloat(), (row + 1) * height / down.toFloat(), paint,
            )
        }
    }
    return listOf(
        "black" to picture(width, height) { drawColor(Color.BLACK) },
        "gray" to picture(width, height) { drawColor(Color.GRAY) },
        "white" to picture(width, height) { drawColor(Color.WHITE) },
        "gradient" to picture(width, height) { drawPaint(Paint().apply { shader = fade }) },
        "checkerboard" to squares(8, 6),
        "stripes" to squares(32, 1),
        "noise" to Bitmap.createBitmap(noise, width, height, Bitmap.Config.ARGB_8888),
    )
}

/**
 * [picture] as a YUV_420_888 frame stamped [realtimeNs], laid out as a camera may hand it out: full-range BT.601,
 * [padding] spare bytes after each row but a plane's last, holding noise so that a copy that reads them shows, and
 * chroma planar ([chromaPixelStride] 1) or interleaved (2, V first when [vFirst]).
 */
internal fun yuvFrame(
    picture: Bitmap, chromaPixelStride: Int = 2, vFirst: Boolean = false, padding: Int = 0, realtimeNs: Long = 0,
): YuvFrame {
    val width = picture.width / 2 * 2
    val height = picture.height / 2 * 2
    val argb = IntArray(width * height)
    picture.getPixels(argb, 0, width, 0, 0, width, height)
    fun noise(size: Int) = ByteArray(size) { (it * 89 + 41).toByte() }
    fun level(value: Double) = value.roundToInt().coerceIn(0, 255).toByte()

    val yStride = width + padding
    val y = noise(yStride * (height - 1) + width)
    for (row in 0 until height) for (col in 0 until width) {
        val p = argb[row * width + col]
        y[row * yStride + col] = level(0.299 * Color.red(p) + 0.587 * Color.green(p) + 0.114 * Color.blue(p))
    }

    val chromaWidth = width / 2
    val chromaHeight = height / 2
    val stride = chromaWidth * chromaPixelStride + padding
    val interleaved = chromaPixelStride == 2
    val uBuffer = noise(stride * chromaHeight)
    // Interleaved, U and V are two views of one buffer, a byte apart.
    val vBuffer = if (interleaved) uBuffer else noise(stride * chromaHeight)
    val uStart = if (interleaved && vFirst) 1 else 0
    val vStart = if (interleaved && !vFirst) 1 else 0
    for (row in 0 until chromaHeight) for (col in 0 until chromaWidth) {
        // The sums over the 2×2 block this chroma sample stands for.
        var r = 0
        var g = 0
        var b = 0
        for (i in 0 until 4) {
            val p = argb[(2 * row + i / 2) * width + 2 * col + i % 2]
            r += Color.red(p)
            g += Color.green(p)
            b += Color.blue(p)
        }
        val at = row * stride + col * chromaPixelStride
        uBuffer[at + uStart] = level(128 + (-0.168736 * r - 0.331264 * g + 0.5 * b) / 4)
        vBuffer[at + vStart] = level(128 + (0.5 * r - 0.418688 * g - 0.081312 * b) / 4)
    }
    val length = stride * (chromaHeight - 1) + (chromaWidth - 1) * chromaPixelStride + 1
    fun chroma(all: ByteArray, start: Int) =
        YuvPlane(all.copyOfRange(start, start + length), stride, chromaPixelStride)
    return YuvFrame(
        width, height, realtimeNs, realtimeNs,
        YuvPlane(y, yStride, 1), chroma(uBuffer, uStart), chroma(vBuffer, vStart),
    )
}

/** The app's detector as ImmersiveActivity opens it, but beside a folder with no other model in it. */
internal fun bundledDetector() = OnnxVisionModel(File(app.cacheDir, "no-models")) {
    app.assets.open("nanodet.onnx").use { it.readBytes() }
}

/** The detector's names for a cup-like thing. */
internal val CUPS = setOf("cup", "wine glass", "bowl")
