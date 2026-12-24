package com.companionintelligence.scan.quest.capture

import android.graphics.Bitmap
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream

/**
 * Robolectric has no face finder, as a device without its library has none: Android's FaceDetector then finds nothing
 * in any picture and says nothing about it.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class FaceFinderAbsentTest {
    @Test
    fun aFaceFinderThatFindsNothingAtAllDoesNotClearAPicture() {
        val jpeg = ByteArrayOutputStream().also {
            Bitmap.createBitmap(64, 64, Bitmap.Config.RGB_565).compress(Bitmap.CompressFormat.JPEG, 90, it)
        }.toByteArray()
        assertNull(ObjectCrop.faceIn(jpeg))
    }
}
