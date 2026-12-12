package com.novelwriting.android;

import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** Called by embedded Python; uses Android's maintained AES-GCM provider. */
public final class DeviceCrypto {
    private DeviceCrypto() { }

    public static String encrypt(String data, String key, String nonce) throws Exception {
        return crypt(Cipher.ENCRYPT_MODE, data, key, nonce);
    }

    public static String decrypt(String data, String key, String nonce) throws Exception {
        return crypt(Cipher.DECRYPT_MODE, data, key, nonce);
    }

    private static String crypt(int mode, String data, String key, String nonce) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, new SecretKeySpec(Base64.getDecoder().decode(key), "AES"),
                new GCMParameterSpec(128, Base64.getDecoder().decode(nonce)));
        return Base64.getEncoder().encodeToString(cipher.doFinal(Base64.getDecoder().decode(data)));
    }
}
