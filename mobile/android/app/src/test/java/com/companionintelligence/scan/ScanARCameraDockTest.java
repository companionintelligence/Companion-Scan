package com.companionintelligence.scan;

import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;

/** Same viewports as ScanCameraDockTests.swift at 2 physical pixels per CSS pixel. */
public class ScanARCameraDockTest {
    @Test public void portraitUsesFullWidthWhenPossibleAndLeavesTheControlBandBelow() {
        assertArrayEquals(new int[] { 0, 136, 720, 960 },
            ScanARRules.cameraRect(720, 1600, .75f, 2, 0, 136, 0, 48));
        assertArrayEquals(new int[] { 0, 118, 720, 960 },
            ScanARRules.cameraRect(720, 1600, .75f, 2, 0, 118, 0, 68));
        assertArrayEquals(new int[] { 0, 118, 780, 1040 },
            ScanARRules.cameraRect(780, 1800, .75f, 2, 0, 118, 0, 68));
        assertArrayEquals(new int[] { 0, 124, 786, 1048 },
            ScanARRules.cameraRect(786, 1704, .75f, 2, 0, 124, 0, 68));
        assertArrayEquals(new int[] { 0, 118, 860, 1147 },
            ScanARRules.cameraRect(860, 1864, .75f, 2, 0, 118, 0, 68));
    }

    @Test public void shortScreensCentreTheFullSensorAndCapTheDockAt45Percent() {
        assertArrayEquals(new int[] { 74, 40, 492, 656 },
            ScanARRules.cameraRect(640, 1136, .75f, 2, 0, 40, 0, 0));
        assertArrayEquals(new int[] { 137, 40, 366, 488 },
            ScanARRules.cameraRect(640, 960, .75f, 2, 0, 40, 0, 68));
    }

    @Test public void landscapeKeepsTheCutoutClearAndCentersOnlyVertically() {
        assertArrayEquals(new int[] { 32, 95, 744, 558 },
            ScanARRules.cameraRect(1400, 780, 4f/3, 2, 32, 10, 40, 42));
        assertArrayEquals(new int[] { 16, 167, 632, 474 },
            ScanARRules.cameraRect(1200, 800, 4f/3, 2, 16, 24, 60, 16));
        assertArrayEquals(new int[] { 16, 113, 1832, 1374 },
            ScanARRules.cameraRect(2400, 1600, 4f/3, 2, 16, 40, 32, 40));
        assertArrayEquals(new int[] { 88, 0, 984, 738 },
            ScanARRules.cameraRect(1800, 780, 4f/3, 2, 88, 0, 88, 42));
    }
}
