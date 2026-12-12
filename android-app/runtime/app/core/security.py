"""AES-GCM via Android's platform provider, preserving desktop ciphertext format."""
import os
import base64
import hashlib

from app.core.config import settings


def _derive_key(master_key: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", master_key.encode(), salt, 480000, dklen=32)


def _crypt(data: bytes, key: bytes, nonce: bytes, decrypt: bool = False) -> bytes:
    try:
        from java import jclass
    except ImportError:
        # Desktop validation only. Android never loads this optional dependency.
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        cipher = AESGCM(key)
        return cipher.decrypt(nonce, data, None) if decrypt else cipher.encrypt(nonce, data, None)
    bridge = jclass("com.novelwriting.android.DeviceCrypto")
    operation = bridge.decrypt if decrypt else bridge.encrypt
    output = operation(*[base64.b64encode(value).decode("ascii") for value in (data, key, nonce)])
    return base64.b64decode(output)


def encrypt_api_key(api_key: str) -> str:
    salt = os.urandom(16)
    key = _derive_key(settings.SECRET_KEY, salt)
    nonce = os.urandom(12)
    ciphertext = _crypt(api_key.encode(), key, nonce)
    return base64.urlsafe_b64encode(salt + nonce + ciphertext).decode()


def decrypt_api_key(encrypted: str) -> str:
    payload = base64.urlsafe_b64decode(encrypted.encode())
    salt, nonce, ciphertext = payload[:16], payload[16:28], payload[28:]
    key = _derive_key(settings.SECRET_KEY, salt)
    return _crypt(ciphertext, key, nonce, decrypt=True).decode()
