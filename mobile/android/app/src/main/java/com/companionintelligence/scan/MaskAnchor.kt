package com.companionintelligence.scan

/** Snap the center of mass to foreground. Prefer interior cells, including on ring-shaped masks. */
internal object MaskAnchor {
    fun find(bits: ByteArray, side: Int): Pair<Float, Float>? {
        require(side in 1..1024 && bits.size == (side * side + 7) / 8)
        fun inside(i: Int) = bits[i / 8].toInt() and (1 shl (i % 8)) != 0
        var sx = 0
        var sy = 0
        var count = 0
        for (i in 0 until side*side) if (inside(i)) {
            sx += i % side
            sy += i / side
            count++
        }
        if (count == 0) return null
        val cx = sx.toFloat() / count
        val cy = sy.toFloat() / count
        var min = Float.POSITIVE_INFINITY
        var best = 0
        for (i in 0 until side*side) if (inside(i)) {
            val x = i % side
            val y = i / side
            val interior = x in 1 until side-1 && y in 1 until side-1 &&
                inside(i-1) && inside(i+1) && inside(i-side) && inside(i+side)
            val cost = (x-cx)*(x-cx) + (y-cy)*(y-cy) + (if (interior) 0 else 2*side*side)
            if (cost < min) {
                min = cost
                best = i
            }
        }
        return Pair(best % side + .5f, best / side + .5f)
    }
}
