package com.companionintelligence.scan.quest

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/** The panel's icons (PanelIcons draws them). */
internal enum class PanelIcon {
    /** The app's own mark before the main page's title: corners around a small cube, as Companion Scan's. */
    APP,
    ANCHOR,
    SWAP,
    COMPANION,
    SETTINGS,
    DETAILS,
    ACCOUNT,
    RECORD,
    SPEAKER,
    STOP,
    SHOW,
    HIDE,
    SERVER,
    CAMERA,
    KEYFRAMES,
    UPLOAD,
    DOWNLOAD,
    BACK,
    CHECK,
    /** Withdraw: a cloud with a cross cut out of it, Unity's. */
    WITHDRAW,
    /** Cancel and Not now: a cross. */
    CLOSE,
    /** New code: an arrow that turns back on itself. */
    RESET,
    /** Sign out: an arrow leaving a door frame. */
    SIGN_OUT,
    /** Settings' Stylus row, on its Right hand and Left hand buttons: a pen, its tip at the lower left. */
    STYLUS,
}

/**
 * The panel's icons, drawn in code the way companion-unity's `UiIcons` draws Companion Scan's, so the app carries no
 * image files and no icon font: filled shapes on a 24-unit grid with a 2-unit margin (Meta asks for filled icons in
 * immersive apps), made of circles, rounded boxes, polygons and strokes with round ends, joined and cut with path
 * operations. Where Unity has the icon (the app mark, the gear, the record ring, the stop square, the person, the server,
 * the camera, the cloud, the back arrow, the check, Withdraw's cloud, the cross, New code's turning arrow and Sign out's
 * door) the shape is Unity's, from the same numbers; the eye, the stack of frames, the info sign, the download cloud and
 * the stylus are drawn the same way. Coordinates below are Unity's, y up; [path] turns each shape the right way up once,
 * and keeps it.
 */
internal object PanelIcons {
    /** The design grid: an icon is drawn on a square of this many units. */
    const val GRID = 24f

    private val cache = HashMap<PanelIcon, Path>()

    /** The icon's outline on the [GRID] square, y down, ready to fill. */
    fun path(icon: PanelIcon): Path = synchronized(cache) {
        cache.getOrPut(icon) {
            shape(icon).apply { transform(Matrix().apply { setScale(1f, -1f); postTranslate(0f, GRID) }) }
        }
    }

    private fun shape(icon: PanelIcon): Path = when (icon) {
        PanelIcon.ANCHOR -> union(
            ring(12f, 18.4f, 2.6f, 2.1f),
            segment(12f, 15.8f, 12f, 3.5f, 2.4f),
            segment(7.7f, 12.9f, 16.3f, 12.9f, 2.2f),
            arc(12f, 11.8f, 8.2f, 194f, 346f, 2.3f),
            polyline(2f, 2f, 7f, 4f, 10f, 7f, 7.5f),
            polyline(2f, 17f, 7.5f, 20f, 10f, 22f, 7f),
        )
        PanelIcon.SWAP -> union(
            segment(3f, 16f, 20f, 16f, 2.2f),
            polyline(2.2f, 16f, 20f, 20f, 16f, 16f, 12f),
            segment(4f, 8f, 21f, 8f, 2.2f),
            polyline(2.2f, 8f, 12f, 4f, 8f, 8f, 4f),
        )
        PanelIcon.APP -> union(
            corners(2f),
            minus(polygon(12f, 17f, 16.33f, 14.5f, 16.33f, 9.5f, 12f, 7f, 7.67f, 9.5f, 7.67f, 14.5f), cubeEdges(12f, 12f, 5f, 1.1f)),
        )
        PanelIcon.SETTINGS -> {
            var gear = circle(12f, 12f, 7.3f)
            for (k in 0 until 8) {
                val a = k * PI / 4
                gear = union(gear, rotatedBox(12f + 8.4f * cos(a).toFloat(), 12f + 8.4f * sin(a).toFloat(), 1.9f, 1.75f, 0.5f, a))
            }
            minus(gear, circle(12f, 12f, 3.1f))
        }
        PanelIcon.DETAILS -> minus(circle(12f, 12f, 10f), union(circle(12f, 16.9f, 1.6f), segment(12f, 6.2f, 12f, 12.6f, 2.8f)))
        // A person: a head over the dome of the shoulders.
        PanelIcon.ACCOUNT -> union(circle(12f, 15.6f, 4.3f), intersect(circle(12f, 2.5f, 7.8f), rect(0f, 2.5f, GRID, GRID)))
        PanelIcon.COMPANION -> minus(circle(12f, 12f, 9f), circle(9f, 15f, 2f))
        PanelIcon.RECORD -> union(circle(12f, 12f, 6.2f), ring(12f, 12f, 9.6f, 2f))
        PanelIcon.SPEAKER -> union(
            polygon(2f, 8f, 6f, 8f, 12f, 3f, 12f, 21f, 6f, 16f, 2f, 16f),
            union(arc(11f, 12f, 5.5f, -41f, 41f, 2.2f), arc(11f, 12f, 10f, -46f, 46f, 2.2f)),
        )
        PanelIcon.STOP -> box(12f, 12f, 7f, 7f, 2f)
        PanelIcon.SHOW -> eye()
        PanelIcon.HIDE -> union(minus(eye(), segment(3.4f, 20.6f, 20.6f, 3.4f, 4.8f)), segment(4.2f, 19.8f, 19.8f, 4.2f, 2.2f))
        PanelIcon.SERVER -> minus(
            union(box(12f, 16.5f, 9.5f, 4f, 1.6f), box(12f, 7.5f, 9.5f, 4f, 1.6f)),
            union(circle(7f, 16.5f, 1.3f), circle(7f, 7.5f, 1.3f)),
        )
        PanelIcon.CAMERA -> {
            val body = union(box(12f, 10.5f, 10f, 6.8f, 2f), box(12f, 18.2f, 3.6f, 1.6f, 0.8f))
            union(minus(body, circle(12f, 10.5f, 4.4f)), circle(12f, 10.5f, 2.6f))
        }
        // Two frames, one behind the other: a photo in front (a hill and a sun cut out of it), the back one's edge.
        PanelIcon.KEYFRAMES -> {
            val back = minus(box(13.5f, 14.5f, 8.5f, 6.5f, 2.5f), box(13.5f, 14.5f, 6.5f, 4.5f, 0.6f))
            val front = minus(
                box(10.5f, 10f, 7.5f, 5.5f, 1.5f),
                union(polygon(5f, 6f, 8.6f, 10.4f, 11f, 8f, 12.6f, 9.4f, 16f, 6f), circle(13.6f, 12.4f, 1.5f)),
            )
            union(minus(back, box(10.5f, 10f, 9.3f, 7.3f, 3.3f)), front)
        }
        PanelIcon.UPLOAD -> minus(cloud(), union(segment(12f, 6.5f, 12f, 13.5f, 2f), polyline(2f, 9f, 11f, 12f, 14f, 15f, 11f)))
        PanelIcon.DOWNLOAD -> minus(cloud(), union(segment(12f, 15f, 12f, 8f, 2f), polyline(2f, 9f, 11f, 12f, 8f, 15f, 11f)))
        PanelIcon.BACK -> union(segment(19.5f, 12f, 6.5f, 12f, 2.6f), polyline(2.6f, 12.5f, 18.5f, 6f, 12f, 12.5f, 5.5f))
        PanelIcon.CHECK -> polyline(2.6f, 4.5f, 12.5f, 9.5f, 7.5f, 19.5f, 17.5f)
        PanelIcon.WITHDRAW -> minus(cloud(), union(segment(9.3f, 7.9f, 14.7f, 13.3f, 2f), segment(9.3f, 13.3f, 14.7f, 7.9f, 2f)))
        PanelIcon.CLOSE -> union(segment(6f, 6f, 18f, 18f, 2.6f), segment(6f, 18f, 18f, 6f, 2.6f))
        PanelIcon.RESET -> union(
            segment(6.5f, 6f, 13.5f, 6f, 2.4f),
            arc(13.5f, 11.5f, 5.5f, -90f, 90f, 2.4f),
            segment(13.5f, 17f, 8.5f, 17f, 2.4f),
            polygon(3.8f, 17f, 9.5f, 21.6f, 9.5f, 12.4f),
        )
        PanelIcon.SIGN_OUT -> union(
            polyline(2.4f, 11f, 4f, 4.5f, 4f, 4.5f, 20f, 11f, 20f),
            segment(9.5f, 12f, 19f, 12f, 2.4f),
            polyline(2.4f, 15f, 16.2f, 19.4f, 12f, 15f, 7.8f),
        )
        // A pen along the diagonal: the barrel, a gap, and the cone of the tip, which points to the lower left.
        PanelIcon.STYLUS -> union(rotatedBox(14.4f, 14.4f, 7.4f, 2.6f, 1f, PI / 4), polygon(3.5f, 3.5f, 9.8f, 6.1f, 6.1f, 9.8f))
    }

    // ── Shapes, in grid units, y up ─────────────────────────────────────────────────────────────────────────────

    private fun circle(cx: Float, cy: Float, r: Float) = Path().apply { addCircle(cx, cy, r, Path.Direction.CW) }

    /** A rounded box centred at ([cx], [cy]) with half sizes [hx] and [hy] and corner radius [r], as Unity's `Box`. */
    private fun box(cx: Float, cy: Float, hx: Float, hy: Float, r: Float) =
        Path().apply { addRoundRect(cx - hx, cy - hy, cx + hx, cy + hy, r, r, Path.Direction.CW) }

    /** The rectangle from ([x0], [y0]) to ([x1], [y1]). */
    private fun rect(x0: Float, y0: Float, x1: Float, y1: Float) = Path().apply { addRect(x0, y0, x1, y1, Path.Direction.CW) }

    /** A box turned by [angle] radians about its centre, so its x half size runs along that direction. */
    private fun rotatedBox(cx: Float, cy: Float, hx: Float, hy: Float, r: Float, angle: Double) = box(0f, 0f, hx, hy, r).apply {
        transform(Matrix().apply { setRotate(Math.toDegrees(angle).toFloat()); postTranslate(cx, cy) })
    }

    /** A ring of [width] along a circle of radius [r]. */
    private fun ring(cx: Float, cy: Float, r: Float, width: Float) = minus(circle(cx, cy, r + width / 2), circle(cx, cy, r - width / 2))

    /**
     * Unity's `Arc`: the part of a ring of [width] from [fromDegrees] round to [toDegrees] (anticlockwise, y up), with round
     * ends. The ring is cut by a wedge whose far edges lie well outside it (steps of at most 45 degrees).
     */
    private fun arc(cx: Float, cy: Float, r: Float, fromDegrees: Float, toDegrees: Float, width: Float): Path {
        val span = ((toDegrees - fromDegrees) % 360f + 360f) % 360f
        val steps = maxOf(1, kotlin.math.ceil(span / 45f).toInt())
        val far = 2 * (r + width)
        val wedge = Path().apply {
            moveTo(cx, cy)
            for (k in 0..steps) {
                val a = Math.toRadians((fromDegrees + span * k / steps).toDouble())
                lineTo(cx + far * cos(a).toFloat(), cy + far * sin(a).toFloat())
            }
            close()
        }
        val a0 = Math.toRadians(fromDegrees.toDouble())
        val a1 = Math.toRadians(toDegrees.toDouble())
        return union(
            intersect(ring(cx, cy, r, width), wedge),
            circle(cx + r * cos(a0).toFloat(), cy + r * sin(a0).toFloat(), width / 2),
            circle(cx + r * cos(a1).toFloat(), cy + r * sin(a1).toFloat(), width / 2),
        )
    }

    /** A stroke of [width] from a to b with round ends. */
    private fun segment(ax: Float, ay: Float, bx: Float, by: Float, width: Float): Path {
        val half = width / 2
        val length = hypot(bx - ax, by - ay)
        return Path().apply {
            addRoundRect(-half, -half, length + half, half, half, half, Path.Direction.CW)
            transform(Matrix().apply { setRotate(Math.toDegrees(atan2((by - ay).toDouble(), (bx - ax).toDouble())).toFloat()); postTranslate(ax, ay) })
        }
    }

    /** Strokes of [width] through the points (x, y pairs), with round ends and joins. */
    private fun polyline(width: Float, vararg xy: Float): Path =
        union(*Array(xy.size / 2 - 1) { i -> segment(xy[2 * i], xy[2 * i + 1], xy[2 * i + 2], xy[2 * i + 3], width) })

    /** A filled polygon through the points (x, y pairs). */
    private fun polygon(vararg xy: Float) = Path().apply {
        moveTo(xy[0], xy[1])
        for (i in 2 until xy.size step 2) lineTo(xy[i], xy[i + 1])
        close()
    }

    /** Unity's `Corners`: the four corners of a viewfinder. */
    private fun corners(width: Float) = union(
        polyline(width, 3f, 8.5f, 3f, 3f, 8.5f, 3f),
        polyline(width, 15.5f, 3f, 21f, 3f, 21f, 8.5f),
        polyline(width, 21f, 15.5f, 21f, 21f, 15.5f, 21f),
        polyline(width, 8.5f, 21f, 3f, 21f, 3f, 15.5f),
    )

    /** Unity's `CubeEdges`: a cube's three visible edges from its centre, the gaps between its faces. */
    private fun cubeEdges(cx: Float, cy: Float, r: Float, width: Float) = union(
        segment(cx, cy, cx, cy - r, width),
        segment(cx, cy, cx - r * 0.866f, cy + r * 0.5f, width),
        segment(cx, cy, cx + r * 0.866f, cy + r * 0.5f, width),
    )

    /** Unity's `Cloud`: two circles over a rounded base. */
    private fun cloud() = union(circle(9f, 12f, 4.5f), circle(14.5f, 13.5f, 5.5f), box(12f, 9f, 8.5f, 3.5f, 3.5f))

    /** An eye: an almond with a ring cut around the pupil. */
    private fun eye(): Path {
        val almond = Path().apply {
            moveTo(1.5f, 12f)
            quadTo(12f, 24f, 22.5f, 12f)
            quadTo(12f, 0f, 1.5f, 12f)
            close()
        }
        return union(minus(almond, circle(12f, 12f, 4.6f)), circle(12f, 12f, 2.6f))
    }

    private fun union(vararg paths: Path) = Path(paths[0]).apply { for (i in 1 until paths.size) op(paths[i], Path.Op.UNION) }

    private fun minus(a: Path, b: Path) = Path(a).apply { op(b, Path.Op.DIFFERENCE) }

    private fun intersect(a: Path, b: Path) = Path(a).apply { op(b, Path.Op.INTERSECT) }
}

/** A [PanelIcon] filled in one colour, scaled to the drawable's bounds (the largest square that fits, centred). */
internal class IconDrawable(icon: PanelIcon, color: Int) : Drawable() {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color
        style = Paint.Style.FILL
    }

    var icon: PanelIcon = icon
        set(value) {
            if (field != value) {
                field = value
                invalidateSelf()
            }
        }

    var color: Int
        get() = paint.color
        set(value) {
            if (paint.color != value) {
                paint.color = value
                invalidateSelf()
            }
        }

    override fun draw(canvas: Canvas) {
        val b = bounds
        val side = minOf(b.width(), b.height()).toFloat()
        if (side <= 0f) return
        val save = canvas.save()
        canvas.translate(b.exactCenterX() - side / 2, b.exactCenterY() - side / 2)
        canvas.scale(side / PanelIcons.GRID, side / PanelIcons.GRID)
        canvas.drawPath(PanelIcons.path(icon), paint)
        canvas.restoreToCount(save)
    }

    override fun setAlpha(alpha: Int) {
        paint.alpha = alpha
        invalidateSelf()
    }

    override fun setColorFilter(colorFilter: ColorFilter?) {
        paint.colorFilter = colorFilter
        invalidateSelf()
    }

    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}
