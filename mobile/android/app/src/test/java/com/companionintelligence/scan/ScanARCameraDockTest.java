package com.companionintelligence.scan;

import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;

/** Same viewports as ScanCameraDockTests.swift at 2 physical pixels per CSS pixel. */
public class ScanARCameraDockTest {
    @Test public void portraitUsesFullWidthWhenPossibleAndLeavesTheControlBandBelow() {
        assertArrayEquals(new int[] { 0, 118, 780, 1040 },
            ScanARRules.cameraRect(780, 1800, .75f, 2, 0, 118, 0, 68));
        assertArrayEquals(new int[] { 100, 40, 439, 585 },
            ScanARRules.cameraRect(640, 1136, .75f, 2, 0, 40, 0, 0));
        assertArrayEquals(new int[] { 0, 118, 860, 1146 },
            ScanARRules.cameraRect(860, 1864, .75f, 2, 0, 118, 0, 68));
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
