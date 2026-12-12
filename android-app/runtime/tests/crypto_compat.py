"""Check the real Java AES-GCM bridge against desktop ciphertexts on a host JDK.

DeviceCrypto is compiled unchanged and uses the same standard Java interfaces on
Android and the host. This checks format interoperability, not Keystore.
Run: python runtime/tests/crypto_compat.py (requires javac/java and requirements-dev).
"""

import base64
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import settings
from app.core.security import _derive_key, decrypt_api_key, encrypt_api_key
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def java_tool(name):
    java_home = os.environ.get("JAVA_HOME")
    suffix = ".exe" if os.name == "nt" else ""
    if java_home:
        candidate = Path(java_home) / "bin" / (name + suffix)
        if candidate.is_file():
            return str(candidate)
    found = shutil.which(name)
    if not found:
        raise RuntimeError(f"{name} is required: configure a complete JDK 17 or 21")
    return found


def run():
    source = Path(__file__).resolve().parents[2] / "android/app/src/main/java/com/novelwriting/android/DeviceCrypto.java"
    with tempfile.TemporaryDirectory(prefix="novel-crypto-compat-") as temporary:
        root = Path(temporary)
        harness = root / "CryptoCheck.java"
        harness.write_text('''import com.novelwriting.android.DeviceCrypto;
public final class CryptoCheck {
    public static void main(String[] args) throws Exception {
        System.out.print(args[0].equals("encrypt")
            ? DeviceCrypto.encrypt(args[1].substring(1), args[2].substring(1), args[3].substring(1))
            : DeviceCrypto.decrypt(args[1].substring(1), args[2].substring(1), args[3].substring(1)));
    }
}
''', encoding="utf-8")
        subprocess.run([java_tool("javac"), "-encoding", "UTF-8", "-d", str(root), str(source), str(harness)], check=True, capture_output=True)

        def java(operation, data, key, nonce, valid=True):
            # A prefix also preserves empty plaintext with Windows Java launchers.
            arguments = ["b" + base64.b64encode(value).decode("ascii") for value in (data, key, nonce)]
            result = subprocess.run([java_tool("java"), "-cp", str(root), "CryptoCheck", operation, *arguments], capture_output=True, timeout=15)
            if not valid:
                assert result.returncode != 0, "Modified authentication tag was accepted"
                return None
            assert result.returncode == 0, result.stderr.decode("utf-8", "replace")
            return base64.b64decode(result.stdout)

        key, nonce = bytes(range(32)), bytes(range(12))
        payloads = [b"", b"sk-test-123", "中文密钥🌙".encode(), bytes(range(256))]
        for data in payloads:
            reference = AESGCM(key).encrypt(nonce, data, None)
            assert java("encrypt", data, key, nonce) == reference
            assert java("decrypt", reference, key, nonce) == data
        bad = bytearray(AESGCM(key).encrypt(nonce, b"secret", None))
        bad[-1] ^= 1
        java("decrypt", bytes(bad), key, nonce, valid=False)

        settings.SECRET_KEY = "temporary-compatibility-master"
        secret = "sk-cross-platform-跨平台"
        packed = base64.urlsafe_b64decode(encrypt_api_key(secret))
        salt, packed_nonce, encrypted = packed[:16], packed[16:28], packed[28:]
        derived = _derive_key(settings.SECRET_KEY, salt)
        assert java("decrypt", encrypted, derived, packed_nonce).decode() == secret
        java_encrypted = java("encrypt", secret.encode(), derived, packed_nonce)
        encoded = base64.urlsafe_b64encode(salt + packed_nonce + java_encrypted).decode()
        assert decrypt_api_key(encoded) == secret
    print("Java AES-GCM / Python compatibility passed: 4 vectors, tamper rejection, both legacy-format directions")


if __name__ == "__main__":
    run()
