package com.companionintelligence.scan;

import java.util.ArrayDeque;
import java.util.Iterator;
import java.util.Map;

/**
 * The WebView's permission questions (camera, microphone, location), put to Android one at a time. Android runs one
 * permission request at a time: a second one started while the first is on screen comes back at once with no answers.
 * Capacitor's BridgeWebChromeClient keeps a single listener for all of them. A page that asks for location and the
 * camera together had the camera's listener answer the location question. Its second grant() closed the app.
 *
 * Each question waits here for the one before it and gets its own answer, once. A question the WebView cancels
 * while it waits is dropped. One cancelled while Android shows it is never answered. One withdrawn while it waits
 * is taken out for the caller to answer itself. Nothing here touches the
 * Android framework, so the JVM unit tests (app/src/test) run every branch. ScanWebChromeClient asks through it.
 */
final class WebPermissionQueue {
    /** Starts Android's question for these permissions. Its result comes back through {@link #answered(Map)}. */
    interface Launcher {
        void launch(String[] permissions);
    }

    /** What the question was waiting for: whether every permission it asked for was granted. */
    interface Answer {
        void answer(boolean granted);
    }

    private static final class Question {
        final Object key;
        final String[] permissions;
        final Answer answer;

        Question(Object key, String[] permissions, Answer answer) {
            this.key = key;
            this.permissions = permissions;
            this.answer = answer;
        }
    }

    private final Launcher launcher;
    private final ArrayDeque<Question> waiting = new ArrayDeque<>();
    /** The question Android shows now, or null. */
    private Question asking;
    /** Whether the question Android shows now was cancelled by the WebView. Its answer is then dropped. */
    private boolean askingCancelled;

    WebPermissionQueue(Launcher launcher) {
        this.launcher = launcher;
    }

    /** Puts a question for `permissions` after the ones already waiting. `key` is what {@link #cancel} names it by. */
    void ask(Object key, String[] permissions, Answer answer) {
        waiting.add(new Question(key, permissions, answer));
        next();
    }

    /** Android's answer to the question it showed. An answer with no question (a stray result) is ignored. */
    void answered(Map<String, Boolean> results) {
        Question question = asking;
        boolean cancelled = askingCancelled;
        asking = null;
        askingCancelled = false;
        if (question != null && !cancelled) question.answer.answer(allGranted(question.permissions, results));
        next();
    }

    /** The WebView took the question back. It is dropped if it waits. If Android shows it, its answer is not given. */
    void cancel(Object key) {
        if (asking != null && asking.key == key) {
            askingCancelled = true;
            return;
        }
        for (Iterator<Question> it = waiting.iterator(); it.hasNext(); ) {
            if (it.next().key == key) it.remove();
        }
    }

    /**
     * Takes the question out if it still waits. Android then never shows it and its answer is the caller's to give.
     * Returns whether it waited. One Android shows now stays and gets its answer as usual.
     */
    boolean withdraw(Object key) {
        for (Iterator<Question> it = waiting.iterator(); it.hasNext(); ) {
            if (it.next().key == key) {
                it.remove();
                return true;
            }
        }
        return false;
    }

    /**
     * Whether every permission asked for came back granted. An empty answer is a refusal: it is what Android gives a
     * request it dropped, which Capacitor took for a grant.
     */
    static boolean allGranted(String[] permissions, Map<String, Boolean> results) {
        if (permissions.length == 0 || results == null) return false;
        for (String permission : permissions) {
            if (!Boolean.TRUE.equals(results.get(permission))) return false;
        }
        return true;
    }

    private void next() {
        if (asking != null || waiting.isEmpty()) return;
        asking = waiting.poll();
        launcher.launch(asking.permissions);
    }
}
