import { endpoint, ok } from '#lib/server/api/http.ts';
import { getContainer } from '#lib/server/container.ts';

export const GET = endpoint(async () => ok(await getContainer().signedTrust()));
