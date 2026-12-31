package com.companionintelligence.scan;

import static org.junit.Assume.assumeNoException;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;

/** Symbolic links for the tests of what must not be followed. */
final class TestLinks {
    private TestLinks() {}

    /** Makes one. Windows refuses it to an account without Developer Mode or administrator rights: the test is skipped there. */
    static void symbolicLink(File link, File target) throws IOException {
        try {
            Files.createSymbolicLink(link.toPath(), target.toPath());
        } catch (IOException refused) {
            if (System.getProperty("os.name").startsWith("Windows")) {
                assumeNoException("Windows makes symbolic links only with Developer Mode or as administrator", refused);
            }
            throw refused;
        }
    }
}
