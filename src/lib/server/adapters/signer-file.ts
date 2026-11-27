import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bytes } from '#lib/core/bytes.ts';
import type { Signer } from '../ports.ts';

/**
 * Ed25519 receipt-signing key kept as a PKCS#8 PEM file readable only by the service user.
 * Created on first start. Used for receipts and nothing else.
 */
export class FileSigner implements Signer {
	readonly publicKeyHex: string;
	private readonly key: KeyObject;

	constructor(dataDir: string) {
		const path = join(dataDir, 'service_key.pem');
		if (!existsSync(path)) {
			mkdirSync(dataDir, { recursive: true, mode: 0o700 });
			const { privateKey } = generateKeyPairSync('ed25519');
			writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
		}
		chmodSync(path, 0o600);
		this.key = createPrivateKey(readFileSync(path));
		if (this.key.asymmetricKeyType !== 'ed25519') throw new Error(`${path} is not an Ed25519 key`);
		const spki = createPublicKey(this.key).export({ type: 'spki', format: 'der' });
		this.publicKeyHex = spki.subarray(spki.length - 32).toString('hex');
	}

	async sign(data: Bytes): Promise<Bytes> {
		return new Uint8Array(sign(null, data, this.key));
	}
}
