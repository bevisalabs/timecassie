"""Match TSA signing certificates against qualified timestamp services (QTST) in the EU trusted lists.

Usage:
  python3 tools/tl_check.py URL [URL ...]            report which endpoints are listed
  python3 tools/tl_check.py --pin ID=URL [...]       also write config/trust/ID.pem from the
                                                     listed certificate that matched

Downloads the EU list of lists and every national list into data/tl/ (gitignored).
The XML signatures of the lists are NOT validated; transport is TLS only.
"""
import sys, os, re, base64, hashlib, subprocess, tempfile, urllib.request, warnings, json
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import timething as T
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.serialization import pkcs7
warnings.simplefilter("ignore")
TLDIR = os.path.join(ROOT, "data", "tl")
os.makedirs(TLDIR, exist_ok=True)
ARGS = sys.argv[1:]
PIN = {}
if ARGS and ARGS[0] == "--pin":
    PIN = {u: i for i, u in (a.split("=", 1) for a in ARGS[1:])}
    ARGS = list(PIN)
NS = {"t": "http://uri.etsi.org/02231/v2#"}
QTST = "http://uri.etsi.org/TrstSvc/Svctype/TSA/QTST"

def get(url, timeout=40):
    req = urllib.request.Request(url, headers={"User-Agent": "tl-check/0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(60 << 20)

def spki(cert):
    return hashlib.sha256(cert.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).hexdigest()

# 1. trusted lists
lotl = get("https://ec.europa.eu/tools/lotl/eu-lotl.xml")
open(f"{TLDIR}/lotl.xml", "wb").write(lotl)
root = ET.fromstring(lotl)
print("LOTL sequence", root.findtext(".//t:TSLSequenceNumber", namespaces=NS), "issued", root.findtext(".//t:ListIssueDateTime", namespaces=NS))
urls = sorted({p.findtext("t:TSLLocation", namespaces=NS) for p in root.iterfind(".//t:OtherTSLPointer", NS)
               if "xml" in (p.findtext(".//{http://uri.etsi.org/02231/v2/additionaltypes#}MimeType") or "")})
def fetch(u):
    try: return u, get(u)
    except Exception as e: return u, e
services = []   # (country, tsp, service, type, status, spki, certsha, der)
failed = []
for u, data in ThreadPoolExecutor(12).map(fetch, urls):
    if isinstance(data, Exception): failed.append((u, str(data)[:60])); continue
    try: tl = ET.fromstring(data)
    except ET.ParseError as e: failed.append((u, "xml " + str(e)[:40])); continue
    cc = tl.findtext(".//t:SchemeTerritory", namespaces=NS)
    open(f"{TLDIR}/{cc}.xml", "wb").write(data)
    for tsp in tl.iterfind(".//t:TrustServiceProvider", NS):
        tname = tsp.findtext(".//t:TSPName/t:Name", namespaces=NS)
        for svc in tsp.iterfind(".//t:TSPService/t:ServiceInformation", NS):
            typ, status = svc.findtext("t:ServiceTypeIdentifier", namespaces=NS), svc.findtext("t:ServiceStatus", namespaces=NS)
            sname = svc.findtext("t:ServiceName/t:Name", namespaces=NS)
            for c in svc.iterfind(".//t:X509Certificate", NS):
                try:
                    der = base64.b64decode(c.text); cert = x509.load_der_x509_certificate(der)
                    services.append((cc, tname, sname, typ, status, spki(cert), hashlib.sha256(der).hexdigest(), der))
                except Exception: pass
print(f"national lists read: {len(urls) - len(failed)} of {len(urls)}; services with certificates: {len(services)}; "
      f"of which QTST: {sum(1 for s in services if s[3] == QTST)}")
for f in failed: print("  could not read:", *f)

# 2. tokens
QTST_STMT, QC_COMPL = bytes.fromhex("0607040081975e0101"), bytes.fromhex("060604008e460101")
def probe(url):
    imprint = os.urandom(32)
    try:
        token = T.http(url, T.tsa_query(imprint), {"Content-Type": "application/timestamp-query"}, 12)
        with tempfile.NamedTemporaryFile(suffix=".tsr") as f:
            f.write(token); f.flush()
            p7 = subprocess.run(["openssl", "ts", "-reply", "-in", f.name, "-token_out"], capture_output=True, timeout=10).stdout
        certs = pkcs7.load_der_pkcs7_certificates(p7)
        if not certs: return url, None, "no certificates in token"
    except Exception as e:
        return url, None, str(e)[:60]
    subjects = {c.issuer for c in certs}
    signer = next((c for c in certs if c.subject not in subjects), certs[0])   # leaf: nobody's issuer
    hits = []
    for c in certs:
        k, h = spki(c), hashlib.sha256(c.public_bytes(serialization.Encoding.DER)).hexdigest()
        for s in services:
            if s[5] == k or s[6] == h:
                hits.append(("signer" if c is signer else "issuer", s))
    return url, {"signer": signer.subject.rfc4514_string()[:95], "stmt_token": QTST_STMT in token,
                 "qc_cert": QC_COMPL in signer.public_bytes(serialization.Encoding.DER), "hits": hits}, None

for url, info, err in ThreadPoolExecutor(16).map(probe, ARGS):
    print("\n==", url)
    if err: print("   no usable answer:", err); continue
    print("   signer:", info["signer"])
    print(f"   token says 'qualified time-stamp' (ETSI statement): {info['stmt_token']} | signer certificate has QC statement: {info['qc_cert']}")
    seen = set()
    for which, s in info["hits"]:
        key = (which, s[0], s[1], s[2], s[3], s[4])
        if key in seen: continue
        seen.add(key)
        print(f"   LISTED [{s[0]}] {which} key | {s[3].rsplit('Svctype/')[-1]} | {s[4].rsplit('/')[-1]} | {s[1]} | {s[2][:70]}")
    if not info["hits"]: print("   not found in any trusted list")
    if url in PIN:
        granted = [(w, x) for w, x in info["hits"] if x[3] == QTST and x[4].endswith("/granted")]
        if not granted:
            print("   NOT PINNED: no granted QTST entry"); continue
        which, x = granted[0]
        pem = x509.load_der_x509_certificate(x[7]).public_bytes(serialization.Encoding.PEM)
        path = os.path.join(ROOT, "config", "trust", PIN[url] + ".pem")
        open(path, "wb").write(pem)
        print(f"   PINNED config/trust/{PIN[url]}.pem from the {x[0]} trusted list ({which} key), sha256 {hashlib.sha256(x[7]).hexdigest()}")
