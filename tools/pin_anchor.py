#!/usr/bin/env python3
"""Pin the trust anchor of a timestamp authority that is not in an EU trusted list.

    python3 tools/pin_anchor.py ID=URL [ID=URL ...]

For each authority: request one token for a random value, then try, in this order,
  1. system-store: a root from the system certificate store that the token verifies under
  2. first-use:    the topmost certificate the token itself carries
and write it to config/trust/ID.pem. Prints the anchor source, the signer and the
signature algorithm observed in the token, for the registry entry.

A first-use anchor only proves the authority answered with this chain on the day it was
pinned; give such authorities quality "unknown". Qualified authorities are pinned with
tools/tl_check.py --pin instead.
"""
import hashlib
import os
import re
import secrets
import subprocess
import sys
import tempfile
import urllib.request
import warnings
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.serialization import pkcs7

ROOT = Path(__file__).resolve().parent.parent
SYSTEM_CA = next((p for p in ("/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt") if os.path.exists(p)), None)


def query(imprint: bytes) -> bytes:
    nonce = bytes([secrets.randbelow(0x7F) + 1]) + secrets.token_bytes(7)
    body = b"\x02\x01\x01" + bytes.fromhex("3031300d060960864801650304020105000420") + imprint + b"\x02\x08" + nonce + b"\x01\x01\xff"
    return b"\x30" + bytes([len(body)]) + body


def verifies(token_file: str, imprint: bytes, ca_file: str) -> bool:
    r = subprocess.run(["openssl", "ts", "-verify", "-digest", imprint.hex(), "-in", token_file, "-CAfile", ca_file, "-partial_chain"],
                       capture_output=True, text=True, timeout=15)
    return r.returncode == 0 and "Verification: OK" in r.stdout


def pin(authority: str, url: str) -> None:
    imprint = secrets.token_bytes(32)
    req = urllib.request.Request(url, data=query(imprint), headers={"Content-Type": "application/timestamp-query", "User-Agent": "timething-pin/1"})
    with urllib.request.urlopen(req, timeout=20) as response:
        token = response.read(1 << 20)
    with tempfile.TemporaryDirectory() as tmp:
        token_file = os.path.join(tmp, "t.tsr")
        Path(token_file).write_bytes(token)
        text = subprocess.run(["openssl", "ts", "-reply", "-in", token_file, "-text"], capture_output=True, text=True).stdout
        p7 = subprocess.run(["openssl", "ts", "-reply", "-in", token_file, "-token_out"], capture_output=True).stdout
        cms = subprocess.run(["openssl", "cms", "-inform", "DER", "-cmsout", "-print", "-noout"], input=p7, capture_output=True).stdout.decode(errors="replace")
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            certs = pkcs7.load_der_pkcs7_certificates(p7)
            roots = x509.load_pem_x509_certificates(Path(SYSTEM_CA).read_bytes()) if SYSTEM_CA else []
        issuers = {c.issuer for c in certs}
        subjects = {c.subject for c in certs}
        signer = next((c for c in certs if c.subject not in issuers), certs[0])
        target = ROOT / "config" / "trust" / f"{authority}.pem"
        source = None
        names = issuers | subjects
        for root in (r for r in roots if r.subject in names):
            candidate = os.path.join(tmp, "c.pem")
            Path(candidate).write_bytes(root.public_bytes(serialization.Encoding.PEM))
            if verifies(token_file, imprint, candidate):
                target.write_bytes(root.public_bytes(serialization.Encoding.PEM))
                source = "system-store"
                break
        if source is None:
            # Topmost certificate in the token: a self-signed root if present, else the one whose issuer is not included.
            top = next((c for c in certs if c.issuer == c.subject), None) or next((c for c in certs if c.issuer not in subjects), signer)
            candidate = os.path.join(tmp, "c.pem")
            Path(candidate).write_bytes(top.public_bytes(serialization.Encoding.PEM))
            if not verifies(token_file, imprint, candidate):
                print(f"{authority}: token does not verify against its own chain, NOT pinned")
                return
            target.write_bytes(top.public_bytes(serialization.Encoding.PEM))
            source = "first-use"
    digest = re.findall(r"digestAlgorithm:\s*\n\s*algorithm: (\S+)", cms)
    sig = re.findall(r"signatureAlgorithm:\s*\n\s*algorithm: (\S+)", cms)
    key = signer.public_key()
    size = getattr(key, "key_size", None)
    curve = getattr(getattr(key, "curve", None), "name", None)
    pem = target.read_bytes()
    print(f"{authority}: source={source} signer={signer.subject.rfc4514_string()[:70]!r} key={curve or size} "
          f"digest={digest[-1] if digest else '?'} sig={sig[-1] if sig else '?'} "
          f"policy={(re.findall(r'Policy OID: (\\S+)', text) or ['?'])[0]} anchor_sha256={hashlib.sha256(pem).hexdigest()[:16]}")


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        authority, url = arg.split("=", 1)
        try:
            pin(authority, url)
        except Exception as e:
            print(f"{authority}: FAILED {e}")
