package com.companionintelligence.scan;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** The camera's image on a display that is turned: a large screen turns the app, and many tablets are landscape by nature. */
public class ScanARDisplayTurnTest {
    @Test public void theImageIsTurnedByTheSensorsOrientationLessTheDisplays() {
        // A phone's rear camera is mounted a quarter turn from portrait. On its side with the top to the left (ROTATION_90)
        // the image is upright as it is read out.
        assertArrayEquals(new int[] { 90, 0, 270, 180 }, turns(90));
        // A tablet that is landscape by nature, its camera mounted along the screen: upright as it is read out when held so.
        assertArrayEquals(new int[] { 0, 270, 180, 90 }, turns(0));
        assertArrayEquals(new int[] { 270, 180, 90, 0 }, turns(270));
    }

    @Test public void theViewTakesTheShapeOfTheTurnedImage() {
        assertEquals(0.75f, ScanARRules.displayAspect(640, 480, 90), 1e-6f);
        assertEquals(4f / 3, ScanARRules.displayAspect(640, 480, 0), 1e-6f);
        assertEquals(4f / 3, ScanARRules.displayAspect(640, 480, 180), 1e-6f);
        assertEquals(9f / 16, ScanARRules.displayAspect(1920, 1080, 270), 1e-6f);
        assertEquals("a size that is not known yet reads as 4 by 3", 0.75f, ScanARRules.displayAspect(0, 0, 90), 1e-6f);
    }

    @Test public void aPictureTakenOnATurnedDisplayIsUprightThere() {
        // The scene, 4 wide and 2 high, as a phone on its side with the top to the left sees it: 1 2 3 4 above 5 6 7 8.
        byte[] scene = { 1, 2, 3, 4, 5, 6, 7, 8, 21, 11, 22, 12 };
        assertArrayEquals(scene, ScanARRules.rotateNv21(scene, 4, 2, ScanARRules.imageTurn(90, 1)));
        // Turned over, top to the right, the same scene is read out upside down, and comes out upright again.
        byte[] readOut = { 8, 7, 6, 5, 4, 3, 2, 1, 22, 12, 21, 11 };
        assertArrayEquals(scene, ScanARRules.rotateNv21(readOut, 4, 2, ScanARRules.imageTurn(90, 3)));
    }

    private static int[] turns(int sensorOrientation) {
        int[] turns = new int[4];
        for (int rotation = 0; rotation < 4; rotation++) turns[rotation] = ScanARRules.imageTurn(sensorOrientation, rotation);
        return turns;
    }
}
