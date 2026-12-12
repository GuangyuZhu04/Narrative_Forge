"""Inspect the final APK, including native extensions inside Chaquopy archives.

Usage: python runtime/tests/verify_apk.py path/to/app-debug.apk
Signature and ZIP alignment are additionally checked with Android build tools.
"""
import io
from pathlib import Path
import struct
import sys
import zipfile


def verify(path: Path):
    libraries = []

    def inspect_archive(archive, prefix=""):
        for name in archive.namelist():
            full_name = prefix + name
            if name.endswith(".imy"):
                with zipfile.ZipFile(io.BytesIO(archive.read(name))) as nested:
                    inspect_archive(nested, full_name + "!/")
            elif name.endswith(".so"):
                data = archive.read(name)
                assert data[:6] == b"\x7fELF\x02\x01", full_name + ": expected ELF64 little endian"
                phoff = struct.unpack_from("<Q", data, 32)[0]
                phsize, phnum = struct.unpack_from("<HH", data, 54)
                for index in range(phnum):
                    offset = phoff + index * phsize
                    if struct.unpack_from("<I", data, offset)[0] != 1:
                        continue
                    file_offset, virtual_address = struct.unpack_from("<QQ", data, offset + 8)
                    alignment = struct.unpack_from("<Q", data, offset + 48)[0]
                    assert alignment >= 16384, full_name + ": incompatible page alignment"
                    assert file_offset % 16384 == virtual_address % 16384, full_name + ": invalid LOAD alignment"
                libraries.append(full_name)
            if prefix.startswith("assets/chaquopy/app.imy!"):
                assert not name.endswith((".db", ".sqlite", ".sqlite3", "/.env")), full_name
                assert not name.startswith("data/"), full_name

    with zipfile.ZipFile(path) as apk:
        names = apk.namelist()
        assert "assets/public/index.html" in names
        assert "assets/chaquopy/app.imy" in names
        assert "lib/arm64-v8a/libpython3.11.so" in names
        assert "lib/x86_64/libpython3.11.so" in names
        with zipfile.ZipFile(io.BytesIO(apk.read("assets/chaquopy/app.imy"))) as sources:
            assert any(n.startswith("mobile_server.") for n in sources.namelist())
            assert any(n.startswith("app/api/v1/novel_agent.") for n in sources.namelist())
        with zipfile.ZipFile(io.BytesIO(apk.read("assets/chaquopy/requirements-common.imy"))) as requirements:
            metadata = requirements.read("fastapi-0.118.0.dist-info/METADATA").decode()
            assert "Version: 0.118.0" in metadata
            assert not any(n.startswith("cryptography/") for n in requirements.namelist())
        inspect_archive(apk)
    print(f"PASS: APK contains UI, embedded API/Python, FastAPI 0.118.0, both ABIs, no private runtime data; {len(libraries)} ELF libraries support 16 KB pages")


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
