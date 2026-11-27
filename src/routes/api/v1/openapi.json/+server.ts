import { endpoint, ok } from '#lib/server/api/http.ts';
import { buildOpenApi } from '#lib/server/api/openapi.ts';

export const GET = endpoint((event) => ok(buildOpenApi(event.url.origin)));
