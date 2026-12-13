package com.companionintelligence.scan;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;

import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

import org.junit.Test;

/**
 * The sealed format of the ScanKeystore plugin, on the JVM with an ordinary AES key in place of the Keystore's: a value
 * opens with its key and name only, a change to any byte is found, and nothing of the value is left readable.
 */
public class KeystoreSealTest {

    private static final String NAME = "companion-scan-portal-session";
    private static final byte[] VALUE = "{\"refreshToken\":\"made-up-refresh-token\"}".getBytes(StandardCharsets.UTF_8);

    private static SecretKey newKey() throws GeneralSecurityException {
        KeyGenerator generator = KeyGenerator.getInstance("AES");
        generator.init(256);
        return generator.generateKey();
    }

    private static void assertUnusable(SecretKey key, String name, byte[] sealed) throws GeneralSecurityException {
        try {
            KeystoreSeal.open(key, name, sealed);
            fail("opened");
        } catch (KeystoreSeal.Unusable expected) {
            // The plugin answers { lost: true } and deletes the file.
        }
    }

    @Test
    public void aValueOpensWithItsKeyAndName() throws Exception {
        SecretKey key = newKey();
        byte[] sealed = KeystoreSeal.seal(key, NAME, VALUE);
        assertArrayEquals(VALUE, KeystoreSeal.open(key, NAME, sealed));
        assertEquals(KeystoreSeal.VERSION, sealed[0]);
        assertEquals(12, sealed[1]);
        assertEquals(2 + 12 + VALUE.length + 16, sealed.length);
    }

    @Test
    public void theValueIsNotInTheSealedBytes() throws Exception {
        byte[] sealed = KeystoreSeal.seal(newKey(), NAME, VALUE);
        String asText = new String(sealed, StandardCharsets.ISO_8859_1);
        assertFalse(asText.contains("made-up-refresh-token"));
        assertFalse(asText.contains("refreshToken"));
    }

    @Test
    public void eachSealHasItsOwnIv() throws Exception {
        SecretKey key = newKey();
        byte[] first = KeystoreSeal.seal(key, NAME, VALUE);
        byte[] second = KeystoreSeal.seal(key, NAME, VALUE);
        assertNotEquals(Arrays.toString(Arrays.copyOfRange(first, 2, 14)), Arrays.toString(Arrays.copyOfRange(second, 2, 14)));
    }

    @Test
    public void anotherKeyOrNameDoesNotOpenIt() throws Exception {
        SecretKey key = newKey();
        byte[] sealed = KeystoreSeal.seal(key, NAME, VALUE);
        assertUnusable(newKey(), NAME, sealed);
        assertUnusable(key, "companion-scan-other", sealed);
    }

    @Test
    public void aChangeToAnyByteIsFound() throws Exception {
        SecretKey key = newKey();
        byte[] sealed = KeystoreSeal.seal(key, NAME, VALUE);
        for (int i = 0; i < sealed.length; i++) {
            byte[] changed = sealed.clone();
            changed[i] ^= 0x01;
            assertUnusable(key, NAME, changed);
        }
    }

    @Test
    public void bytesThatAreNotASealedValueAreUnusable() throws Exception {
        SecretKey key = newKey();
        byte[] sealed = KeystoreSeal.seal(key, NAME, VALUE);
        assertUnusable(key, NAME, null);
        assertUnusable(key, NAME, new byte[0]);
        assertUnusable(key, NAME, new byte[] { 1 });
        assertUnusable(key, NAME, Arrays.copyOf(sealed, 2 + 12 + 15));
        assertUnusable(key, NAME, VALUE);
    }

    @Test
    public void onlyAStorageKeyNamesAFile() {
        assertTrue(KeystoreSeal.isAllowedName(NAME));
        assertTrue(KeystoreSeal.isAllowedName("a"));
        for (String name : new String[] { null, "", "-a", "../a", "a/b", "A", "a.b", "a b", "a\u0000" }) {
            assertFalse(String.valueOf(name), KeystoreSeal.isAllowedName(name));
        }
        char[] tooLong = new char[KeystoreSeal.MAX_NAME_LENGTH + 1];
        Arrays.fill(tooLong, 'a');
        assertFalse(KeystoreSeal.isAllowedName(new String(tooLong)));
    }
}
