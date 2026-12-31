package com.companionintelligence.scan.quest.upload

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import java.net.InetAddress

/** A MockWebServer speaking HTTPS with a throwaway certificate, and a client of the app's kind that trusts it. */
class HttpsTestServer {
    private val address = InetAddress.getByName("localhost")

    // MockWebServer's url() names the server as this computer's hosts file names the address, which is not always
    // localhost: Docker Desktop adds kubernetes.docker.internal for 127.0.0.1.
    private val certificate = HeldCertificate.Builder()
        .addSubjectAlternativeName("localhost")
        .addSubjectAlternativeName("127.0.0.1")
        .addSubjectAlternativeName(address.canonicalHostName)
        .build()
    val server = MockWebServer()
    val client: OkHttpClient

    init {
        val serverCertificates = HandshakeCertificates.Builder().heldCertificate(certificate).build()
        server.useHttps(serverCertificates.sslSocketFactory(), false)
        server.start(address, 0)
        val clientCertificates = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
        client = ScanServerClient.httpsOnlyClientBuilder()
            .sslSocketFactory(clientCertificates.sslSocketFactory(), clientCertificates.trustManager)
            .build()
    }

    private var closed = false

    fun scanClient(path: String = "/") = ScanServerClient(server.url(path), client)

    /** The required fields of tests/fixtures/scan-contract/session-finalize.json. */
    fun finalized(sessionId: String, count: Int) = MockResponse().setHeader("Content-Type", "application/json").setBody(
        """{"sessionId":"$sessionId","keyframeCount":$count,"finalizedAt":"2026-12-02T10:15:31.000Z","glbFilename":null}""",
    )

    fun close() {
        if (closed) return
        closed = true
        server.shutdown()
    }
}
