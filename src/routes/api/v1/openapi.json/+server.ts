import { endpoint, ok } from '#lib/server/api/http.ts';
import { buildOpenApi } from '#lib/server/api/openapi.ts';
import { getContainer } from '#lib/server/container.ts';

export const GET = endpoint((event) => ok(buildOpenApi(event.url.origin, getContainer().auth !== null)));
