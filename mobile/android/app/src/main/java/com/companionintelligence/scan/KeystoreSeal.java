package com.companionintelligence.scan;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.util.Arrays;

import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The sealed file format of the ScanKeystore plugin (ScanKeystorePlugin): a value encrypted with AES-GCM under a key
 * the caller holds, which in the app is an Android Keystore key that never leaves the Keystore. It has no Android types
 * in it, so the round trip is unit-tested on the JVM with an ordinary AES key (KeystoreSealTest).
 *
 * Format, version 1:
 *   byte 0          the version, 1
 *   byte 1          n, the length of the IV
 *   bytes 2..2+n    the IV, which the cipher chose (the Android Keystore will not take one from the caller)
 *   the rest        the ciphertext, with GCM's 128-bit tag at its end
 *
 * The value's name is the GCM associated data, so a sealed file renamed to another name does not open.
 *
 * Nothing here logs, and an exception thrown here carries fixed words or the cipher's own, never the value.
 */
final class KeystoreSeal {

    static final int VERSION = 1;
    static final String TRANSFORMATION = "AES/GCM/NoPadding";
    static final int TAG_BITS = 128;
    /** The shortest and longest IV a sealed value may carry. The Keystore's GCM IV is 12 bytes. */
    static final int MIN_IV_BYTES = 12;
    static final int MAX_IV_BYTES = 16;
    /** A name is a storage key of the web app's: a few lower-case words joined by hyphens. */
    static final int MAX_NAME_LENGTH = 64;

    /** Sealed bytes that cannot be opened: not this format, made for another name, or not made with this key. */
    static final class Unusable extends Exception {
        private static final long serialVersionUID = 1L;

        Unusable(String fixedWords) {
            super(fixedWords);
        }
    }

    private KeystoreSeal() {}

    /** Whether `name` may name a sealed value: it is also the file's name, so nothing that could leave the folder. */
    static boolean isAllowedName(String name) {
        if (name == null || name.isEmpty() || name.length() > MAX_NAME_LENGTH) return false;
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            boolean allowed = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || (c == '-' && i > 0);
            if (!allowed) return false;
        }
        return true;
    }

    private static byte[] associatedData(String name) {
        return ("ScanKeystore/" + VERSION + "/" + name).getBytes(StandardCharsets.UTF_8);
    }

    /** `plain`, sealed under `key` for `name`. */
    static byte[] seal(Key key, String name, byte[] plain) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        // No IV is passed: the cipher picks a fresh one. A Keystore key made with randomized encryption refuses any other.
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        if (iv == null || iv.length < MIN_IV_BYTES || iv.length > MAX_IV_BYTES) {
            throw new GeneralSecurityException("The cipher gave no usable IV");
        }
        cipher.updateAAD(associatedData(name));
        byte[] body = cipher.doFinal(plain);
        byte[] sealed = new byte[2 + iv.length + body.length];
        sealed[0] = (byte) VERSION;
        sealed[1] = (byte) iv.length;
        System.arraycopy(iv, 0, sealed, 2, iv.length);
        System.arraycopy(body, 0, sealed, 2 + iv.length, body.length);
        return sealed;
    }

    /**
     * The value sealed in `sealed` for `name`. Throws Unusable when the bytes are not a sealed value of this format, or
     * do not open with `key` (another key, another name, or changed bytes: GCM's tag check fails). Throws the cipher's
     * GeneralSecurityException when `key` itself cannot be used, such as a Keystore key permanently invalidated.
     */
    static byte[] open(Key key, String name, byte[] sealed) throws GeneralSecurityException, Unusable {
        if (sealed == null || sealed.length < 2) throw new Unusable("The sealed value is too short");
        if ((sealed[0] & 0xff) != VERSION) throw new Unusable("The sealed value is of another version");
        int ivLength = sealed[1] & 0xff;
        if (ivLength < MIN_IV_BYTES || ivLength > MAX_IV_BYTES) throw new Unusable("The sealed value has no usable IV");
        if (sealed.length < 2 + ivLength + TAG_BITS / 8) throw new Unusable("The sealed value is too short");
        byte[] iv = Arrays.copyOfRange(sealed, 2, 2 + ivLength);
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
        cipher.updateAAD(associatedData(name));
        try {
            return cipher.doFinal(sealed, 2 + ivLength, sealed.length - 2 - ivLength);
        } catch (AEADBadTagException changed) {
            throw new Unusable("The sealed value does not open with this key");
        }
    }
}
