package com.companionintelligence.scan.quest.scene

import android.graphics.Color
import android.util.Log
import com.companionintelligence.scan.quest.pose.Vec3
import com.meta.spatial.core.Vector3
import com.meta.spatial.runtime.Scene
import com.meta.spatial.runtime.SceneMaterial
import com.meta.spatial.runtime.SceneMesh
import com.meta.spatial.runtime.SceneObject
import com.meta.spatial.runtime.SceneTexture
import com.meta.spatial.toolkit.LineMesh

/** No entities, colliders or Android panels. Reuse a few line meshes and one shared mesh per dot size. */
internal class CaptureTrailOverlay(private val scene: Scene) : AutoCloseable {
    private val view = TrailView()
    private val paths = arrayOfNulls<LineMesh>(TrailView.MAX_PATHS)
    private var blue: Ink? = null
    private var image: Dots? = null
    private var surface: Dots? = null
    private var drawn: TrailDrawing? = null
    private var closed = false

    fun update(trail: CaptureTrail, epoch: Int, planes: List<RoomPlane>, eye: Vec3) {
        if (closed) return
        val frames = trail.snapshot(epoch)
        if (frames.isEmpty() || !eye.isFinite()) return hide()
        try {
            val next = view.draw(frames, planes, eye)
            val before = drawn
            for ((index, points) in next.paths.withIndex()) {
                if (before?.paths?.getOrNull(index) == points) continue
                val ink = blue ?: Ink(Color.rgb(121, 202, 255)).also { blue = it }
                val path = paths[index] ?: LineMesh(ink.material, .0024f, "scan_trail_$index").also {
                    paths[index] = it
                    it.create(scene)
                }
                path.setPath(points.map { it.spatial() })
                path.setVisible(true)
                path.update()
            }
            for (index in next.paths.size until (before?.paths?.size ?: 0)) paths[index]?.setVisible(false)
            if (image == null && next.imageDots.isNotEmpty()) image = Dots(scene, "image", .004f, Color.rgb(255, 244, 206))
            if (surface == null && next.surfaceDots.isNotEmpty()) surface = Dots(scene, "surface", .011f, Color.rgb(255, 179, 80))
            image?.draw(next.imageDots)
            surface?.draw(next.surfaceDots)
            drawn = next
        } catch (failure: RuntimeException) {
            // An optional visual aid must never interfere with capture, Stop or saving.
            Log.w("CaptureTrail", "Trail unavailable (${failure.javaClass.simpleName})")
            close()
        }
    }

    fun hide() {
        if (closed) return
        view.clear()
        if (drawn == null) return
        try {
            paths.forEach { it?.setVisible(false) }
            image?.draw(emptyList())
            surface?.draw(emptyList())
            drawn = null
        } catch (_: RuntimeException) {
            close()
        }
    }

    override fun close() {
        if (closed) return
        closed = true
        view.clear()
        drawn = null
        paths.forEach { runCatching { it?.destroy() } }
        paths.fill(null)
        blue?.close()
        image?.close()
        surface?.close()
    }

    private class Ink(tint: Int) : AutoCloseable {
        private val texture = SceneTexture(Color.valueOf(tint))
        val material = SceneMaterial(texture).apply { setUnlit(true) }

        override fun close() {
            runCatching { material.destroy() }
            runCatching { texture.destroy() }
        }
    }

    private class Dots(private val scene: Scene, private val name: String, radius: Float, tint: Int) : AutoCloseable {
        private val ink = Ink(tint)
        private val mesh = SceneMesh.sphere(radius, ink.material)
        private val dots = arrayOfNulls<SceneObject>(TrailView.MAX_DOTS)
        private var drawn = emptyList<Vec3>()

        fun draw(points: List<Vec3>) {
            for ((i, point) in points.withIndex()) {
                if (drawn.getOrNull(i) == point) continue
                val dot = dots[i] ?: SceneObject(scene, mesh, "scan_${name}_$i", null).also { dots[i] = it }
                dot.setPosition(point.spatial())
                if (i >= drawn.size) dot.setIsVisible(true)
            }
            for (i in points.size until drawn.size) dots[i]?.setIsVisible(false)
            drawn = points
        }

        override fun close() {
            dots.forEach { runCatching { it?.destroy() } }
            dots.fill(null)
            drawn = emptyList()
            runCatching { mesh.destroy() }
            ink.close()
        }
    }
}

private fun Vec3.spatial() = Vector3(x.toFloat(), y.toFloat(), z.toFloat())
