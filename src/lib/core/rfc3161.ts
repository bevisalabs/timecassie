/**
 * RFC 3161 time-stamp requests and token verification.
 *
 * One implementation for server, CLI and browser. Parsing and signature verification are
 * done by pkijs on top of WebCrypto; this module adds the checks RFC 3161 requires and
 * builds the certificate path to an anchor pinned for exactly one authority.
 *
 * Not checked: certificate revocation. Certificates are judged at the time the token
 * itself states, see README "Limits".
 */
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { concat, equal, sha256, toHex, type Bytes } from './bytes.ts';

const OID = {
	signedData: '1.2.840.113549.1.7.2',
	tstInfo: '1.2.840.113549.1.9.16.1.4',
	sha256: '2.16.840.1.101.3.4.2.1',
	extKeyUsage: '2.5.29.37',
	basicConstraints: '2.5.29.19',
	timeStamping: '1.3.6.1.5.5.7.3.8',
	essCertId: '1.2.840.113549.1.9.16.2.12',
	essCertIdV2: '1.2.840.113549.1.9.16.2.47'
} as const;

const DIGEST_NAMES: Record<string, string> = {
	'1.3.14.3.2.26': 'SHA-1',
	'2.16.840.1.101.3.4.2.1': 'SHA-256',
	'2.16.840.1.101.3.4.2.2': 'SHA-384',
	'2.16.840.1.101.3.4.2.3': 'SHA-512'
};

const SIGNATURE_NAMES: Record<string, string> = {
	'1.2.840.113549.1.1.1': 'RSA',
	'1.2.840.113549.1.1.10': 'RSA-PSS',
	'1.2.840.113549.1.1.11': 'RSA',
	'1.2.840.113549.1.1.12': 'RSA',
	'1.2.840.113549.1.1.13': 'RSA',
	'1.2.840.10045.4.3.2': 'ECDSA',
	'1.2.840.10045.4.3.3': 'ECDSA',
	'1.2.840.10045.4.3.4': 'ECDSA',
	'1.3.101.112': 'Ed25519'
};

const RDN_NAMES: Record<string, string> = {
	'2.5.4.3': 'CN',
	'2.5.4.6': 'C',
	'2.5.4.7': 'L',
	'2.5.4.8': 'ST',
	'2.5.4.10': 'O',
	'2.5.4.11': 'OU',
	'2.5.4.97': 'organizationIdentifier'
};

/** id-etsi-tsts-EuQCompliance placement per ETSI EN 319 422: esi4-qtstStatement-1 (0.4.0.19422.1.1), DER encoded. */
const QUALIFIED_STATEMENT = new Uint8Array([0x06, 0x07, 0x04, 0x00, 0x81, 0x97, 0x5e, 0x01, 0x01]);

const MAX_TOKEN_BYTES = 20_000;
/** SHA-1, sha1WithRSAEncryption, ecdsa-with-SHA1, dsa-with-SHA1. */
const WEAK_DIGESTS = new Set(['1.3.14.3.2.26', '1.2.840.113549.1.1.5', '1.2.840.10045.4.1', '1.2.840.10040.4.3']);
const MAX_PATH = 6;

export type TokenErrorCode =
	| 'malformed'
	| 'not_granted'
	| 'wrong_content'
	| 'imprint_mismatch'
	| 'nonce_mismatch'
	| 'signer_count'
	| 'signature'
	| 'signing_certificate'
	| 'key_usage'
	| 'chain'
	| 'validity'
	| 'weak_algorithm';

export class TokenError extends Error {
	readonly code: TokenErrorCode;
	constructor(code: TokenErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

export interface VerifiedToken {
	time_ms: number;
	serial: string;
	policy: string;
	signer: string;
	chain: string[];
	algorithm: string;
	/** Stated accuracy (RFC 3161 section 2.4.2), rounded up to whole ms; null when the token states none. */
	accuracy_ms: number | null;
	/** Granularity of genTime: 1000 for whole seconds, 100, 10 or 1 for fractional digits. */
	resolution_ms: number;
	qualified_statement: boolean;
}

/**
 * Resolution of a GeneralizedTime as encoded (RFC 3161 section 2.4.2: "YYYYMMDDhhmmss[.s...]Z",
 * fraction digits without trailing zeros). The time is truncated to it, never rounded up.
 */
export function resolutionOf(generalizedTime: string): number {
	const m = /^\d{14}(?:\.(\d+))?Z$/.exec(generalizedTime);
	if (!m) throw new TokenError('malformed', 'genTime is not a valid GeneralizedTime');
	const digits = m[1]?.length ?? 0;
	return digits >= 3 ? 1 : 10 ** (3 - digits);
}

function rawGenTime(tstBytes: Uint8Array): string {
	const seq = parse(tstBytes);
	const fields = seq instanceof asn1js.Sequence ? seq.valueBlock.value : [];
	const gen = fields.find((f) => f instanceof asn1js.GeneralizedTime) as asn1js.GeneralizedTime | undefined;
	if (!gen) throw new TokenError('malformed', 'token has no genTime');
	// After parsing, the encoded characters are in valueHexView (valueBlock.value stays empty).
	return new TextDecoder('ascii').decode(gen.valueBlock.valueHexView);
}

/**
 * DER TimeStampReq (RFC 3161 section 2.4.1): version 1, SHA-256 message imprint,
 * nonce, certReq TRUE so the token carries the signing certificate chain.
 */
export function buildRequest(imprint: Uint8Array, nonce: Uint8Array): Bytes {
	if (imprint.length !== 32) throw new Error('imprint must be 32 bytes');
	if (nonce.length !== 8) throw new Error('nonce must be 8 bytes');
	const positiveNonce = Uint8Array.from(nonce);
	positiveNonce[0] = (positiveNonce[0] & 0x7f) | 0x01; // minimal, positive INTEGER
	const messageImprint = concat(
		new Uint8Array([0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20]),
		imprint
	);
	const body = concat(new Uint8Array([0x02, 0x01, 0x01]), messageImprint, new Uint8Array([0x02, 0x08]), positiveNonce, new Uint8Array([0x01, 0x01, 0xff]));
	return concat(new Uint8Array([0x30, body.length]), body);
}

/** The nonce as it will come back in the token. */
export function requestNonce(request: Uint8Array): Bytes {
	return request.slice(request.length - 11, request.length - 3) as Bytes;
}

function buffer(bytes: Uint8Array): ArrayBuffer {
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function parse(bytes: Uint8Array): asn1js.AsnType {
	const asn = asn1js.fromBER(buffer(bytes));
	if (asn.offset === -1) throw new TokenError('malformed', 'not valid ASN.1');
	return asn.result;
}

function der(cert: pkijs.Certificate): Bytes {
	return new Uint8Array(cert.toSchema().toBER(false));
}

export function distinguishedName(name: pkijs.RelativeDistinguishedNames): string {
	return name.typesAndValues
		.map((tv) => `${RDN_NAMES[tv.type] ?? tv.type}=${String(tv.value.valueBlock.value)}`)
		.join(', ');
}

function validAt(cert: pkijs.Certificate, time: Date): boolean {
	return cert.notBefore.value.getTime() <= time.getTime() && time.getTime() <= cert.notAfter.value.getTime();
}

function isCa(cert: pkijs.Certificate): boolean {
	const ext = cert.extensions?.find((e) => e.extnID === OID.basicConstraints);
	return ext?.parsedValue?.cA === true;
}

async function issuedBy(cert: pkijs.Certificate, issuer: pkijs.Certificate): Promise<boolean> {
	if (!cert.issuer.isEqual(issuer.subject)) return false;
	try {
		return await cert.verify(issuer);
	} catch {
		return false;
	}
}

/**
 * RFC 3161 section 2.3: the TSA certificate MUST contain exactly one extended key usage,
 * id-kp-timeStamping, and the extension MUST be critical.
 */
export function checkKeyUsage(signer: pkijs.Certificate): void {
	const ext = signer.extensions?.find((e) => e.extnID === OID.extKeyUsage);
	const purposes: string[] | undefined = ext?.parsedValue?.keyPurposes;
	if (!ext || !ext.critical || !purposes || purposes.length !== 1 || purposes[0] !== OID.timeStamping) {
		throw new TokenError('key_usage', 'signing certificate is not a dedicated, critical time-stamping certificate');
	}
}

/**
 * RFC 3161 section 2.4.2 and RFC 5816: the token MUST identify its signing certificate in a
 * signed attribute (ESSCertID with SHA-1, or ESSCertIDv2 with a stated hash). Every such
 * attribute present must match the certificate that verified the signature.
 */
async function checkSigningCertificate(signerInfo: pkijs.SignerInfo, signerDer: Bytes): Promise<void> {
	const attributes = signerInfo.signedAttrs?.attributes ?? [];
	let found = 0;
	for (const attr of attributes) {
		if (attr.type !== OID.essCertId && attr.type !== OID.essCertIdV2) continue;
		found++;
		try {
			const signingCertificate = attr.values[0] as asn1js.Sequence;
			const certId = (signingCertificate.valueBlock.value[0] as asn1js.Sequence).valueBlock.value[0] as asn1js.Sequence;
			const fields = certId.valueBlock.value;
			let digest = attr.type === OID.essCertId ? 'SHA-1' : 'SHA-256';
			let index = 0;
			if (attr.type === OID.essCertIdV2 && fields[0] instanceof asn1js.Sequence) {
				const oid = (fields[0].valueBlock.value[0] as asn1js.ObjectIdentifier).valueBlock.toString();
				if (!DIGEST_NAMES[oid] || oid === '1.3.14.3.2.26') throw new Error('unsupported hash');
				digest = DIGEST_NAMES[oid];
				index = 1;
			}
			const stated = fields[index];
			if (!(stated instanceof asn1js.OctetString)) throw new Error('no certificate hash');
			const actual = new Uint8Array(await crypto.subtle.digest(digest, signerDer));
			if (!equal(actual, new Uint8Array(stated.valueBlock.valueHexView))) throw new Error('hash differs');
		} catch (e) {
			throw new TokenError('signing_certificate', `signing certificate attribute does not match (${(e as Error).message})`);
		}
	}
	if (found === 0) throw new TokenError('signing_certificate', 'token does not identify its signing certificate');
}

/**
 * Build the path signer -> ... -> pinned anchor from the certificates in the token.
 * An anchor may be a root, an intermediate or the signing certificate itself.
 */
async function buildPath(
	signer: pkijs.Certificate,
	pool: pkijs.Certificate[],
	anchors: pkijs.Certificate[],
	time: Date
): Promise<pkijs.Certificate[]> {
	const anchorDer = anchors.map(der);
	const path = [signer];
	let current = signer;
	for (let depth = 0; depth < MAX_PATH; depth++) {
		if (!validAt(current, time)) throw new TokenError('validity', 'a certificate in the path was not valid at the signed time');
		const currentDer = der(current);
		if (anchorDer.some((a) => equal(a, currentDer))) return path;
		for (const anchor of anchors) {
			if (await issuedBy(current, anchor)) {
				if (!validAt(anchor, time)) throw new TokenError('validity', 'the pinned anchor was not valid at the signed time');
				if (!isCa(anchor)) throw new TokenError('chain', 'the pinned anchor is not a certificate authority');
				return [...path, anchor];
			}
		}
		let next: pkijs.Certificate | undefined;
		for (const candidate of pool) {
			if (equal(der(candidate), currentDer)) continue;
			if (await issuedBy(current, candidate)) {
				next = candidate;
				break;
			}
		}
		if (!next) break;
		if (!isCa(next)) throw new TokenError('chain', 'an issuer in the path is not a certificate authority');
		path.push(next);
		current = next;
	}
	throw new TokenError('chain', 'no path from the signing certificate to the pinned anchor of this authority');
}

export function parseCertificate(derBytes: Uint8Array): pkijs.Certificate {
	return new pkijs.Certificate({ schema: parse(derBytes) });
}

export interface VerifyTokenInput {
	/** DER TimeStampResp as returned by the authority. */
	token: Uint8Array;
	/** The bytes whose SHA-256 must be the token's message imprint. */
	data: Uint8Array;
	/** DER certificates pinned for the authority this token is attributed to. */
	anchors: Uint8Array[];
	/** Nonce sent in the request, when verifying a fresh response. */
	nonce?: Uint8Array;
}

export async function verifyToken(input: VerifyTokenInput): Promise<VerifiedToken> {
	if (input.token.length > MAX_TOKEN_BYTES) throw new TokenError('malformed', 'token too large');
	if (input.anchors.length === 0) throw new TokenError('chain', 'no trust anchor pinned for this authority');

	let response: pkijs.TimeStampResp;
	let signed: pkijs.SignedData;
	let tst: pkijs.TSTInfo;
	let tstBytes: Bytes;
	try {
		response = new pkijs.TimeStampResp({ schema: parse(input.token) });
		// RFC 3161 section 2.4.2: a token is present only for granted (0) or grantedWithMods (1).
		if (response.status.status !== 0 && response.status.status !== 1) {
			throw new TokenError('not_granted', `authority answered with status ${response.status.status}`);
		}
		if (!response.timeStampToken || response.timeStampToken.contentType !== OID.signedData) {
			throw new TokenError('wrong_content', 'response carries no signed token');
		}
		signed = new pkijs.SignedData({ schema: response.timeStampToken.content });
		const content = signed.encapContentInfo;
		if (content.eContentType !== OID.tstInfo || !content.eContent) {
			throw new TokenError('wrong_content', 'signed content is not a TSTInfo');
		}
		tstBytes = new Uint8Array(content.eContent.getValue());
		tst = new pkijs.TSTInfo({ schema: parse(tstBytes) });
	} catch (e) {
		if (e instanceof TokenError) throw e;
		throw new TokenError('malformed', 'token cannot be parsed');
	}

	if (tst.version !== 1) throw new TokenError('malformed', 'unsupported TSTInfo version');
	// RFC 3161 section 2.4.2: the token MUST NOT contain any signature other than the TSA's.
	if (signed.signerInfos.length !== 1) throw new TokenError('signer_count', 'token must carry exactly one signature');

	const imprint = tst.messageImprint;
	if (imprint.hashAlgorithm.algorithmId !== OID.sha256) throw new TokenError('imprint_mismatch', 'message imprint is not SHA-256');
	if (!equal(new Uint8Array(imprint.hashedMessage.valueBlock.valueHexView), await sha256(input.data))) {
		throw new TokenError('imprint_mismatch', 'token was issued for a different value');
	}
	if (input.nonce) {
		const got = tst.nonce ? BigInt('0x' + (toHex(new Uint8Array(tst.nonce.valueBlock.valueHexView)) || '0')) : null;
		if (got === null || got !== BigInt('0x' + toHex(input.nonce))) throw new TokenError('nonce_mismatch', 'nonce differs from the request');
	}

	// SHA-1 signatures are not acceptable for new or existing evidence: NIST SP 800-131A Rev. 2,
	// section 9 (SHA-1 disallowed for digital signature generation; legacy use only).
	const signerInfoForAlgorithms = signed.signerInfos[0];
	if (WEAK_DIGESTS.has(signerInfoForAlgorithms.digestAlgorithm.algorithmId) || WEAK_DIGESTS.has(signerInfoForAlgorithms.signatureAlgorithm.algorithmId)) {
		throw new TokenError('weak_algorithm', 'token is signed with SHA-1');
	}

	let signer: pkijs.Certificate;
	try {
		const result = await signed.verify({ signer: 0, data: buffer(input.data), checkChain: false, extendedMode: true });
		if (!result.signatureVerified || !result.signerCertificate) throw new Error('not verified');
		signer = result.signerCertificate;
	} catch {
		throw new TokenError('signature', 'token signature does not verify');
	}

	const signerInfo = signed.signerInfos[0];
	await checkSigningCertificate(signerInfo, der(signer));
	checkKeyUsage(signer);

	const time = tst.genTime;
	const pool = (signed.certificates ?? []).filter((c): c is pkijs.Certificate => c instanceof pkijs.Certificate);
	let anchors: pkijs.Certificate[];
	try {
		anchors = input.anchors.map(parseCertificate);
	} catch {
		throw new TokenError('chain', 'pinned anchor cannot be parsed');
	}
	const path = await buildPath(signer, pool, anchors, time);

	const accuracy = tst.accuracy;
	const resolution = resolutionOf(rawGenTime(tstBytes));
	const signatureName = SIGNATURE_NAMES[signerInfo.signatureAlgorithm.algorithmId] ?? signerInfo.signatureAlgorithm.algorithmId;
	const digestName = DIGEST_NAMES[signerInfo.digestAlgorithm.algorithmId] ?? signerInfo.digestAlgorithm.algorithmId;
	return {
		time_ms: time.getTime(),
		serial: toHex(new Uint8Array(tst.serialNumber.valueBlock.valueHexView)),
		policy: tst.policy,
		signer: distinguishedName(signer.subject),
		chain: path.map((c) => distinguishedName(c.subject)),
		algorithm: `${signatureName} / ${digestName}`,
		// Missing parts of a present accuracy count as zero (RFC 3161 section 2.4.2).
		accuracy_ms: accuracy ? (accuracy.seconds ?? 0) * 1000 + (accuracy.millis ?? 0) + Math.ceil((accuracy.micros ?? 0) / 1000) : null,
		resolution_ms: resolution,
		qualified_statement: indexOf(tstBytes, QUALIFIED_STATEMENT) !== -1
	};
}

function indexOf(haystack: Uint8Array, needle: Uint8Array): number {
	outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
		for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
		return i;
	}
	return -1;
}
