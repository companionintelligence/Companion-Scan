package com.companionintelligence.scan;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.InvalidKeyException;
import java.security.Key;
import java.security.KeyStore;
import java.security.ProviderException;
import java.security.UnrecoverableKeyException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import javax.crypto.KeyGenerator;

/**
 * ScanKeystore: where the Android app keeps its Companion Portal sign-in (src/shared/portal-session.ts) and its Scan
 * server's session token (src/shared/shell-session-store.ts), sealed with a key of the Android Keystore, instead of in
 * the WebView's storage in plain text.
 *
 * get, set and remove are the iOS ScanKeychain plugin's methods. set seals the value with AES-256-GCM under one key
 * the Keystore makes the first time (KEY_ALIAS): the key never leaves the Keystore, so the sealed file is of no use
 * without this install on this phone. The file is in the app's no-backup folder (getNoBackupFilesDir), which Android
 * leaves out of cloud backup and device-to-device transfer; the manifest leaves out everything else too
 * (data_extraction_rules.xml). The format is KeystoreSeal's.
 *
 * Of the Portal sign-in the page keeps only the refresh token, and what it found with it, sealed. Its access token is
 * held for this run of the app alone (hold and held): in memory, never written, and gone when Android ends the app's
 * process. A page opened later in the same run takes it from there instead of renewing it at the Portal. The page holds
 * no refresh token, except a renewal's that set refused: that is then the run's one copy, until a later set seals it.
 *
 * A sealed value that can no longer be opened is lost: the Keystore key is gone or unusable (Android invalidated it,
 * the Keystore was reset, the file came back from a restore without its key), or the file was changed. get then deletes
 * the file, and a key that can no longer be used, and answers { lost: true }, so the page asks the person to sign in
 * again. set replaces a key that can no longer be used with a new one.
 *
 * Nothing here logs. A rejection's words are fixed and say nothing of the value. Capacitor itself logs each call's
 * data, values included, in a debuggable build unless loggingBehavior is "none", which capacitor.config.ts sets for
 * Android.
 *
 * Capacitor runs these methods one at a time on its plugin thread, so the file is never written and read at once.
 * Everything used is on Android 7.0 (API 24), the app's minSdk: the Keystore's KeyGenParameterSpec and GCM came in
 * API 23. Not yet run on a device, nor built by Gradle in the change that added it: it was compiled with javac against
 * the API 36 android.jar and Capacitor's sources.
 */
@CapacitorPlugin(name = "ScanKeystore")
public class ScanKeystorePlugin extends Plugin {

    static final String KEYSTORE = "AndroidKeyStore";
    /** The one Keystore key every sealed value of this app is sealed with. */
    static final String KEY_ALIAS = "companion-scan-store";
    /** The folder, under the no-backup folder, that holds one sealed file per name. */
    static final String FOLDER = "scan-keystore";

    /** What hold() was given, for this run of the app. Never written anywhere. */
    private static final Map<String, String> HELD = new ConcurrentHashMap<>();

    /** The value sealed under `key`, or nothing. { lost: true } when one was kept and can no longer be opened. */
    @PluginMethod
    public void get(PluginCall call) {
        String name = nameOf(call);
        if (name == null) return;
        AtomicFile file = fileFor(name);
        byte[] sealed;
        try {
            sealed = file.readFully();
        } catch (FileNotFoundException none) {
            call.resolve(new JSObject());
            return;
        } catch (IOException unreadable) {
            call.reject("The sealed value could not be read.", "READ_FAILED");
            return;
        }
        try {
            Key key = storedKey();
            if (key == null) {
                // The file outlived its key: a Keystore reset, or a restore that brought the file back alone.
                lost(call, name, file, false);
                return;
            }
            JSObject answer = new JSObject();
            answer.put("value", new String(KeystoreSeal.open(key, name, sealed), StandardCharsets.UTF_8));
            call.resolve(answer);
        } catch (KeystoreSeal.Unusable changed) {
            // Not sealed by this key for this name, or changed since: it can never be opened.
            lost(call, name, file, false);
        } catch (UnrecoverableKeyException | InvalidKeyException unusableKey) {
            // The key itself cannot be used any more. KeyPermanentlyInvalidatedException is an InvalidKeyException.
            lost(call, name, file, true);
        } catch (GeneralSecurityException | IOException | ProviderException failed) {
            // The Keystore did not answer this time. The file is kept, and read again by a later page.
            call.reject("The sealed value could not be read.", "READ_FAILED");
        }
    }

    /** Seals `value` under `key`, in place of what was sealed there and of anything held for it. */
    @PluginMethod
    public void set(PluginCall call) {
        String name = nameOf(call);
        if (name == null) return;
        String value = call.getString("value");
        if (value == null) {
            call.reject("No value was given.", "NO_VALUE");
            return;
        }
        if (DeliveryBoundary.sessionKey(name)) ScanDeliveryPlugin.cancel(getContext());
        // Anything held is older than this value. A later page must not read it in place of this one, even if sealing fails.
        HELD.remove(name);
        AtomicFile file = fileFor(name);
        FileOutputStream out = null;
        try {
            byte[] sealed = sealWithUsableKey(name, value.getBytes(StandardCharsets.UTF_8));
            File folder = file.getBaseFile().getParentFile();
            if (folder != null && !folder.isDirectory() && !folder.mkdirs()) throw new IOException("No folder for the sealed value");
            out = file.startWrite();
            out.write(sealed);
            file.finishWrite(out);
            out = null;
            call.resolve();
        } catch (GeneralSecurityException | IOException | ProviderException failed) {
            if (out != null) file.failWrite(out);
            call.reject("The value could not be sealed.", "SEAL_FAILED");
        }
    }

    /** Deletes what is sealed under `key` and what is held for it. */
    @PluginMethod
    public void remove(PluginCall call) {
        String name = nameOf(call);
        if (name == null) return;
        if (DeliveryBoundary.sessionKey(name)) {
            ScanDeliveryPlugin.cancel(getContext());
        }
        HELD.remove(name);
        fileFor(name).delete();
        call.resolve();
    }

    /** Holds `value` under `key` until Android ends the app's process. It is never written. */
    @PluginMethod
    public void hold(PluginCall call) {
        String name = nameOf(call);
        if (name == null) return;
        String value = call.getString("value");
        if (value == null) {
            call.reject("No value was given.", "NO_VALUE");
            return;
        }
        if (DeliveryBoundary.sessionKey(name)) ScanDeliveryPlugin.cancel(getContext());
        HELD.put(name, value);
        call.resolve();
    }

    /** What is held under `key` in this run of the app, or nothing. */
    @PluginMethod
    public void held(PluginCall call) {
        String name = nameOf(call);
        if (name == null) return;
        JSObject answer = new JSObject();
        String value = HELD.get(name);
        if (value != null) answer.put("value", value);
        call.resolve(answer);
    }

    /** The call's `key`, or null once the call has been rejected for one this store does not take. */
    private static String nameOf(PluginCall call) {
        String name = call.getString("key");
        if (!KeystoreSeal.isAllowedName(name)) {
            call.reject("That key is not one this store keeps.", "BAD_KEY");
            return null;
        }
        return name;
    }

    private AtomicFile fileFor(String name) {
        return new AtomicFile(new File(new File(getContext().getNoBackupFilesDir(), FOLDER), name + ".sealed"));
    }

    /** Forgets a sealed value that can no longer be opened, and says so. */
    private void lost(PluginCall call, String name, AtomicFile file, boolean dropKey) {
        if (dropKey || DeliveryBoundary.sessionKey(name)) ScanDeliveryPlugin.cancel(getContext());
        file.delete();
        HELD.remove(name);
        if (dropKey) deleteKey();
        JSObject answer = new JSObject();
        answer.put("lost", true);
        call.resolve(answer);
    }

    /** The app's Keystore key, or null when it has none. */
    static Key storedKey() throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        return store.getKey(KEY_ALIAS, null);
    }

    /** A new AES-256 key for GCM, made in and kept by the Keystore, which picks every IV itself. */
    private static Key newKey() throws GeneralSecurityException {
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build());
        return generator.generateKey();
    }

    /** A failed send must never replace an existing login key. */
    static Key deliveryKey() throws GeneralSecurityException, IOException {
        Key key = storedKey();
        return key != null ? key : newKey();
    }

    private static void deleteKey() {
        try {
            KeyStore store = KeyStore.getInstance(KEYSTORE);
            store.load(null);
            store.deleteEntry(KEY_ALIAS);
        } catch (GeneralSecurityException | IOException | ProviderException ignored) {
            // A key that cannot be deleted is replaced when the next one is made under its alias.
        }
    }

    /**
     * `plain` sealed for `name` with the app's key, made the first time. A key that can no longer be used is replaced by
     * a new one: what it sealed could not be opened anyway.
     */
    private static byte[] sealWithUsableKey(String name, byte[] plain) throws GeneralSecurityException, IOException {
        Key key;
        try {
            key = storedKey();
        } catch (UnrecoverableKeyException unusable) {
            deleteKey();
            key = null;
        }
        if (key != null) {
            try {
                return KeystoreSeal.seal(key, name, plain);
            } catch (InvalidKeyException unusable) {
                deleteKey();
            }
        }
        return KeystoreSeal.seal(newKey(), name, plain);
    }
}
