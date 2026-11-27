import { endpoint, ok } from '#lib/server/api/http.ts';
import { serviceInfo } from '#lib/server/api/present.ts';
import { getContainer } from '#lib/server/container.ts';

export const GET = endpoint(() => ok(serviceInfo(getContainer())));
