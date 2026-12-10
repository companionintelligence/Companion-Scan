/*
 * QR Code generator library, ported to Kotlin for Scan for Quest from the TypeScript version
 *
 * Copyright (c) Project Nayuki. (MIT License)
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 * - The above copyright notice and this permission notice shall be included in
 *   all copies or substantial portions of the Software.
 * - The Software is provided "as is", without warranty of any kind, express or
 *   implied, including but not limited to the warranties of merchantability,
 *   fitness for a particular purpose and noninfringement. In no event shall the
 *   authors or copyright holders be liable for any claim, damages or other
 *   liability, whether in an action of contract, tort or otherwise, arising from,
 *   out of or in connection with the Software or the use or other dealings in the
 *   Software.
 */

// Ported from nayuki/QR-Code-generator, typescript-javascript/qrcodegen.ts, as Companion-Scan vendors it unchanged
// (src/third-party/qrcodegen/qrcodegen.ts), and as companion-unity's core ports it to C#
// (Packages/com.companionintelligence.core/Runtime/Shared/Qr/QrCode.cs), so Scan's clients draw the same symbol for the
// same address. What the port keeps and leaves out, as the C# port does:
//  - Kept: byte mode, all four error correction levels, versions 1 to 40, the automatic or forced mask with Nayuki's
//    penalty score, the format and version bits, and the ECC boost (encodeSegments' boostEcl), all as in the source.
//  - Left out: the numeric, alphanumeric, kanji and ECI segment modes, and mixing segments. A URL goes in byte mode.
// QrCodeTest checks the port against every module of the matrices companion-unity dumped from the TypeScript
// (src/test/resources/qr-golden/golden.txt, copied from its Tests/Fixtures~/qr-golden).

package com.companionintelligence.scan.quest.qr

import kotlin.math.abs
import kotlin.math.min

/** The error correction level of a QR Code: how much of the symbol may be lost and still read. [formatBits] go in the symbol. */
enum class QrEcc(val formatBits: Int) {
    /** About 7 % of the codewords may be wrong. */
    LOW(1),

    /** About 15 %. */
    MEDIUM(0),

    /** About 25 %. */
    QUARTILE(3),

    /** About 30 %. */
    HIGH(2),
}

/**
 * A QR Code symbol (Model 2, ISO/IEC 18004): an immutable square grid of dark and light modules. Make one with [encodeText]
 * or [encodeBytes]; read it with [getModule]. The panel draws it (QrDrawable) beside the sign-in code.
 */
class QrCode private constructor(
    /** The version, 1 to 40, which sets the size. */
    val version: Int,
    /** The level the symbol has: the level asked for, or higher when the boost raised it. */
    val errorCorrection: QrEcc,
    dataCodewords: IntArray,
    askedMask: Int,
) {
    /** Modules on a side: `version * 4 + 17`, 21 to 177. The quiet zone around the symbol is not counted. */
    val size: Int = version * 4 + 17

    /** The mask pattern used, 0 to 7. */
    val mask: Int

    private val modules = Array(size) { BooleanArray(size) }
    private val isFunction = Array(size) { BooleanArray(size) }

    init {
        require(version in MIN_VERSION..MAX_VERSION) { "Version value out of range" }
        require(askedMask in -1..7) { "Mask value out of range" }
        drawFunctionPatterns()
        drawCodewords(addEccAndInterleave(dataCodewords))
        var chosen = askedMask
        if (chosen == -1) {
            // The mask with the lowest penalty, the lower mask on a tie.
            var minPenalty = Int.MAX_VALUE
            for (i in 0 until 8) {
                applyMask(i)
                drawFormatBits(i)
                val penalty = penaltyScore()
                if (penalty < minPenalty) {
                    chosen = i
                    minPenalty = penalty
                }
                applyMask(i) // XOR undoes it
            }
        }
        mask = chosen
        applyMask(chosen)
        drawFormatBits(chosen)
    }

    /** True for a dark module; false for a light one and for any coordinate outside the symbol. */
    fun getModule(x: Int, y: Int): Boolean = x in 0 until size && y in 0 until size && modules[y][x]

    private fun drawFunctionPatterns() {
        for (i in 0 until size) {
            setFunctionModule(6, i, i % 2 == 0)
            setFunctionModule(i, 6, i % 2 == 0)
        }
        drawFinderPattern(3, 3)
        drawFinderPattern(size - 4, 3)
        drawFinderPattern(3, size - 4)
        val positions = alignmentPatternPositions()
        val count = positions.size
        for (i in 0 until count) {
            for (j in 0 until count) {
                // The three corners the finder patterns hold get none.
                if (!(i == 0 && j == 0 || i == 0 && j == count - 1 || i == count - 1 && j == 0)) {
                    drawAlignmentPattern(positions[i], positions[j])
                }
            }
        }
        drawFormatBits(0) // a placeholder, drawn again with the mask chosen
        drawVersion()
    }

    private fun drawFormatBits(mask: Int) {
        val data = errorCorrection.formatBits shl 3 or mask
        var rem = data
        repeat(10) { rem = (rem shl 1) xor ((rem ushr 9) * 0x537) }
        val bits = (data shl 10 or rem) xor 0x5412
        for (i in 0..5) setFunctionModule(8, i, bit(bits, i))
        setFunctionModule(8, 7, bit(bits, 6))
        setFunctionModule(8, 8, bit(bits, 7))
        setFunctionModule(7, 8, bit(bits, 8))
        for (i in 9 until 15) setFunctionModule(14 - i, 8, bit(bits, i))
        for (i in 0 until 8) setFunctionModule(size - 1 - i, 8, bit(bits, i))
        for (i in 8 until 15) setFunctionModule(8, size - 15 + i, bit(bits, i))
        setFunctionModule(8, size - 8, true) // always dark
    }

    private fun drawVersion() {
        if (version < 7) return
        var rem = version
        repeat(12) { rem = (rem shl 1) xor ((rem ushr 11) * 0x1F25) }
        val bits = version shl 12 or rem
        for (i in 0 until 18) {
            val dark = bit(bits, i)
            val a = size - 11 + i % 3
            val b = i / 3
            setFunctionModule(a, b, dark)
            setFunctionModule(b, a, dark)
        }
    }

    private fun drawFinderPattern(x: Int, y: Int) {
        for (dy in -4..4) {
            for (dx in -4..4) {
                val distance = maxOf(abs(dx), abs(dy))
                val xx = x + dx
                val yy = y + dy
                if (xx in 0 until size && yy in 0 until size) setFunctionModule(xx, yy, distance != 2 && distance != 4)
            }
        }
    }

    private fun drawAlignmentPattern(x: Int, y: Int) {
        for (dy in -2..2) {
            for (dx in -2..2) setFunctionModule(x + dx, y + dy, maxOf(abs(dx), abs(dy)) != 1)
        }
    }

    private fun setFunctionModule(x: Int, y: Int, dark: Boolean) {
        modules[y][x] = dark
        isFunction[y][x] = true
    }

    /** The data codewords split into blocks, each with its Reed-Solomon codewords, interleaved as the symbol holds them. */
    private fun addEccAndInterleave(data: IntArray): IntArray {
        require(data.size == numDataCodewords(version, errorCorrection)) { "Invalid argument" }
        val numBlocks = NUM_ERROR_CORRECTION_BLOCKS[errorCorrection.ordinal][version]
        val blockEccLen = ECC_CODEWORDS_PER_BLOCK[errorCorrection.ordinal][version]
        val rawCodewords = numRawDataModules(version) / 8
        val numShortBlocks = numBlocks - rawCodewords % numBlocks
        val shortBlockLen = rawCodewords / numBlocks
        val divisor = reedSolomonComputeDivisor(blockEccLen)
        // Every block is made shortBlockLen + 1 long: a short block has a placeholder before its ECC, skipped below.
        val blocks = ArrayList<IntArray>(numBlocks)
        var k = 0
        for (i in 0 until numBlocks) {
            val length = shortBlockLen - blockEccLen + if (i < numShortBlocks) 0 else 1
            val dat = data.copyOfRange(k, k + length)
            k += length
            val block = IntArray(shortBlockLen + 1)
            dat.copyInto(block)
            reedSolomonComputeRemainder(dat, divisor).copyInto(block, shortBlockLen + 1 - blockEccLen)
            blocks += block
        }
        val result = IntArray(rawCodewords)
        var n = 0
        for (i in 0 until shortBlockLen + 1) {
            for ((j, block) in blocks.withIndex()) {
                if (i != shortBlockLen - blockEccLen || j >= numShortBlocks) result[n++] = block[i]
            }
        }
        check(n == rawCodewords)
        return result
    }

    /** The codewords' bits in the zigzag the standard reads them in, around the function patterns. */
    private fun drawCodewords(data: IntArray) {
        require(data.size == numRawDataModules(version) / 8) { "Invalid argument" }
        var i = 0
        var right = size - 1
        while (right >= 1) {
            if (right == 6) right = 5 // the vertical timing pattern's column is skipped
            for (vert in 0 until size) {
                for (j in 0 until 2) {
                    val x = right - j
                    val upward = ((right + 1) and 2) == 0
                    val y = if (upward) size - 1 - vert else vert
                    if (!isFunction[y][x] && i < data.size * 8) {
                        modules[y][x] = bit(data[i ushr 3], 7 - (i and 7))
                        i++
                    }
                }
            }
            right -= 2
        }
        check(i == data.size * 8)
    }

    private fun applyMask(mask: Int) {
        for (y in 0 until size) {
            for (x in 0 until size) {
                val invert = when (mask) {
                    0 -> (x + y) % 2 == 0
                    1 -> y % 2 == 0
                    2 -> x % 3 == 0
                    3 -> (x + y) % 3 == 0
                    4 -> (x / 3 + y / 2) % 2 == 0
                    5 -> x * y % 2 + x * y % 3 == 0
                    6 -> (x * y % 2 + x * y % 3) % 2 == 0
                    7 -> ((x + y) % 2 + x * y % 3) % 2 == 0
                    else -> throw IllegalArgumentException("Mask value out of range")
                }
                if (!isFunction[y][x] && invert) modules[y][x] = !modules[y][x]
            }
        }
    }

    /** Nayuki's penalty score of the symbol as it stands: runs, 2×2 blocks, finder-like patterns and the dark balance. */
    private fun penaltyScore(): Int {
        var result = 0
        for (y in 0 until size) {
            var runColor = false
            var run = 0
            val history = IntArray(7)
            for (x in 0 until size) {
                if (modules[y][x] == runColor) {
                    run++
                    if (run == 5) result += PENALTY_N1 else if (run > 5) result++
                } else {
                    finderPenaltyAddHistory(run, history)
                    if (!runColor) result += finderPenaltyCountPatterns(history) * PENALTY_N3
                    runColor = modules[y][x]
                    run = 1
                }
            }
            result += finderPenaltyTerminateAndCount(runColor, run, history) * PENALTY_N3
        }
        for (x in 0 until size) {
            var runColor = false
            var run = 0
            val history = IntArray(7)
            for (y in 0 until size) {
                if (modules[y][x] == runColor) {
                    run++
                    if (run == 5) result += PENALTY_N1 else if (run > 5) result++
                } else {
                    finderPenaltyAddHistory(run, history)
                    if (!runColor) result += finderPenaltyCountPatterns(history) * PENALTY_N3
                    runColor = modules[y][x]
                    run = 1
                }
            }
            result += finderPenaltyTerminateAndCount(runColor, run, history) * PENALTY_N3
        }
        for (y in 0 until size - 1) {
            for (x in 0 until size - 1) {
                val color = modules[y][x]
                if (color == modules[y][x + 1] && color == modules[y + 1][x] && color == modules[y + 1][x + 1]) result += PENALTY_N2
            }
        }
        var dark = 0
        for (row in modules) for (module in row) if (module) dark++
        val total = size * size // odd, so dark / total is never exactly a half
        val k = (abs(dark * 20 - total * 10) + total - 1) / total - 1
        result += k * PENALTY_N4
        return result
    }

    private fun alignmentPatternPositions(): IntArray {
        if (version == 1) return IntArray(0)
        val count = version / 7 + 2
        val step = (version * 8 + count * 3 + 5) / (count * 4 - 4) * 2
        val result = IntArray(count)
        result[0] = 6
        var position = size - 7
        for (i in count - 1 downTo 1) {
            result[i] = position
            position -= step
        }
        return result
    }

    private fun finderPenaltyCountPatterns(history: IntArray): Int {
        val n = history[1]
        val core = n > 0 && history[2] == n && history[3] == n * 3 && history[4] == n && history[5] == n
        return (if (core && history[0] >= n * 4 && history[6] >= n) 1 else 0) +
            (if (core && history[6] >= n * 4 && history[0] >= n) 1 else 0)
    }

    private fun finderPenaltyTerminateAndCount(runColor: Boolean, runLength: Int, history: IntArray): Int {
        var run = runLength
        if (runColor) {
            finderPenaltyAddHistory(run, history)
            run = 0
        }
        run += size // the light border after the last run
        finderPenaltyAddHistory(run, history)
        return finderPenaltyCountPatterns(history)
    }

    private fun finderPenaltyAddHistory(runLength: Int, history: IntArray) {
        val run = if (history[0] == 0) runLength + size else runLength // the light border before the first run
        for (i in 6 downTo 1) history[i] = history[i - 1]
        history[0] = run
    }

    companion object {
        const val MIN_VERSION = 1
        const val MAX_VERSION = 40

        private const val PENALTY_N1 = 3
        private const val PENALTY_N2 = 3
        private const val PENALTY_N3 = 40
        private const val PENALTY_N4 = 10

        /** [text]'s UTF-8 bytes in byte mode, any version, the best mask, and the level boosted where it fits for free. */
        fun encodeText(text: String, ecc: QrEcc): QrCode = encodeBytes(text.toByteArray(Charsets.UTF_8), ecc)

        /**
         * [data] in one byte-mode segment, in the smallest version from [minVersion] to [maxVersion] it fits, as Nayuki's
         * `encodeSegments([makeBytes(data)], …)`. [mask] -1 picks the mask; [boostEcl] raises the level while the version
         * still holds the data. Throws IllegalArgumentException when the data does not fit [maxVersion].
         */
        fun encodeBytes(
            data: ByteArray,
            ecc: QrEcc,
            minVersion: Int = MIN_VERSION,
            maxVersion: Int = MAX_VERSION,
            mask: Int = -1,
            boostEcl: Boolean = true,
        ): QrCode {
            require(minVersion in MIN_VERSION..maxVersion && maxVersion <= MAX_VERSION && mask in -1..7) { "Invalid value" }
            var version = minVersion
            val usedBits: Int
            while (true) {
                val used = totalBits(data.size, version)
                if (used != null && used <= numDataCodewords(version, ecc) * 8) {
                    usedBits = used
                    break
                }
                require(version < maxVersion) { "Data too long" }
                version++
            }
            var level = ecc
            for (higher in listOf(QrEcc.MEDIUM, QrEcc.QUARTILE, QrEcc.HIGH)) {
                if (boostEcl && usedBits <= numDataCodewords(version, higher) * 8) level = higher
            }
            val bits = Bits()
            bits.append(0x4, 4) // byte mode
            bits.append(data.size, charCountBits(version))
            for (b in data) bits.append(b.toInt() and 0xFF, 8)
            check(bits.size == usedBits)
            val capacity = numDataCodewords(version, level) * 8
            bits.append(0, min(4, capacity - bits.size)) // the terminator
            bits.append(0, (8 - bits.size % 8) % 8)
            var pad = 0xEC
            while (bits.size < capacity) {
                bits.append(pad, 8)
                pad = pad xor (0xEC xor 0x11)
            }
            val codewords = IntArray(bits.size / 8)
            for (i in 0 until bits.size) codewords[i ushr 3] = codewords[i ushr 3] or (bits[i] shl (7 - (i and 7)))
            return QrCode(version, level, codewords, mask)
        }

        /** The bits one byte-mode segment of [count] bytes takes at [version], or null when its length field cannot hold it. */
        private fun totalBits(count: Int, version: Int): Int? {
            val lengthBits = charCountBits(version)
            if (count >= 1 shl lengthBits) return null
            return 4 + lengthBits + count * 8
        }

        /** Byte mode's character count field: 8 bits up to version 9, then 16. */
        private fun charCountBits(version: Int) = intArrayOf(8, 16, 16)[(version + 7) / 17]

        private fun numRawDataModules(version: Int): Int {
            var result = (16 * version + 128) * version + 64
            if (version >= 2) {
                val count = version / 7 + 2
                result -= (25 * count - 10) * count - 55
                if (version >= 7) result -= 36
            }
            return result
        }

        private fun numDataCodewords(version: Int, ecc: QrEcc) =
            numRawDataModules(version) / 8 -
                ECC_CODEWORDS_PER_BLOCK[ecc.ordinal][version] * NUM_ERROR_CORRECTION_BLOCKS[ecc.ordinal][version]

        private fun reedSolomonComputeDivisor(degree: Int): IntArray {
            require(degree in 1..255) { "Degree out of range" }
            val result = IntArray(degree)
            result[degree - 1] = 1 // the monomial x^0
            var root = 1
            for (i in 0 until degree) {
                for (j in result.indices) {
                    result[j] = reedSolomonMultiply(result[j], root)
                    if (j + 1 < result.size) result[j] = result[j] xor result[j + 1]
                }
                root = reedSolomonMultiply(root, 0x02)
            }
            return result
        }

        private fun reedSolomonComputeRemainder(data: IntArray, divisor: IntArray): IntArray {
            val result = IntArray(divisor.size)
            for (b in data) {
                val factor = b xor result[0]
                System.arraycopy(result, 1, result, 0, result.size - 1)
                result[result.size - 1] = 0
                for (i in divisor.indices) result[i] = result[i] xor reedSolomonMultiply(divisor[i], factor)
            }
            return result
        }

        private fun reedSolomonMultiply(x: Int, y: Int): Int {
            var z = 0
            for (i in 7 downTo 0) {
                z = (z shl 1) xor ((z ushr 7) * 0x11D)
                z = z xor (((y ushr i) and 1) * x)
            }
            return z
        }

        private fun bit(x: Int, i: Int) = ((x ushr i) and 1) != 0

        private val ECC_CODEWORDS_PER_BLOCK = arrayOf(
            intArrayOf(-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30), // Low
            intArrayOf(-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28), // Medium
            intArrayOf(-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30), // Quartile
            intArrayOf(-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30), // High
        )

        private val NUM_ERROR_CORRECTION_BLOCKS = arrayOf(
            intArrayOf(-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25), // Low
            intArrayOf(-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49), // Medium
            intArrayOf(-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68), // Quartile
            intArrayOf(-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81), // High
        )
    }

    /** A growing list of bits, most significant first, as Nayuki's bit buffer. */
    private class Bits {
        private var data = IntArray(256)
        var size = 0
            private set

        operator fun get(i: Int) = data[i]

        fun append(value: Int, length: Int) {
            require(length in 0..31 && value ushr length == 0) { "Value out of range" }
            for (i in length - 1 downTo 0) {
                if (size == data.size) data = data.copyOf(size * 2)
                data[size++] = (value ushr i) and 1
            }
        }
    }
}
