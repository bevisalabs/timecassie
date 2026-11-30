"""Shared helpers for the tools: the trust document (config/services.json) and a minimal
RFC 3161 client. Standard library only.

The trust document is the only place anchors live. Tools change it on disk; the server
reads it at start and nothing at run time can change it.
"""
import base64
import hashlib
import json
import secrets
import subprocess
import urllib.request
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TRUST = ROOT / "config" / "services.json"


def load() -> dict:
    return json.loads(TRUST.read_text(encoding="utf-8"))


def save(doc: dict) -> None:
    doc["updated"] = date.today().isoformat()
    TRUST.write_text(json.dumps(doc, indent="\t", ensure_ascii=False) + "\n", encoding="utf-8")


def subject_of(der: bytes) -> str:
    out = subprocess.run(["openssl", "x509", "-inform", "DER", "-noout", "-subject", "-nameopt", "RFC2253"], input=der, capture_output=True).stdout
    return out.decode().strip().removeprefix("subject=")[:400]


def set_anchor(authority: str, der: bytes, source: str) -> str:
    """Replace the anchors of an existing authority with one certificate. Returns its SHA-256."""
    doc = load()
    entry = next((a for a in doc["authorities"] if a["id"] == authority), None)
    if entry is None:
        raise SystemExit(f"{authority}: not in {TRUST.relative_to(ROOT)}; add the entry first")
    sha = hashlib.sha256(der).hexdigest()
    entry["trust_anchors"] = [{"der": base64.b64encode(der).decode(), "sha256": sha, "source": source, "subject": subject_of(der)}]
    save(doc)
    return sha


def tsa_query(imprint: bytes) -> bytes:
    """DER TimeStampReq (RFC 3161 section 2.4.1): v1, SHA-256 imprint, 8-byte nonce, certReq TRUE."""
    if len(imprint) != 32:
        raise ValueError("imprint must be 32 bytes")
    nonce = bytes([secrets.randbelow(0x7F) + 1]) + secrets.token_bytes(7)
    body = b"\x02\x01\x01" + bytes.fromhex("3031300d060960864801650304020105000420") + imprint + b"\x02\x08" + nonce + b"\x01\x01\xff"
    return b"\x30" + bytes([len(body)]) + body


def post(url: str, data: bytes, timeout: float = 20) -> bytes:
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/timestamp-query", "User-Agent": "timecassie-tools/1"})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return response.read(1 << 20)
