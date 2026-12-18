package com.companionintelligence.scan;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertThrows;

import java.nio.ByteBuffer;
import java.util.ArrayDeque;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;
import org.junit.Test;

public class ScanARFramesTest {
    @Test public void busyEncoderRefusesBeforeTouchingCameraData() throws Exception {
        ArrayDeque<Runnable> jobs = new ArrayDeque<>();
        Semaphore slots = new Semaphore(2);
        ScanARRules.submitCapture(jobs::add, slots, () -> () -> {});
        ScanARRules.submitCapture(jobs::add, slots, () -> () -> {});
        assertEquals(0, slots.availablePermits());
        assertThrows(RejectedExecutionException.class, () ->
            ScanARRules.submitCapture(jobs::add, slots, () -> { throw new AssertionError("allocated while full"); }));
        jobs.remove().run();
        assertEquals(1, slots.availablePermits());
        jobs.remove().run();
        assertEquals(2, slots.availablePermits());
    }

    @Test public void failedSnapshotSubmissionAndEncodeEachReturnExactlyOnePermit() {
        Semaphore slots = new Semaphore(2);
        assertThrows(IllegalArgumentException.class, () ->
            ScanARRules.submitCapture(Runnable::run, slots, () -> { throw new IllegalArgumentException("snapshot"); }));
        assertEquals(2, slots.availablePermits());
        assertThrows(RejectedExecutionException.class, () ->
            ScanARRules.submitCapture(job -> { throw new RejectedExecutionException(); }, slots, () -> () -> {}));
        assertEquals(2, slots.availablePermits());
        ArrayDeque<Runnable> jobs = new ArrayDeque<>();
        assertThrows(IllegalStateException.class, () -> {
            ScanARRules.submitCapture(jobs::add, slots, () -> () -> { throw new IllegalStateException("encode"); });
            jobs.remove().run();
        });
        assertEquals(2, slots.availablePermits());
    }

    @Test public void cadenceFollowsTheCameraClock() {
        for (int hz : new int[]{30, 60, 120}) {
            long last = 0;
            int sent = 0;
            for (int i = 0; i < hz * 10; i++) {
                long now = 90_000_000_000_000L + i * 1_000_000_000L / hz + (i % 2 == 0 ? 400_000 : -400_000);
                if (ScanARRules.poseDue(now, last)) {
                    sent++;
                    last = now;
                    assertFalse(ScanARRules.poseDue(now, last));
                }
            }
            assertEquals(Math.min(hz, 60) * 10, sent);
            assertFalse(ScanARRules.poseDue(last - 1, last));
            assertTrue(ScanARRules.poseDue(last + 100_000_000L, last));
        }
        assertFalse(ScanARRules.poseDue(0, 0));
        assertTrue(ScanARRules.poseDue(1, 0));
    }

    @Test public void encoderSeesAnIndependentCopyWithTheOriginalRowAndPixelStrides() {
        ByteBuffer y = ByteBuffer.wrap(new byte[]{99, 1, 2, 3, 4, 88, 5, 6, 7, 8});
        y.position(1);
        ScanARRules.PlaneCopy luma = new ScanARRules.PlaneCopy(y, 5, 1);
        assertEquals(1, y.position());
        y.put(1, (byte)0);
        ScanARRules.PlaneCopy cb = new ScanARRules.PlaneCopy(ByteBuffer.wrap(new byte[]{10, 0, 12}), 4, 2);
        ScanARRules.PlaneCopy cr = new ScanARRules.PlaneCopy(ByteBuffer.wrap(new byte[]{9, 0, 11}), 4, 2);
        assertArrayEquals(new byte[]{1,2,3,4,5,6,7,8,9,10,11,12}, ScanARRules.toNv21(4, 2, luma, cb, cr));
    }

    @Test public void depthSnapshotKeepsLittleEndianMillimetresAndSkipsPadding() {
        ByteBuffer buffer = ByteBuffer.wrap(new byte[]{0, 0, 0, (byte)232, 3, 0, 0, (byte)208, 7, 0, (byte)184, 11});
        ScanARRules.PlaneCopy depth = new ScanARRules.PlaneCopy(buffer, 7, 3);
        buffer.put(4, (byte)0);
        assertArrayEquals(new float[]{0, 1, 2, 3}, depth.metres(2, 2), 0.00001f);
    }
}
