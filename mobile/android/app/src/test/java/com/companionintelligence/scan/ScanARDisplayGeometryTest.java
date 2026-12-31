package com.companionintelligence.scan;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * The picture, its shape, its lens and the view it fills, for all four turns of the display. Phones are portrait by nature and
 * most tablets are landscape. Android has a camera's long side follow the screen's, so the sensor's orientation is 90 or 270 on the
 * first and 0 or 180 on the second. A foldable need not keep to that: its inner screen can be wide by nature, over a camera that is
 * mounted for the outer one. Where a point of the image belongs on the screen is worked out here from what Android says those two
 * angles mean, and not from ScanARRules.
 */
public class ScanARDisplayGeometryTest {
    private static final int[] SENSOR_ORIENTATIONS = { 90, 270, 0, 180 };

    @Test public void everyPointOfTheCameraImageIsShownWhereTheCameraSeesIt() {
        int width = 4, height = 2;
        byte[] readOut = { 1, 2, 3, 4, 5, 6, 7, 8, 21, 11, 22, 12 };
        for (int sensorOrientation : SENSOR_ORIENTATIONS) {
            for (int rotation = 0; rotation < 4; rotation++) {
                String held = "sensor " + sensorOrientation + ", display " + rotation * 90;
                OnScreen screen = new OnScreen(sensorOrientation, rotation, width, height);
                int turn = ScanARRules.imageTurn(sensorOrientation, rotation);

                byte[] picture = ScanARRules.rotateNv21(readOut, width, height, turn);
                for (int y = 0; y < height; y++) {
                    for (int x = 0; x < width; x++) {
                        double[] at = screen.at(x, y);
                        int index = (int) Math.round(at[1]) * screen.width + (int) Math.round(at[0]);
                        assertEquals(held + ", pixel " + x + " " + y, readOut[y * width + x], picture[index]);
                    }
                }
                assertEquals(held, (float) screen.width / screen.height, ScanARRules.displayAspect(width, height, turn), 1e-6f);

                double[] centre = screen.at(2.2, 0.3);
                float[] lens = ScanARRules.rotateIntrinsics(5f, 6f, 2.2f, 0.3f, width, height, turn);
                assertArrayEquals(held, new float[] { screen.sideways ? 6f : 5f, screen.sideways ? 5f : 6f, (float) centre[0], (float) centre[1] }, lens, 1e-5f);
            }
        }
    }

    @Test public void theWholePictureFillsTheCameraViewSoAFractionOfOneIsTheSameFractionOfTheOther() {
        // width and height of the screen in its natural orientation, in dp, and the sensor's orientation.
        int[][] devices = { { 412, 915, 90 }, { 840, 900, 90 }, { 800, 1280, 270 }, { 1280, 800, 0 }, { 1280, 800, 180 }, { 860, 720, 90 } };
        for (int[] device : devices) {
            for (int rotation = 0; rotation < 4; rotation++) {
                boolean turned = rotation % 2 == 1;
                int width = device[turned ? 1 : 0], height = device[turned ? 0 : 1];
                String held = device[0] + " by " + device[1] + ", display " + rotation * 90;
                float aspect = ScanARRules.displayAspect(1920, 1080, ScanARRules.imageTurn(device[2], rotation));
                boolean longSidesMeet = (device[2] % 180 == 90) == (device[0] < device[1]);
                assertEquals(held + ": the camera's long side", longSidesMeet == (width > height), aspect > 1);

                int[] view = cameraView(held, width, height, aspect);
                // src/ui/fp/camera-bounds.ts puts the controls below the picture of a tall screen and beside that of a wide one.
                if (width <= height) assertTrue(held, height - view[1] - view[3] >= 210);
                else assertTrue(held, width - view[0] - view[2] >= 220);

                // Half of the screen in split screen, or the portrait box of a device that keeps apps in compatibility mode.
                cameraView(held + ", in a tall window", Math.min(width, height) / 2, height, aspect);
            }
        }
    }

    private static int[] cameraView(String held, int width, int height, float aspect) {
        int left = 0, top = 24, right = 0, bottom = 16;
        int[] view = ScanARRules.cameraRect(width, height, aspect, 1, left, top, right, bottom);
        assertEquals(held, aspect, (float) view[2] / view[3], 0.02f);
        assertTrue(held, view[0] >= left && view[1] >= top);
        assertTrue(held, view[0] + view[2] <= width - right && view[1] + view[3] <= height - bottom);
        return view;
    }

    /** Where the pixels of a camera image are once it is upright on the screen, counted from the picture's top left. */
    private static final class OnScreen {
        final int width, height;
        /** The image's rows run up or down the screen. */
        final boolean sideways;
        private final int[] right, down;
        private final double middleX, middleY;

        OnScreen(int sensorOrientation, int rotation, int imageWidth, int imageHeight) {
            // Display.getRotation(): "if the device is rotated 90 degrees counter-clockwise" it is ROTATION_90. The device's right
            // and bottom edges have moved on the screen by that much. SENSOR_ORIENTATION: turned clockwise by it, the image is
            // upright on the device in its natural orientation, so that is how far its right and bottom are from the device's.
            right = counterClockwise(counterClockwise(new int[] { 1, 0 }, rotation), -sensorOrientation / 90);
            down = counterClockwise(counterClockwise(new int[] { 0, -1 }, rotation), -sensorOrientation / 90);
            sideways = right[0] == 0;
            width = sideways ? imageHeight : imageWidth;
            height = sideways ? imageWidth : imageHeight;
            middleX = (imageWidth - 1) / 2.0;
            middleY = (imageHeight - 1) / 2.0;
        }

        double[] at(double x, double y) {
            double dx = x - middleX, dy = y - middleY;
            return new double[] {
                (width - 1) / 2.0 + dx * right[0] + dy * down[0],
                (height - 1) / 2.0 - dx * right[1] - dy * down[1],
            };
        }

        /** A direction on the screen, x to the right and y up, turned by quarters. */
        private static int[] counterClockwise(int[] axis, int quarters) {
            int[] turned = axis;
            for (int i = 0; i < Math.floorMod(quarters, 4); i++) turned = new int[] { -turned[1], turned[0] };
            return turned;
        }
    }
}
