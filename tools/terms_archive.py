#!/usr/bin/env python3
"""Archive the terms documents of the timestamp authorities, versioned per authority.

    python3 tools/terms_archive.py [AUTHORITY_ID ...]

Reads docs/terms/sources.json  {authority_id: [{"title", "version", "url", "lang"}]}.
For each source: download, hash, and store as docs/terms/<id>/<YYYY-MM-DD>_<title>.<ext>
unless a file with the same SHA-256 is already archived. A changed document therefore
becomes a new file; nothing is overwritten. docs/terms/<id>/manifest.json records every
version and every failed retrieval.

Downloaded documents are third-party material and gitignored; only manifests are committed.
"""
import datetime
import hashlib
import json
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "docs" / "terms"
MAX_BYTES = 40 * 1024 * 1024
EXT = {"application/pdf": "pdf", "text/html": "html", "text/plain": "txt", "application/xhtml+xml": "html"}


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:80]


def fetch(url: str) -> tuple[bytes, str]:
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; timething-terms-archive/1)", "Accept": "*/*"})
    with urllib.request.urlopen(request, timeout=60) as response:
        body = response.read(MAX_BYTES + 1)
        if len(body) > MAX_BYTES:
            raise ValueError("document larger than 40 MB")
        return body, response.headers.get_content_type()


def archive(authority: str, sources: list[dict]) -> None:
    folder = ROOT / authority
    folder.mkdir(parents=True, exist_ok=True)
    manifest_path = folder / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {"authority": authority, "documents": [], "failures": []}
    today = datetime.date.today().isoformat()
    for source in sources:
        # Dynamic pages differ on every fetch; one version per URL and day is enough.
        if any(d["url"] == source["url"] and d["retrieved"] == today for d in manifest["documents"]):
            print(f"  today  {authority}: {source['url']}")
            continue
        try:
            body, content_type = fetch(source["url"])
        except Exception as e:  # recorded, the others continue
            manifest["failures"].append({"url": source["url"], "date": today, "error": str(e)[:200]})
            print(f"  FAILED {authority}: {source['url']}: {e}")
            continue
        digest = hashlib.sha256(body).hexdigest()
        known = next((d for d in manifest["documents"] if d["sha256"] == digest), None)
        if known:
            known["last_seen"] = today
            print(f"  same   {authority}: {known['file']}")
            continue
        ext = EXT.get(content_type) or (Path(urllib.request.urlparse(source["url"]).path).suffix.lstrip(".") or "bin")
        name = f"{today}_{slug(source['title'])}.{ext}"
        (folder / name).write_bytes(body)
        manifest["documents"].append({
            "title": source["title"], "version": source.get("version"), "lang": source.get("lang"), "url": source["url"],
            "retrieved": today, "last_seen": today, "sha256": digest, "size": len(body), "content_type": content_type, "file": name,
        })
        print(f"  saved  {authority}: {name} ({len(body)} bytes)")
    manifest_path.write_text(json.dumps(manifest, indent="\t", ensure_ascii=False) + "\n")


def main() -> None:
    sources = json.loads((ROOT / "sources.json").read_text())
    wanted = sys.argv[1:] or list(sources)
    for authority in wanted:
        if authority not in sources:
            sys.exit(f"unknown authority {authority}")
        archive(authority, sources[authority])


if __name__ == "__main__":
    main()
