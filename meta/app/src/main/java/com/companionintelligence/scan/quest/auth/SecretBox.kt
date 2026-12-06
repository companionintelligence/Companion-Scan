package com.companionintelligence.scan.quest.auth

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.util.Base64
import javax.crypto.BadPaddingException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Seals the sign-in secrets the app keeps in its private preferences (AppSettings): the browser sign-in's verifier and
 * session token, and the CI Portal's access and refresh tokens. The preferences hold only what [seal] returns.
 */
interface SecretBox {
    /** [plain] sealed for the preference [name]. Throws GeneralSecurityException when the key cannot be used. */
    fun seal(name: String, plain: String): String

    /** What [sealed] holds for the preference [name] ([Opened]). Never throws. */
    fun open(name: String, sealed: String): Opened

    /** What opening a sealed text came to. */
    sealed interface Opened {
        data class Text(val plain: String) : Opened

        /**
         * It will never open: not a text this box sealed for this preference with this key. Another key sealed it (the
         * app was reinstalled, or the key is gone for good), it was changed, or it was moved from another preference.
         * Only this lets the caller drop it.
         */
        object NotThisBox : Opened

        /** The Keystore failed this time (its service, a load, a provider error): the text is kept, and may open later. */
        data class Unavailable(val why: String) : Opened
    }
}

/**
 * AES-256-GCM with [key]: a fresh 12-byte IV from the cipher for each seal (Android Keystore refuses one the app picks), a
 * 128-bit tag, and the preference's name as associated data, so a sealed text copied to another preference does not open.
 * The sealed form is `v1:<IV>.<ciphertext and tag>`, both base64url.
 *
 * Opening tells a text that will never open (a malformed one, or a tag that does not match: AEADBadTagException, a
 * BadPaddingException) from a key that could not be used this time (any other GeneralSecurityException, [key] throwing
 * among them), unless [gone] says that failure means the key is gone for good.
 */
class AesGcmBox(
    private val key: () -> SecretKey,
    private val gone: (GeneralSecurityException) -> Boolean = { false },
) : SecretBox {
    override fun seal(name: String, plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
        val sealed = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return PREFIX + ENCODER.encodeToString(cipher.iv) + "." + ENCODER.encodeToString(sealed)
    }

    override fun open(name: String, sealed: String): SecretBox.Opened {
        if (!sealed.startsWith(PREFIX)) return SecretBox.Opened.NotThisBox
        val parts = sealed.substring(PREFIX.length).split('.')
        if (parts.size != 2) return SecretBox.Opened.NotThisBox
        val iv: ByteArray
        val body: ByteArray
        try {
            iv = DECODER.decode(parts[0])
            body = DECODER.decode(parts[1])
        } catch (_: IllegalArgumentException) {
            return SecretBox.Opened.NotThisBox
        }
        if (iv.size != IV_BYTES || body.size < TAG_BITS / 8) return SecretBox.Opened.NotThisBox
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, iv))
            cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
            SecretBox.Opened.Text(String(cipher.doFinal(body), Charsets.UTF_8))
        } catch (_: BadPaddingException) {
            // AEADBadTagException among them: another key, a changed text, or another preference's.
            SecretBox.Opened.NotThisBox
        } catch (e: GeneralSecurityException) {
            if (gone(e)) SecretBox.Opened.NotThisBox else SecretBox.Opened.Unavailable(e.javaClass.simpleName)
        }
    }

    private companion object {
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val PREFIX = "v1:"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
        val ENCODER: Base64.Encoder = Base64.getUrlEncoder().withoutPadding()
        val DECODER: Base64.Decoder = Base64.getUrlDecoder()
    }
}

/**
 * [AesGcmBox] with a key that lives in the Android Keystore and never leaves it: made on first use under [alias], for
 * encrypting and decrypting with GCM only. Uninstalling the app deletes the key, and with it every sealed text, as it
 * deletes the preferences. No new dependency: the platform's own Keystore and JCA. The JVM tests seal with a software key
 * instead (AesGcmBox), since Robolectric has no Keystore.
 *
 * The Keystore service can fail in the middle of a call with a RuntimeException (a ProviderException when keystore2
 * restarts) rather than a GeneralSecurityException: [seal] turns it into the one its callers catch, and [open] answers
 * Unavailable, so a sign-in is kept and tried again, never dropped for it. [keyStore] gets the loaded Keystore; the tests
 * give one that throws, since Robolectric has none and its own failure is a checked KeyStoreException.
 */
class AndroidKeystoreBox(
    private val alias: String = ALIAS,
    private val keyStore: () -> KeyStore = { KeyStore.getInstance(PROVIDER).apply { load(null) } },
) : SecretBox {
    @Volatile
    private var cached: SecretKey? = null

    // A key the Keystore invalidated for good opens nothing it sealed; every other failure may pass.
    private val box = AesGcmBox(::key) { it is KeyPermanentlyInvalidatedException }

    override fun seal(name: String, plain: String): String = try {
        box.seal(name, plain)
    } catch (e: GeneralSecurityException) {
        throw e
    } catch (e: RuntimeException) {
        // The Keystore service failed (a ProviderException, say): to the caller, a key that cannot be used.
        throw GeneralSecurityException("the Android Keystore failed (${e.javaClass.simpleName})", e)
    }

    override fun open(name: String, sealed: String): SecretBox.Opened = try {
        box.open(name, sealed)
    } catch (e: RuntimeException) {
        // The Keystore service failed (a ProviderException, say): this time, not for good.
        SecretBox.Opened.Unavailable(e.javaClass.simpleName)
    }

    private fun key(): SecretKey = cached ?: synchronized(this) {
        cached ?: try {
            load() ?: generate()
        } catch (e: IOException) {
            throw GeneralSecurityException("the Android Keystore could not be loaded", e)
        }.also { cached = it }
    }

    private fun load(): SecretKey? = keyStore().getKey(alias, null) as? SecretKey

    private fun generate(): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
        generator.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val PROVIDER = "AndroidKeyStore"
        const val ALIAS = "companion-scan-quest-sign-in"
    }
}
