package com.companionintelligence.scan.quest.upload

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Paint
import android.os.SystemClock
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.companionintelligence.scan.quest.argument
import com.companionintelligence.scan.quest.auth.SentAs
import com.companionintelligence.scan.quest.capture.ObjectCrop
import com.companionintelligence.scan.quest.optionalPhoto
import com.companionintelligence.scan.quest.picture
import com.companionintelligence.scan.quest.report
import com.companionintelligence.scan.quest.requireOrSkip
import com.companionintelligence.scan.quest.vision.PixelRegion
import com.companionintelligence.scan.quest.yuvFrame
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.OkHttpClient
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/**
 * A pinched object's picture sent to a real Scan server over HTTPS, trusting only the certificate the run was given.
 * The app's own manifest and trust are left as they are.
 */
@RunWith(AndroidJUnit4::class)
class ObjectDescriberDeviceTest {
    @Test
    fun theServerNamesACupsPicture() {
        val server = argument("scanServer")
        val certificate = argument("scanCert")
        requireOrSkip(server != null && certificate != null, "no Scan server (meta/emulator-tests.sh --server, --cert)")
        val base = (ServerAddress.parse(server!!) as? ServerAddress.Parsed.Ok)?.baseUrl
            ?: throw AssertionError("not an https server address")
        val client = trustingOnly(Base64.decode(certificate!!, Base64.DEFAULT))
        val jpeg = cupPicture()
        val answer = ArrayBlockingQueue<Described>(1)
        val started = SystemClock.elapsedRealtime()
        ObjectDescriber(client).describe(SentAs(base.toString(), account = null), "cup", jpeg) { answer.offer(it) }
        val reply = answer.poll(120, TimeUnit.SECONDS)
        report("describe of a ${jpeg.size}-byte picture: ${SystemClock.elapsedRealtime() - started} ms")
        val named = reply as? Described.Named ?: throw AssertionError("expected a name, got $reply")
        report("named \"${named.name}\", fact: ${named.fact}")
    }

    /** The coffee photo, or a drawn mug without one, compressed as a pinched object's picture is. */
    private fun cupPicture(): ByteArray {
        val frame = yuvFrame(optionalPhoto("coffee.png") ?: mug())
        return requireNotNull(ObjectCrop.encode(frame, PixelRegion(0, 0, frame.width, frame.height)))
    }

    private fun mug(): Bitmap = picture(640, 480) {
        drawColor(Color.rgb(150, 105, 65))
        val china = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(235, 235, 240) }
        val handle = Paint(china).apply {
            style = Paint.Style.STROKE
            strokeWidth = 32f
        }
        drawArc(360f, 180f, 490f, 320f, -90f, 180f, false, handle)
        drawRoundRect(200f, 130f, 420f, 390f, 30f, 30f, china)
        drawOval(200f, 100f, 420f, 165f, china)
        drawOval(215f, 112f, 405f, 155f, Paint(china).apply { color = Color.rgb(90, 50, 25) })
    }

    /** The app's HTTPS-only client, trusting [pem] and no other certificate. */
    private fun trustingOnly(pem: ByteArray): OkHttpClient {
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            val certificate = CertificateFactory.getInstance("X.509").generateCertificate(pem.inputStream())
            setCertificateEntry("scan-server", certificate)
        }
        val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        factory.init(store)
        val trust = factory.trustManagers.filterIsInstance<X509TrustManager>().single()
        val tls = SSLContext.getInstance("TLS")
        tls.init(null, arrayOf<TrustManager>(trust), null)
        return ScanServerClient.httpsOnlyClientBuilder().sslSocketFactory(tls.socketFactory, trust)
            // The app says only that it could not reach the server; the run says why.
            .eventListener(object : EventListener() {
                override fun callFailed(call: Call, ioe: IOException) = report("the request failed: $ioe")
            })
            .build()
    }
}
