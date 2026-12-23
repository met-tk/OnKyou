package app.onkyou.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.KeyStore;

import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.IllegalBlockSizeException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class PairingStore {
    private static final String ALIAS = "onkyou_mobile_pairing_v1";
    private static final String PREFERENCES = "onkyou_mobile_secure";
    private static final Object STORE_LOCK = new Object();
    private static String cachedBlob;
    private static String cachedPlaintext;
    private final SharedPreferences preferences;

    PairingStore(Context context) {
        preferences = context.getApplicationContext().getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    JSONObject load() {
        synchronized (STORE_LOCK) {
            String blob = preferences.getString("pairing", null);
            if (blob == null) {
                cachedBlob = null;
                cachedPlaintext = null;
                return null;
            }
            if (blob.equals(cachedBlob) && cachedPlaintext != null) {
                try {
                    return new JSONObject(cachedPlaintext);
                } catch (JSONException ignored) {
                    cachedBlob = null;
                    cachedPlaintext = null;
                }
            } else {
                cachedBlob = null;
                cachedPlaintext = null;
            }
            try {
                byte[] encrypted = Base64.decode(blob, Base64.NO_WRAP);
                if (encrypted.length <= 12) throw new IllegalArgumentException("Invalid pairing");
                byte[] iv = new byte[12];
                System.arraycopy(encrypted, 0, iv, 0, iv.length);
                SecretKey secret = key(false);
                if (secret == null) return null;
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, secret, new GCMParameterSpec(128, iv));
                byte[] plaintext = cipher.doFinal(encrypted, iv.length, encrypted.length - iv.length);
                String text = new String(plaintext, StandardCharsets.UTF_8);
                JSONObject parsed = new JSONObject(text);
                cachedBlob = blob;
                cachedPlaintext = text;
                return parsed;
            } catch (BadPaddingException | IllegalBlockSizeException | InvalidKeyException | IllegalArgumentException | JSONException corrupted) {
                clear();
                return null;
            } catch (Exception transientFailure) {
                return null;
            }
        }
    }

    void save(JSONObject pairing) throws Exception {
        synchronized (STORE_LOCK) {
            String text = pairing.toString();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length != 12) throw new IllegalStateException("Unsupported pairing IV");
            byte[] ciphertext = cipher.doFinal(text.getBytes(StandardCharsets.UTF_8));
            byte[] encrypted = new byte[iv.length + ciphertext.length];
            System.arraycopy(iv, 0, encrypted, 0, iv.length);
            System.arraycopy(ciphertext, 0, encrypted, iv.length, ciphertext.length);
            String encoded = Base64.encodeToString(encrypted, Base64.NO_WRAP);
            if (!preferences.edit().putString("pairing", encoded).commit()) {
                throw new IllegalStateException("Unable to save pairing");
            }
            cachedBlob = encoded;
            cachedPlaintext = text;
        }
    }

    boolean updateHostPortIfMatches(String fingerprint, String deviceId, String token, String host, int port) throws Exception {
        synchronized (STORE_LOCK) {
            JSONObject current = load();
            if (current == null) return false;
            if (!fingerprint.equals(current.optString("fingerprint", ""))
                    || !deviceId.equals(current.optString("deviceId", ""))
                    || !token.equals(current.optString("token", ""))) {
                return false;
            }
            current.put("host", host).put("port", port);
            save(current);
            return true;
        }
    }

    void clear() {
        synchronized (STORE_LOCK) {
            cachedBlob = null;
            cachedPlaintext = null;
            preferences.edit().remove("pairing").commit();
        }
    }

    private SecretKey key(boolean allowRegenerate) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) {
            try {
                KeyStore.Entry entry = store.getEntry(ALIAS, null);
                if (entry instanceof KeyStore.SecretKeyEntry) {
                    SecretKey secret = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                    if (secret != null) return secret;
                }
            } catch (java.security.UnrecoverableKeyException unrecoverable) {
                if (!allowRegenerate) return null;
            }
            if (!allowRegenerate) return null;
            try { store.deleteEntry(ALIAS); } catch (Exception ignored) {}
        } else if (!allowRegenerate) {
            return null;
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }
}
