/** Shell commands that check a receipt with standard tools only (jq, xxd, sha256sum, openssl). */
import type { Receipt } from '#lib/core/schemas.ts';

export function manualCommands(receipt: Receipt, origin: string): { batch: string; imprints: string; token: string; service: string; anchor: string | null } {
	const beacon = receipt.beacon ? `printf '\\001'; jq -r .beacon.randomness receipt.json | xxd -r -p` : `printf '\\000'`;
	const authority = receipt.post[0].authority;
	return {
		// RFC 9162 section 2.1.3.2, written out in shell arithmetic.
		batch: [
			`# if your file wraps the receipt:  jq .receipt downloaded.json > receipt.json`,
			`K=0   # which of the receipt's hashes to check`,
			`H=$(jq -r ".hashes[$K].hash" receipt.json); NONCE=$(jq -r ".hashes[$K].nonce" receipt.json)`,
			`FN=$(jq ".hashes[$K].index" receipt.json); SN=$(( $(jq .tree.size receipt.json) - 1 ))`,
			`R=$({ printf '\\000timecassie/v1/leaf\\000'; printf %s "$NONCE$H" | xxd -r -p; } | sha256sum | cut -c1-64)`,
			`for P in $(jq -r ".hashes[$K].path[]" receipt.json); do`,
			`  if [ $((FN % 2)) -eq 1 ] || [ $FN -eq $SN ]; then`,
			`    R=$({ printf '\\001'; printf %s "$P$R" | xxd -r -p; } | sha256sum | cut -c1-64)`,
			`    while [ $((FN % 2)) -eq 0 ] && [ $FN -ne 0 ]; do FN=$((FN / 2)); SN=$((SN / 2)); done`,
			`  else`,
			`    R=$({ printf '\\001'; printf %s "$R$P" | xxd -r -p; } | sha256sum | cut -c1-64)`,
			`  fi`,
			`  FN=$((FN / 2)); SN=$((SN / 2))`,
			`done`,
			`ROOT=$(jq -r .tree.root receipt.json)`,
			`[ $SN -eq 0 ] && [ "$R" = "$ROOT" ] && echo "hash $H leads to root $ROOT" || echo "path does NOT lead to the root"`
		].join('\n'),
		imprints: [
			`PRE=$({ printf 'timecassie/v1/pre\\0'; jq -r .seed receipt.json | xxd -r -p; ${beacon}; } | sha256sum | cut -c1-64)`,
			`N=$(jq '.pre | length' receipt.json)`,
			`BIND=$({ printf 'timecassie/v1/bind\\0'; printf %s "$ROOT$PRE" | xxd -r -p; printf %04x "$N" | xxd -r -p;`,
			`  for i in $(seq 0 $((N-1))); do jq -r ".pre[$i].token" receipt.json | base64 -d | sha256sum | cut -c1-64 | xxd -r -p; done; } | sha256sum | cut -c1-64)`,
			`echo "lower edge imprint $PRE"; echo "upper edge imprint $BIND"`
		].join('\n'),
		token: [
			`curl -s -o ${authority}.pem ${origin}/api/v1/authorities/${authority}/trust`,
			`jq -r '.post[] | select(.authority=="${authority}") | .token' receipt.json | base64 -d > ${authority}.tsr`,
			`openssl ts -reply -in ${authority}.tsr -text | grep -E 'Time stamp|TSA:'`,
			`openssl ts -verify -digest "$BIND" -in ${authority}.tsr -CAfile ${authority}.pem -partial_chain`
		].join('\n'),
		service: [
			`{ printf 'timecassie/v1/receipt\\0'; jq -cSj 'del(.signature, .anchor)' receipt.json; } > signed.bin`,
			`{ printf 302a300506032b6570032100; jq -r .service.public_key receipt.json; } | xxd -r -p | openssl pkey -pubin -inform DER -out service.pem`,
			`jq -r .signature receipt.json | xxd -r -p > signature.bin`,
			`openssl pkeyutl -verify -pubin -inkey service.pem -rawin -in signed.bin -sigfile signature.bin`
		].join('\n'),
		anchor: receipt.anchor
			? [
					`# The proof commits to the root of all anchored receipts of the batch.`,
					`jq -r .anchor.proof receipt.json | base64 -d > anchor.ots`,
					`ots verify -d "$(jq -r .anchor.root receipt.json)" anchor.ots`
				].join('\n')
			: null
	};
}
