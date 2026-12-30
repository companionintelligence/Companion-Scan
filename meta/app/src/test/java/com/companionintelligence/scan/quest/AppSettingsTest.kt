package com.companionintelligence.scan.quest

import android.content.Context
import android.security.keystore.KeyPermanentlyInvalidatedException
import com.companionintelligence.scan.quest.auth.AesGcmBox
import com.companionintelligence.scan.quest.auth.AndroidKeystoreBox
import com.companionintelligence.scan.quest.auth.FoundApp
import com.companionintelligence.scan.quest.auth.FoundServers
import com.companionintelligence.scan.quest.auth.PendingSignIn
import com.companionintelligence.scan.quest.auth.PortalAccount
import com.companionintelligence.scan.quest.auth.SecretBox
import com.companionintelligence.scan.quest.auth.ShellSession
import com.companionintelligence.scan.quest.upload.PendingDelete
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.security.GeneralSecurityException
import java.security.KeyStoreException
import java.security.ProviderException
import java.util.Base64
import java.util.concurrent.Executor
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/**
 * What the app keeps in its preferences: the sign-ins sealed (AES-GCM, here with a key made for the test, since
 * Robolectric has no Android Keystore), never in plain text; the plain text an earlier build left removed only once it is
 * sealed; and a sealed sign-in dropped only when it will never open, not when the Keystore fails for a moment.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AppSettingsTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val prefs = context.getSharedPreferences("companion-scan-quest", Context.MODE_PRIVATE)

    private fun settings(key: SecretKey = KEY) = AppSettings(context, AesGcmBox({ key }))

    @Test fun guestGuessDelaySurvivesRestartAndASealedLoginStillCounts() {
        val a = settings()
        assertFalse(a.hasAccount())
        assertTrue(a.reserveRecoveryAttempt(10_000))
        assertFalse(settings().reserveRecoveryAttempt(12_999))
        assertTrue(settings().reserveRecoveryAttempt(13_000))
        a.session = ShellSession("test", "https://example.org/", "person@example.org")
        assertTrue(settings().hasAccount())
        a.session = null
        assertFalse(a.hasAccount())
    }

    @Test fun hideRoomSurvivesReopeningAndCanBeReversed() {
        assertFalse(settings().roomHidden)
        settings().roomHidden = true
        assertTrue(settings().roomHidden)
        settings().roomHidden = false
        assertFalse(settings().roomHidden)
    }

    @Test fun firstLaunchOffersQrUntilSkippedOrCompleted() {
        assertTrue(settings().offerPairingAtLaunch())
        assertTrue(settings().offerPairingAtLaunch())
        settings().finishWelcome()
        assertFalse(settings().offerPairingAtLaunch())
    }

    @Test fun upgradedSignedInOrLocalInstallDoesNotReopenWelcomeOnLogout() {
        val signed = settings()
        signed.session = ShellSession(SESSION_TOKEN, SERVER, "ada@example.org")
        assertFalse(settings().offerPairingAtLaunch())
        signed.session = null
        assertFalse(settings().offerPairingAtLaunch())
        prefs.edit().clear().commit()
        settings().recordLocalDataset = true
        assertFalse(settings().offerPairingAtLaunch())
        prefs.edit().clear().commit()
        settings().serverAddress = SERVER
        assertFalse(settings().offerPairingAtLaunch())
    }

    /** The opens again AppSettings hands off the main thread (the tests run on it, as the panel's reads do), run by hand. */
    private val reopens = ArrayList<Runnable>()

    private fun runReopens() {
        while (reopens.isNotEmpty()) reopens.removeAt(0).run()
    }

    /** Everything kept, as text: the preferences, and their file when it is on disk. */
    private fun everything(): String {
        val file = File(context.dataDir, "shared_prefs/companion-scan-quest.xml")
        return prefs.all.entries.joinToString("\n") { "${it.key}=${it.value}" } + "\n" + (if (file.exists()) file.readText() else "")
    }

    private fun assertNoSecretIsKept() {
        val kept = everything()
        for (secret in listOf(SESSION_TOKEN, VERIFIER, STATE, ACCESS_TOKEN, REFRESH_TOKEN)) assertFalse(secret, kept.contains(secret))
    }

    @Test
    fun theSignInsAreKeptSealed() {
        val s = settings()
        val session = ShellSession(SESSION_TOKEN, SERVER, "ada@example.org")
        val pending = PendingSignIn(VERIFIER, SERVER, 1_234L, STATE)
        val account = PortalAccount(PORTAL, ACCESS_TOKEN, REFRESH_TOKEN, 9_999L, "ada@example.org", "Ada", "openid profile email")
        s.session = session
        s.pending = pending
        s.portalAccount = account
        assertEquals(session, s.session)

        // Another instance opens them from the preferences.
        val again = settings()
        assertEquals(session, again.session)
        assertEquals(pending, again.pending)
        assertEquals(account, again.portalAccount)
        assertTrue(prefs.getString("sealed.session", null)!!.startsWith("v1:"))
        assertNoSecretIsKept()
    }

    @Test
    fun aSignInClearedIsGone() {
        val s = settings()
        s.session = ShellSession(SESSION_TOKEN, SERVER, null)
        s.portalAccount = PortalAccount(PORTAL, ACCESS_TOKEN, null, 0L, null, null, null)
        s.session = null
        s.portalAccount = null
        assertNull(s.session)
        assertFalse(prefs.contains("sealed.session"))
        assertFalse(prefs.contains("sealed.portalAccount"))
        assertNull(settings().session)
        assertNull(settings().portalAccount)
    }

    @Test
    fun aSignInAnEarlierBuildKeptInPlainTextIsSealedAndThePlainTextRemoved() {
        val old = listOf("sessionToken", "sessionServer", "sessionEmail", "signInVerifier", "signInServer", "signInStartedAt")
        prefs.edit()
            .putString("sessionToken", SESSION_TOKEN)
            .putString("sessionServer", SERVER)
            .putString("sessionEmail", "ada@example.org")
            .putString("signInVerifier", VERIFIER)
            .putString("signInServer", SERVER)
            .putLong("signInStartedAt", 1_234L)
            .commit()

        val s = settings()
        for (key in old) assertFalse(key, prefs.contains(key))
        assertNoSecretIsKept()
        assertEquals(ShellSession(SESSION_TOKEN, SERVER, "ada@example.org"), s.session)
        assertEquals("an earlier build's sign-in had no state", PendingSignIn(VERIFIER, SERVER, 1_234L, null), s.pending)
        assertEquals(ShellSession(SESSION_TOKEN, SERVER, "ada@example.org"), settings().session)
    }

    @Test
    fun aSignInAnEarlierBuildKeptWithATokenNoHeaderCanCarryReadsAsSignedOutAndIsDropped() {
        // Builds before 2026-12-06 kept whatever token a server or the Portal sent. OkHttp refuses one with a line break in
        // it in every request, and its refusal quotes the token: so it is never used, and goes.
        val box = AesGcmBox({ KEY })
        val session = buildJsonObject {
            put("token", "made-up\nsecret-part")
            put("server", SERVER)
            put("email", "ada@example.org")
        }
        val account = buildJsonObject {
            put("portal", PORTAL)
            put("accessToken", ACCESS_TOKEN)
            put("refreshToken", "made-up\r\nrefresh")
            put("expiresAt", 9_999L)
        }
        prefs.edit()
            .putString("sealed.session", box.seal("sealed.session", session.toString()))
            .putString("sealed.portalAccount", box.seal("sealed.portalAccount", account.toString()))
            .commit()
        val s = settings()
        assertNull(s.session)
        assertNull(s.portalAccount)
        assertFalse(prefs.contains("sealed.session"))
        assertFalse(prefs.contains("sealed.portalAccount"))
        // And an access token so kept, read by another launch.
        val unusable = buildJsonObject {
            put("portal", PORTAL)
            put("accessToken", "made-up\u0000access")
        }
        prefs.edit().putString("sealed.portalAccount", box.seal("sealed.portalAccount", unusable.toString())).commit()
        assertNull(settings().portalAccount)
        assertFalse(prefs.contains("sealed.portalAccount"))
    }

    @Test
    fun aPlainTextTokenNoHeaderCanCarryIsNotSealedButRemoved() {
        prefs.edit()
            .putString("sessionToken", "made-up\nsecret-part")
            .putString("sessionServer", SERVER)
            .putString("sessionEmail", "ada@example.org")
            .commit()
        val s = settings()
        assertNull(s.session)
        assertFalse(prefs.contains("sessionToken"))
        assertFalse(prefs.contains("sealed.session"))
    }

    @Test
    fun aSealedSignInIsNotReplacedByPlainTextLeftBeside() {
        settings().session = ShellSession(SESSION_TOKEN, SERVER, "ada@example.org")
        prefs.edit().putString("sessionToken", "test-older-token").putString("sessionServer", "https://lab.example.org:5173/").commit()
        val s = settings()
        assertEquals(ShellSession(SESSION_TOKEN, SERVER, "ada@example.org"), s.session)
        assertFalse(prefs.contains("sessionToken"))
        assertFalse(everything().contains("test-older-token"))
    }

    @Test
    fun aSignInSealedWithAnotherKeyIsDropped() {
        settings().session = ShellSession(SESSION_TOKEN, SERVER, null)
        val reinstalled = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        assertNull(settings(reinstalled).session)
        assertFalse("it can never be opened, so it goes", prefs.contains("sealed.session"))
    }

    @Test
    fun aSealedTextMovedToAnotherPreferenceDoesNotOpen() {
        settings().session = ShellSession(SESSION_TOKEN, SERVER, null)
        prefs.edit().putString("sealed.portalAccount", prefs.getString("sealed.session", null)).commit()
        assertNull(settings().portalAccount)
        assertEquals(ShellSession(SESSION_TOKEN, SERVER, null), settings().session)
    }

    @Test
    fun aSignInTheKeystoreCannotSealIsNotKept() {
        var seals = 0
        val broken = object : SecretBox {
            override fun seal(name: String, plain: String): String {
                seals++
                throw KeyStoreException("the key is gone")
            }
            override fun open(name: String, sealed: String): SecretBox.Opened = SecretBox.Opened.Unavailable("KeyStoreException")
        }
        val s = AppSettings(context, broken)
        s.session = ShellSession(SESSION_TOKEN, SERVER, null)
        assertEquals("the Keystore is asked twice before the sign-in is given up", 2, seals)
        s.portalAccount = PortalAccount(PORTAL, ACCESS_TOKEN, REFRESH_TOKEN, 0L, null, null, null)
        assertNull(s.session)
        assertNull(s.portalAccount)
        assertNoSecretIsKept()
    }

    @Test
    fun aKeystoreThatFailsForAMomentKeepsTheSignInAndOpensItAgainOffTheMainThread() {
        val session = ShellSession(SESSION_TOKEN, SERVER, "ada@example.org")
        settings().session = session
        val sealedText = prefs.getString("sealed.session", null)
        val box = FlakyBox(failures = 1)
        var now = 1_000L
        val s = AppSettings(context, box, Executor { reopens += it }) { now }

        assertNull("the Keystore failed this time: it reads as nothing", s.session)
        assertEquals("but the sealed text is kept", sealedText, prefs.getString("sealed.session", null))
        now += 4_999L
        assertNull(s.session)
        assertEquals("not asked again before the wait is over", 1, box.opens)
        now += 1L
        assertNull("the main thread does not wait for the Keystore", s.session)
        assertEquals(1, box.opens)
        assertEquals("the open again is handed to a background thread", 1, reopens.size)
        assertNull(s.session)
        assertEquals("one open again at a time", 1, reopens.size)
        runReopens()
        assertEquals(2, box.opens)
        assertEquals("what it opened is read from the cache", session, s.session)
        assertEquals("then it is kept open", 2, box.opens)
        assertEquals(session, settings().session)
    }

    @Test
    fun aKeystoreThatKeepsFailingIsAskedLessOftenUpToAMinute() {
        settings().session = ShellSession(SESSION_TOKEN, SERVER, null)
        val box = FlakyBox(failures = 7)
        var now = 0L
        val s = AppSettings(context, box, Executor { reopens += it }) { now }
        assertNull(s.session)
        val waits = mutableListOf<Long>()
        repeat(6) {
            val opens = box.opens
            var waited = 0L
            // A read a second, as the panel's: each hands the open off once the wait is over.
            while (box.opens == opens) {
                now += 1_000L
                waited += 1_000L
                assertNull(s.session)
                runReopens()
            }
            waits += waited
        }
        assertEquals(listOf(5_000L, 10_000L, 20_000L, 40_000L, 60_000L, 60_000L), waits)
        now += 60_000L
        assertNull(s.session)
        runReopens()
        assertEquals("the Keystore works again: opened, and the waits start over", ShellSession(SESSION_TOKEN, SERVER, null), s.session)
        assertEquals(8, box.opens)
    }

    @Test
    fun aReaderOffTheMainThreadOpensItAgainItselfOnceTheWaitIsOver() {
        val session = ShellSession(SESSION_TOKEN, SERVER, null)
        settings().session = session
        val box = FlakyBox(failures = 1)
        var now = 0L
        val s = AppSettings(context, box, Executor { reopens += it }) { now }
        assertNull(s.session)
        now += 5_000L
        // An upload's thread (SessionBearer) needs the token for the request it is sending: it opens the key itself.
        var read: ShellSession? = null
        Thread { read = s.session }.apply {
            start()
            join(10_000)
        }
        assertEquals(session, read)
        assertTrue("nothing was handed off", reopens.isEmpty())
        assertEquals(session, s.session)
        assertEquals(2, box.opens)
    }

    @Test
    fun aSignInWrittenWhileTheKeystoreFailsIsTheOneRead() {
        settings().session = ShellSession(SESSION_TOKEN, SERVER, null)
        val box = FlakyBox(failures = 1)
        val s = AppSettings(context, box) { 0L }
        assertNull(s.session)
        val newer = ShellSession("test-newer-session-made-up", SERVER, "ada@example.org")
        s.session = newer
        assertEquals("the wait is for the text that failed, not for one written since", newer, s.session)
        assertEquals(newer, settings().session)
    }

    @Test
    fun aSignInAnEarlierBuildKeptStaysInPlainTextUntilItCanBeSealed() {
        prefs.edit()
            .putString("sessionToken", SESSION_TOKEN)
            .putString("sessionServer", SERVER)
            .putString("signInVerifier", VERIFIER)
            .putString("signInServer", SERVER)
            .putLong("signInStartedAt", 1_234L)
            .commit()
        val cannotSeal = FlakyBox(failures = 0, seals = false)

        val s = AppSettings(context, cannotSeal)
        assertEquals("this run uses it, from memory", ShellSession(SESSION_TOKEN, SERVER, null), s.session)
        assertEquals(PendingSignIn(VERIFIER, SERVER, 1_234L, null), s.pending)
        assertEquals("the plain text is not removed: nothing else holds it", SESSION_TOKEN, prefs.getString("sessionToken", null))
        assertEquals(VERIFIER, prefs.getString("signInVerifier", null))
        assertFalse(prefs.contains("sealed.session"))

        // The next launch, with a Keystore that works, seals it and only then removes the plain text.
        val later = settings()
        assertEquals(ShellSession(SESSION_TOKEN, SERVER, null), later.session)
        assertEquals(PendingSignIn(VERIFIER, SERVER, 1_234L, null), later.pending)
        assertTrue(prefs.contains("sealed.session"))
        assertTrue(prefs.contains("sealed.signInPending"))
        assertNoSecretIsKept()
    }

    @Test
    fun signingOutAfterASignInCouldNotBeSealedRemovesItsPlainText() {
        prefs.edit().putString("sessionToken", SESSION_TOKEN).putString("sessionServer", SERVER).commit()
        prefs.edit().putString("signInVerifier", VERIFIER).putString("signInServer", SERVER).commit()
        val s = AppSettings(context, FlakyBox(failures = 0, seals = false))
        assertEquals(ShellSession(SESSION_TOKEN, SERVER, null), s.session)

        s.session = null
        s.pending = null
        assertNull(s.session)
        assertNull(s.pending)
        for (key in listOf("sessionToken", "sessionServer", "signInVerifier", "signInServer")) assertFalse(key, prefs.contains(key))
        assertNull(settings().session)
        assertNoSecretIsKept()
    }

    @Test
    fun panelWristPersistsIndependentlyOfTheStylusAndDefaultsToLeft() {
        assertEquals(Hand.LEFT, settings().panelWrist)
        settings().panelWrist = Hand.RIGHT
        settings().stylus = Stylus.RIGHT_HAND
        assertEquals(Hand.RIGHT, settings().panelWrist)
        assertEquals("right", prefs.getString("panelWrist", null))
        settings().panelWrist = Hand.LEFT
        assertEquals(Hand.LEFT, settings().panelWrist)
        prefs.edit().putString("panelWrist", "unknown").commit()
        assertEquals(Hand.LEFT, settings().panelWrist)
        prefs.edit().putInt("panelWrist", 1).commit()
        assertEquals(Hand.LEFT, settings().panelWrist)
    }

    @Test
    fun theStylusIsOffUntilSetAndKeptForTheNextLaunch() {
        assertEquals("a first run", Stylus.OFF, settings().stylus)
        settings().stylus = Stylus.LEFT_HAND
        assertEquals("another instance, as at the next launch", Stylus.LEFT_HAND, settings().stylus)
        assertEquals("kept by its own name", "left", prefs.getString("stylus", null))
        settings().stylus = Stylus.RIGHT_HAND
        assertEquals(Stylus.RIGHT_HAND, settings().stylus)
        settings().stylus = Stylus.OFF
        assertEquals(Stylus.OFF, settings().stylus)
    }

    @Test
    fun aStylusSettingThisBuildDoesNotKnowReadsAsOff() {
        prefs.edit().putString("stylus", "both hands").commit()
        assertEquals(Stylus.OFF, settings().stylus)
        prefs.edit().putInt("stylus", 2).commit()
        assertEquals("not text", Stylus.OFF, settings().stylus)
    }

    @Test
    fun theKeystoreBoxWithNoKeystoreSealsNothingAndDropsNothing() {
        // Robolectric has no AndroidKeyStore provider: every use of the key fails, as a Keystore that is down does.
        val box = AndroidKeystoreBox("companion-scan-quest-test")
        assertThrows(GeneralSecurityException::class.java) { box.seal("sealed.session", "{}") }
        val wellFormed = "v1:" + B64.encodeToString(ByteArray(12)) + "." + B64.encodeToString(ByteArray(32))
        assertTrue(box.open("sealed.session", wellFormed) is SecretBox.Opened.Unavailable)
        assertEquals(SecretBox.Opened.NotThisBox, box.open("sealed.session", "v1:not-sealed"))
        assertEquals(SecretBox.Opened.NotThisBox, box.open("sealed.session", "plain text"))

        // The app's own settings with it: a sign-in sealed before is kept for a later launch, and a new one is not written.
        settings().session = ShellSession(SESSION_TOKEN, SERVER, null)
        val sealedText = prefs.getString("sealed.session", null)
        val s = AppSettings(context)
        assertNull(s.session)
        assertEquals(sealedText, prefs.getString("sealed.session", null))
        assertEquals(ShellSession(SESSION_TOKEN, SERVER, null), settings().session)
        s.portalAccount = PortalAccount(PORTAL, ACCESS_TOKEN, REFRESH_TOKEN, 0L, null, null, null)
        assertNull(s.portalAccount)
        assertNoSecretIsKept()
    }

    @Test
    fun aKeystoreServiceThatFailsInTheMiddleOfACallKeepsTheSignIn() {
        // keystore2 restarting fails a call with a ProviderException: a RuntimeException, not a KeyStoreException.
        val box = AndroidKeystoreBox("companion-scan-quest-test") { throw ProviderException("keystore2 is restarting") }
        val sealing = assertThrows(GeneralSecurityException::class.java) { box.seal("sealed.session", "{}") }
        assertTrue("${sealing.cause}", sealing.cause is ProviderException)
        val wellFormed = "v1:" + B64.encodeToString(ByteArray(12)) + "." + B64.encodeToString(ByteArray(32))
        assertEquals(SecretBox.Opened.Unavailable("ProviderException"), box.open("sealed.session", wellFormed))

        // In the app's settings: the sign-in sealed before is kept for a later read, and a new one is not written.
        settings().session = ShellSession(SESSION_TOKEN, SERVER, null)
        val sealedText = prefs.getString("sealed.session", null)
        val s = AppSettings(context, box, Executor { reopens += it })
        assertNull(s.session)
        assertEquals(sealedText, prefs.getString("sealed.session", null))
        s.portalAccount = PortalAccount(PORTAL, ACCESS_TOKEN, REFRESH_TOKEN, 0L, null, null, null)
        assertNull(s.portalAccount)
        assertNoSecretIsKept()
        assertEquals(ShellSession(SESSION_TOKEN, SERVER, null), settings().session)
    }

    @Test
    fun theBoxDropsOnlyWhatWillNeverOpen() {
        val box = AesGcmBox({ KEY })
        val sealed = box.seal("sealed.session", "{\"token\":\"x\"}")
        assertEquals(SecretBox.Opened.Text("{\"token\":\"x\"}"), box.open("sealed.session", sealed))

        // Will never open: another preference's, another key's, changed, or not one of the box's texts at all.
        assertEquals(SecretBox.Opened.NotThisBox, box.open("sealed.portalAccount", sealed))
        val otherKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        assertEquals(SecretBox.Opened.NotThisBox, AesGcmBox({ otherKey }).open("sealed.session", sealed))
        val (iv, body) = sealed.removePrefix("v1:").split('.')
        val flipped = Base64.getUrlDecoder().decode(body).also { it[0] = (it[0].toInt() xor 1).toByte() }
        val changed = "v1:$iv." + B64.encodeToString(flipped)
        assertEquals(SecretBox.Opened.NotThisBox, box.open("sealed.session", changed))
        for (text in listOf("", "v1:", "v1:a.b.c", "v1:%%.%%", "v2:" + sealed.substringAfter(':'), "v1:" + B64.encodeToString(ByteArray(12)) + ".AAAA")) {
            assertEquals(text, SecretBox.Opened.NotThisBox, box.open("sealed.session", text))
        }

        // A key that cannot be had this time: kept, to try again. A key gone for good (as the Keystore box tells it): dropped.
        val down = AesGcmBox({ throw KeyStoreException("keystore2 is restarting") })
        assertEquals(SecretBox.Opened.Unavailable("KeyStoreException"), down.open("sealed.session", sealed))
        val gone = AesGcmBox({ throw KeyPermanentlyInvalidatedException() }) { it is KeyPermanentlyInvalidatedException }
        assertEquals(SecretBox.Opened.NotThisBox, gone.open("sealed.session", sealed))
        assertTrue(AesGcmBox({ throw KeyPermanentlyInvalidatedException() }).open("sealed.session", sealed) is SecretBox.Opened.Unavailable)
    }

    /** [AesGcmBox] with the test key, whose first [failures] opens fail as a Keystore that is down does; sealing fails unless [seals]. */
    private class FlakyBox(private var failures: Int, private val seals: Boolean = true) : SecretBox {
        private val real = AesGcmBox({ KEY })
        var opens = 0

        override fun seal(name: String, plain: String): String =
            if (seals) real.seal(name, plain) else throw KeyStoreException("keystore2 is restarting")

        override fun open(name: String, sealed: String): SecretBox.Opened {
            opens++
            if (failures > 0) {
                failures--
                return SecretBox.Opened.Unavailable("ProviderException")
            }
            return real.open(name, sealed)
        }
    }

    @Test
    fun theFoundServersTheDeletesTheConsentAndTheCodesRoundTrip() {
        val s = settings()
        val found = FoundServers(
            scan = FoundApp(SERVER, "Kitchen Hub", "https://scan.example.org:5173", null),
            memory = FoundApp("https://memory.example.org/", "Kitchen Hub", null, "lan"),
            atMs = 42L,
        )
        val deletes = listOf(
            PendingDelete(SERVER, "s1", 7L),
            PendingDelete(SERVER, "s2", 8L, lastStatus = 503),
            PendingDelete(SERVER, "s3", 9L, lastStatus = 200, offRoute = true),
        )
        s.foundServers = found
        s.pendingDeletes = deletes
        ScanConsent(s).grant(SERVER, "ada@example.org")
        s.seenCodes = listOf("AbC-_1", "xyz")

        val again = settings()
        assertEquals(found, again.foundServers)
        assertEquals(deletes, again.pendingDeletes)
        assertTrue(ScanConsent(again).isGranted(SERVER, "ada@example.org"))
        assertEquals(listOf("AbC-_1", "xyz"), again.seenCodes)

        s.foundServers = FoundServers(null, null, 43L)
        assertEquals(FoundServers(null, null, 43L), again.foundServers)
        s.foundServers = null
        s.pendingDeletes = emptyList()
        s.consentRecords = null
        s.seenCodes = emptyList()
        assertNull(again.foundServers)
        assertTrue(again.pendingDeletes.isEmpty())
        assertNull(again.consentRecords)
        assertTrue(again.seenCodes.isEmpty())
    }

    private companion object {
        val KEY: SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val B64: Base64.Encoder = Base64.getUrlEncoder().withoutPadding()
        const val SERVER = "https://scan.example.org:5173/"
        const val PORTAL = "https://portal.example.org"

        // Made-up values for the test: none signs anyone in anywhere.
        const val SESSION_TOKEN = "test-session-token-made-up"
        const val VERIFIER = "test-verifier-made-up-0123456789abcdefghijklmn"
        const val STATE = "test-state-made-up-0123456789abcdefghijklmnop"
        const val ACCESS_TOKEN = "test-access-token-made-up"
        const val REFRESH_TOKEN = "test-refresh-token-made-up"
    }
}
