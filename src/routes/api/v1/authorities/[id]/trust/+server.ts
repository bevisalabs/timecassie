import { toBase64 } from '#lib/core/bytes.ts';
import { ApiError, endpoint } from '#lib/server/api/http.ts';
import { getContainer } from '#lib/server/container.ts';

export const GET = endpoint((event) => {
	const authority = getContainer().registry.listed.get(event.params.id ?? '');
	if (!authority) throw new ApiError(404, 'unknown authority');
	const pem = authority.anchors
		.map((der) => `-----BEGIN CERTIFICATE-----\n${toBase64(der).match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`)
		.join('');
	return new Response(pem, { headers: { 'Content-Type': 'application/x-pem-file', 'Content-Disposition': `attachment; filename="${authority.id}.pem"` } });
});
