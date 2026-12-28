package com.companionintelligence.scan;

import static org.junit.Assert.*;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.Test;

/** The WebView's permission questions, one at a time, each answered once (WebPermissionQueue). */
public class WebPermissionQueueTest {
    private static final String CAMERA = "android.permission.CAMERA";
    private static final String FINE = "android.permission.ACCESS_FINE_LOCATION";
    private static final String COARSE = "android.permission.ACCESS_COARSE_LOCATION";
    private static final String[] LOCATION = { COARSE, FINE };

    private final List<String> launched = new ArrayList<>();
    private final List<String> answers = new ArrayList<>();
    private final WebPermissionQueue queue = new WebPermissionQueue((permissions) -> launched.add(String.join("+", permissions)));

    private WebPermissionQueue.Answer record(String name) {
        return (granted) -> answers.add(name + "=" + granted);
    }

    private static Map<String, Boolean> results(Object... pairs) {
        Map<String, Boolean> map = new HashMap<>();
        for (int i = 0; i < pairs.length; i += 2) map.put((String) pairs[i], (Boolean) pairs[i + 1]);
        return map;
    }

    @Test public void locationAndTheCameraAskedTogetherAreAskedInTurnAndEachAnsweredOnce() {
        Object location = new Object();
        Object camera = new Object();
        queue.ask(location, LOCATION, record("location"));
        queue.ask(camera, new String[] { CAMERA }, record("camera"));
        // Android shows one question. The camera's waits instead of being dropped with no answers.
        assertEquals(Arrays.asList(COARSE + "+" + FINE), launched);
        assertTrue(answers.isEmpty());

        queue.answered(results(COARSE, true, FINE, true));
        assertEquals(Arrays.asList("location=true"), answers);
        assertEquals(Arrays.asList(COARSE + "+" + FINE, CAMERA), launched);

        queue.answered(results(CAMERA, true));
        assertEquals(Arrays.asList("location=true", "camera=true"), answers);

        // A stray result has no question to answer: nothing is answered twice.
        queue.answered(results(CAMERA, true));
        assertEquals(Arrays.asList("location=true", "camera=true"), answers);
        assertEquals(2, launched.size());
    }

    @Test public void anEmptyAnswerIsARefusalAsIsOneOfTwoLocationPermissions() {
        queue.ask(new Object(), new String[] { CAMERA }, record("camera"));
        queue.answered(new HashMap<>());
        queue.ask(new Object(), LOCATION, record("location"));
        queue.answered(results(COARSE, true, FINE, false));
        queue.ask(new Object(), LOCATION, record("null"));
        queue.answered(null);
        assertEquals(Arrays.asList("camera=false", "location=false", "null=false"), answers);
    }

    @Test public void aQuestionCancelledWhileItWaitsIsNeverAsked() {
        Object location = new Object();
        Object camera = new Object();
        queue.ask(location, LOCATION, record("location"));
        queue.ask(camera, new String[] { CAMERA }, record("camera"));
        queue.cancel(camera);
        queue.answered(results(COARSE, true, FINE, true));
        assertEquals(Arrays.asList("location=true"), answers);
        assertEquals(1, launched.size());
    }

    @Test public void aQuestionCancelledWhileAndroidShowsItIsNotAnsweredAndTheNextOneIsAsked() {
        Object camera = new Object();
        queue.ask(camera, new String[] { CAMERA }, record("camera"));
        queue.ask(new Object(), LOCATION, record("location"));
        queue.cancel(camera);
        queue.answered(results(CAMERA, true));
        assertTrue(answers.isEmpty());
        assertEquals(Arrays.asList(CAMERA, COARSE + "+" + FINE), launched);
        queue.answered(results(COARSE, true, FINE, true));
        assertEquals(Arrays.asList("location=true"), answers);
    }

    @Test public void aWaitingQuestionWithdrawnIsNeverAskedAndTheQueueGivesItNoAnswer() {
        Object camera = new Object();
        Object location = new Object();
        queue.ask(camera, new String[] { CAMERA }, record("camera"));
        queue.ask(location, LOCATION, record("location"));
        assertTrue(queue.withdraw(location));
        assertFalse("taken out once", queue.withdraw(location));
        queue.answered(results(CAMERA, true));
        assertEquals(Arrays.asList("camera=true"), answers);
        assertEquals(Arrays.asList(CAMERA), launched);
    }

    @Test public void aQuestionAndroidShowsIsNotWithdrawnAndKeepsItsAnswer() {
        Object location = new Object();
        queue.ask(location, LOCATION, record("location"));
        assertFalse(queue.withdraw(location));
        assertFalse("a question never asked", queue.withdraw(new Object()));
        queue.answered(results(COARSE, true, FINE, true));
        assertEquals(Arrays.asList("location=true"), answers);
    }

    @Test public void aQuestionAskedAfterTheLastAnswerIsLaunchedAtOnce() {
        queue.ask(new Object(), new String[] { CAMERA }, record("camera"));
        queue.answered(results(CAMERA, false));
        queue.ask(new Object(), LOCATION, record("location"));
        assertEquals(Arrays.asList(CAMERA, COARSE + "+" + FINE), launched);
        assertEquals(Arrays.asList("camera=false"), answers);
    }
}
