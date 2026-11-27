import { endpoint, ok } from '#lib/server/api/http.ts';
import { getContainer } from '#lib/server/container.ts';

export const GET = endpoint(() => ok({ groups: [...getContainer().registry.groups.values()].sort((a, b) => a.id.localeCompare(b.id)) }));
