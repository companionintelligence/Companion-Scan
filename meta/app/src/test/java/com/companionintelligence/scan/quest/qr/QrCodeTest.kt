package com.companionintelligence.scan.quest.qr

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.MessageDigest

/**
 * The Kotlin port of Project Nayuki's QR Code generator (QrCode.kt) against the matrices the TypeScript original makes:
 * every module of every vector, bit for bit. The vectors are companion-unity's (Tests/Fixtures~/qr-golden at 2b99aa8),
 * copied unchanged into src/test/resources/qr-golden, so the C# port and this one answer to the same file.
 */
class QrCodeTest {
    @Test
    fun theGoldenFileIsTheOneGenerated() {
        // Line ends are normalised first, as companion-unity's test does, so a CRLF checkout still matches.
        val text = goldenText().replace("\r\n", "\n")
        val sum = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        assertEquals("golden.txt changed: copy it again from companion-unity and update the sum", GOLDEN_SHA256, sum)
    }

    @Test
    fun theGoldenFileHasTheNamedVectorsEveryMaskAndEveryLevel() {
        assertEquals(18, golden.size)
        assertEquals("HELLO WORLD", named("hello-world-m").text)
        assertEquals(VERIFICATION_URI, named("verification-uri-m").text)
        assertTrue(golden.map { it.version }.toSet().containsAll(listOf(1, 5, 7, 10)))
        assertEquals((0..7).toSet(), golden.map { it.resultMask }.toSet())
        assertEquals(QrEcc.entries.toSet(), golden.map { it.resultEcc }.toSet())
    }

    @Test
    fun thePortMatchesTheTypeScriptBitForBit() {
        for (v in golden) {
            val code = QrCode.encodeBytes(v.text.toByteArray(Charsets.UTF_8), v.ecc, mask = v.mask, boostEcl = v.boost)
            assertEquals("${v.name}: version", v.version, code.version)
            assertEquals("${v.name}: size", v.size, code.size)
            assertEquals("${v.name}: level", v.resultEcc, code.errorCorrection)
            assertEquals("${v.name}: mask (the automatic choice runs the penalty score)", v.resultMask, code.mask)
            var wrong = 0
            var first: String? = null
            for (y in 0 until v.size) {
                for (x in 0 until v.size) {
                    if (code.getModule(x, y) == v.dark(x, y)) continue
                    wrong++
                    if (first == null) first = "($x, $y)"
                }
            }
            assertEquals("${v.name}: $wrong modules differ, the first at $first", 0, wrong)
        }
    }

    @Test
    fun encodeTextIsByteModeOfTheUtf8BytesWithTheBoost() {
        val boosted = named("hello-world-m-boost")
        val code = QrCode.encodeText("HELLO WORLD", QrEcc.MEDIUM)
        assertEquals("M is raised to Q: the data still fits version 1", boosted.resultEcc, code.errorCorrection)
        for (y in 0 until code.size) for (x in 0 until code.size) assertEquals(boosted.dark(x, y), code.getModule(x, y))
        val utf8 = named("utf8-m")
        assertEquals(utf8.version, QrCode.encodeText(utf8.text, QrEcc.MEDIUM).version)
    }

    @Test
    fun eachVersionUpToTenHoldsItsCapacityAtMedium() {
        // The largest byte count each version holds at M, from ISO/IEC 18004's table.
        val capacities = intArrayOf(14, 26, 42, 62, 84, 106, 122, 152, 180, 213)
        for ((i, capacity) in capacities.withIndex()) {
            val version = i + 1
            val full = ByteArray(capacity) { (it * 37 + 11).toByte() }
            val code = QrCode.encodeBytes(full, QrEcc.MEDIUM, boostEcl = false)
            assertEquals("$capacity bytes", version, code.version)
            assertEquals(version * 4 + 17, code.size)
            assertEquals("one byte more needs the next version", version + 1, QrCode.encodeBytes(ByteArray(capacity + 1), QrEcc.MEDIUM, boostEcl = false).version)
            assertThrows(IllegalArgumentException::class.java) {
                QrCode.encodeBytes(ByteArray(capacity + 1), QrEcc.MEDIUM, maxVersion = version, boostEcl = false)
            }
        }
    }

    @Test
    fun theFindersTimingAndDarkModuleAreWhereTheStandardPutsThem() {
        val code = QrCode.encodeBytes(VERIFICATION_URI.toByteArray(), QrEcc.MEDIUM, boostEcl = false)
        val n = code.size
        for ((cx, cy) in listOf(3 to 3, n - 4 to 3, 3 to n - 4)) {
            assertTrue("a finder's centre is dark", code.getModule(cx, cy))
            assertTrue("and its outer ring", code.getModule(cx - 3, cy - 3))
            assertFalse("with a light ring between", code.getModule(cx - 2, cy - 2))
        }
        for (i in 8 until n - 8) assertEquals("the timing pattern alternates", i % 2 == 0, code.getModule(i, 6))
        assertTrue("the dark module", code.getModule(8, n - 8))
        assertFalse("outside the symbol is light", code.getModule(-1, 0))
        assertFalse(code.getModule(n, n))
    }

    @Test
    fun tooMuchDataThrowsAndBadArgumentsAreRefused() {
        assertThrows(IllegalArgumentException::class.java) { QrCode.encodeBytes(ByteArray(2332), QrEcc.MEDIUM) }
        assertEquals("2331 bytes fill version 40 at M", 40, QrCode.encodeBytes(ByteArray(2331), QrEcc.MEDIUM, boostEcl = false).version)
        assertThrows(IllegalArgumentException::class.java) { QrCode.encodeBytes(ByteArray(1), QrEcc.MEDIUM, mask = 8) }
        assertThrows(IllegalArgumentException::class.java) { QrCode.encodeBytes(ByteArray(1), QrEcc.MEDIUM, minVersion = 0) }
    }

    /** One vector of golden.txt. */
    private class Vector(
        val name: String,
        val text: String,
        val ecc: QrEcc,
        val boost: Boolean,
        val mask: Int,
        val version: Int,
        val resultEcc: QrEcc,
        val resultMask: Int,
        val size: Int,
        val rows: List<String>,
    ) {
        fun dark(x: Int, y: Int) = rows[y][x] == '#'
    }

    private companion object {
        const val GOLDEN_SHA256 = "59d91771d6b1529ff28d13cd0dd1c0233601b723cc2a081c676899c78e92cdaa"
        const val VERIFICATION_URI = "https://scan.example.org:5173/authenticate/device?user_code=WDJBMJHT"

        fun goldenText(): String {
            val stream = QrCodeTest::class.java.classLoader!!.getResourceAsStream("qr-golden/golden.txt")
                ?: error("qr-golden/golden.txt is not on the test classpath")
            return stream.use { it.readBytes().toString(Charsets.UTF_8) }
        }

        val golden: List<Vector> by lazy { parse(goldenText().replace("\r\n", "\n")) }

        fun named(name: String) = golden.single { it.name == name }

        fun level(letter: String) = when (letter) {
            "L" -> QrEcc.LOW
            "M" -> QrEcc.MEDIUM
            "Q" -> QrEcc.QUARTILE
            "H" -> QrEcc.HIGH
            else -> error("unknown level $letter")
        }

        /** "vector <name>", "<field> <value>" lines, the size's rows of "#" and ".", then "end". "#" lines are notes. */
        fun parse(text: String): List<Vector> {
            val vectors = ArrayList<Vector>()
            val lines = text.split('\n').iterator()
            while (lines.hasNext()) {
                val line = lines.next()
                if (!line.startsWith("vector ")) continue
                val fields = HashMap<String, String>()
                var rows = ArrayList<String>()
                while (true) {
                    val next = lines.next()
                    if (next == "end") break
                    if (next.isNotEmpty() && next.all { it == '#' || it == '.' }) {
                        rows += next
                    } else {
                        val space = next.indexOf(' ')
                        fields[next.substring(0, space)] = next.substring(space + 1)
                    }
                }
                val size = fields.getValue("size").toInt()
                check(rows.size == size && rows.all { it.length == size }) { "${line}: the rows are not $size by $size" }
                vectors += Vector(
                    name = line.removePrefix("vector "),
                    text = fields.getValue("text"),
                    ecc = level(fields.getValue("ecc")),
                    boost = fields.getValue("boost").toBooleanStrict(),
                    mask = fields.getValue("mask").toInt(),
                    version = fields.getValue("version").toInt(),
                    resultEcc = level(fields.getValue("result-ecc")),
                    resultMask = fields.getValue("result-mask").toInt(),
                    size = size,
                    rows = rows,
                )
                rows = ArrayList()
            }
            return vectors
        }
    }
}
