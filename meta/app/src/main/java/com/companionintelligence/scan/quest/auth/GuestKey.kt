package com.companionintelligence.scan.quest.auth

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The guest's code is only useful on this installation. Derive one recording key with a
 * non-exportable per-installation HMAC key. Never persist the code or the recording key.
 * The opaque lookup id can be used for consent, but cannot open any record on its own.
 */
class GuestKey private constructor(val server: String, private val secret: SecretKey) {
    internal val id = MessageDigest.getInstance("SHA-256").digest(secret.encoded).joinToString("") { "%02x".format(it) }
    override fun equals(other: Any?) = other is GuestKey && server == other.server && id == other.id
    override fun hashCode() = id.hashCode()
    override fun toString() = "GuestKey(redacted)"

    internal fun seal(name: String, bytes: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secret)
        check(cipher.iv.size == IV_SIZE)
        cipher.updateAAD(name.toByteArray())
        return cipher.iv + cipher.doFinal(bytes)
    }

    internal fun open(name: String, record: ByteArray): ByteArray {
        require(record.size > OVERHEAD)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, record, 0, IV_SIZE))
        cipher.updateAAD(name.toByteArray())
        return cipher.doFinal(record, IV_SIZE, record.size - IV_SIZE)
    }

    companion object {
        private const val IV_SIZE = 12
        internal const val OVERHEAD = IV_SIZE + 16
        private const val ALIAS = "scan.quest.guest.v1"
        internal const val LENGTH = 12
        private val random = SecureRandom()
        internal fun newCode() = buildString { repeat(LENGTH) { append(random.nextInt(10)) } }

        internal fun derive(server: String, code: String, deviceKey: SecretKey): GuestKey {
            require(server.isNotBlank() && code.length == LENGTH && code.all { it in '0'..'9' })
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(deviceKey)
            val key = mac.doFinal(("scan.guest.v1\u0000" + server + "\u0000" + code).toByteArray())
            return GuestKey(server, SecretKeySpec(key, "AES"))
        }

        /** Call on an IO thread. Recovery never generates a replacement key. */
        @Synchronized internal fun unlock(server: String, code: String, create: Boolean): GuestKey {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val key = store.getKey(ALIAS, null) as? SecretKey ?: run {
                check(create && !store.containsAlias(ALIAS))
                val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256, "AndroidKeyStore")
                generator.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setDigests(KeyProperties.DIGEST_SHA256).setKeySize(256).build())
                generator.generateKey()
            }
            return derive(server, code, key)
        }
    }
}
