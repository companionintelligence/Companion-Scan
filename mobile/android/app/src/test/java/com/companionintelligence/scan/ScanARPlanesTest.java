package com.companionintelligence.scan;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** The planes event's rules, on the JVM: no device or ARCore session is needed. */
public class ScanARPlanesTest {

    @Test
    public void anEventIsDueOnlyWhenAPlaneChangedAndASecondHasPassed() {
        assertTrue(ScanARPlanes.due(true, 1000, 0));
        assertTrue(ScanARPlanes.due(true, 5000, 4000));
        assertFalse("nothing changed", ScanARPlanes.due(false, 5000, 0));
        assertFalse("too soon after the last", ScanARPlanes.due(true, 4999, 4000));
    }

    @Test
    public void planesAreNamedInOrder() {
        assertEquals("arplane-1", ScanARPlanes.idFor(1));
        assertEquals("arplane-42", ScanARPlanes.idFor(42));
    }

    @Test
    public void anOutlineThatFitsIsKeptWholeAndCopied() {
        float[] square = { -1f, -1f, 1f, -1f, 1f, 1f, -1f, 1f };
        float[] kept = ScanARPlanes.limitPolygon(square, 64);
        assertArrayEquals(square, kept, 0f);
        kept[0] = 9f;
        assertEquals("the plugin's array is not changed", -1f, square[0], 0f);
    }

    @Test
    public void aLongOutlineIsThinnedEvenlyAndKeepsItsFirstVertex() {
        int n = 200;
        float[] circle = new float[n * 2];
        for (int i = 0; i < n; i++) {
            circle[i * 2] = (float) Math.cos(2 * Math.PI * i / n);
            circle[i * 2 + 1] = (float) Math.sin(2 * Math.PI * i / n);
        }
        float[] kept = ScanARPlanes.limitPolygon(circle, ScanARPlanes.MAX_POLYGON_VERTICES);
        assertEquals(ScanARPlanes.MAX_POLYGON_VERTICES * 2, kept.length);
        assertEquals(circle[0], kept[0], 0f);
        assertEquals(circle[1], kept[1], 0f);
        // Every kept vertex is one of the outline's, in order.
        int last = -1;
        for (int k = 0; k < ScanARPlanes.MAX_POLYGON_VERTICES; k++) {
            int found = -1;
            for (int i = 0; i < n; i++) {
                if (circle[i * 2] == kept[k * 2] && circle[i * 2 + 1] == kept[k * 2 + 1]) {
                    found = i;
                    break;
                }
            }
            assertTrue("vertex " + k + " is the outline's, after the one before it", found > last);
            last = found;
        }
    }

    @Test
    public void aTrailingOddValueIsDropped() {
        float[] kept = ScanARPlanes.limitPolygon(new float[] { 0f, 0f, 1f, 0f, 1f, 1f, 7f }, 64);
        assertArrayEquals(new float[] { 0f, 0f, 1f, 0f, 1f, 1f }, kept, 0f);
    }
}
