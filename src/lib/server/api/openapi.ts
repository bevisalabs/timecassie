/** OpenAPI 3.1 document generated from the contract and the zod schemas. */
import { z } from 'zod';
import { API_PREFIX, operations, Problem } from './contract.ts';

const PROBLEM_TEXT: Record<number, string> = {
	400: 'The request is malformed or does not match the schema',
	401: 'Sign-in required: send Authorization: Basic with a user of this instance',
	404: 'Not found',
	413: 'The body is too large',
	415: 'Unsupported content type',
	422: 'The request is well-formed but cannot be fulfilled, for example an unknown authority or an unreachable quorum',
	429: 'Rate limit exceeded, see Retry-After',
	503: 'Not enough authorities answered, or the service is busy'
};

const ref = (schema: z.ZodType) => {
	const id = z.globalRegistry.get(schema)?.id;
	if (!id) throw new Error('schema used in the API contract has no id');
	return { $ref: `#/components/schemas/${id}` };
};

type JsonSchema = Record<string, unknown> & { properties?: Record<string, Record<string, unknown>> };

/** Query parameters mirroring the fields of a body schema, for the plain-text request form. */
function queryParameters(bodySchema: JsonSchema, skip: string[]) {
	return Object.entries(bodySchema.properties ?? {})
		.filter(([name]) => !skip.includes(name))
		.map(([name, schema]) => {
			const isList = schema.type === 'array';
			return {
				name,
				in: 'query',
				required: false,
				description: `${schema.description ?? ''}${isList ? ' Comma separated.' : ''} Only for plain-text requests.`.trim(),
				schema,
				...(isList ? { style: 'form', explode: false } : {})
			};
		});
}

/** With `authenticated`, every operation needs HTTP Basic (RFC 7617) and can answer 401. */
export function buildOpenApi(serverUrl: string, authenticated = false): Record<string, unknown> {
	const { schemas } = z.toJSONSchema(z.globalRegistry, { uri: (id) => `#/components/schemas/${id}`, io: 'input' }) as { schemas: Record<string, JsonSchema> };
	for (const schema of Object.values(schemas)) {
		delete schema.$schema;
		delete schema.$id;
		delete schema.id;
	}
	const paths: Record<string, Record<string, unknown>> = {};
	for (const op of operations) {
		const responses: Record<string, unknown> = {
			[op.success.status]: {
				description: op.success.description,
				...(op.success.schema
					? { content: { 'application/json': { schema: ref(op.success.schema) } } }
					: op.success.contentType
						? { content: { [op.success.contentType]: { schema: { type: 'string' } } } }
						: {})
			}
		};
		for (const extra of op.alsoSuccess ?? []) {
			responses[extra.status] = { description: extra.description, content: { 'application/json': { schema: ref(extra.schema) } } };
		}
		for (const status of authenticated ? [401, ...op.errors] : op.errors) {
			responses[status] = { description: PROBLEM_TEXT[status], content: { 'application/problem+json': { schema: ref(Problem) } } };
		}
		const parameters = [
			...Object.entries(op.pathParams ?? {}).map(([name, description]) => ({ name, in: 'path', required: true, description, schema: { type: 'string' } })),
			...Object.entries(op.query ?? {}).map(([name, q]) => ({ name, in: 'query', required: false, description: q.description, schema: z.toJSONSchema(q.schema, { io: 'input' }) })),
			...(op.body && op.textBody ? queryParameters(schemas[z.globalRegistry.get(op.body)!.id!], op.textBody.fields) : [])
		];
		(paths[API_PREFIX + op.path] ??= {})[op.method] = {
			operationId: op.operationId,
			tags: [op.tag],
			summary: op.summary,
			...(op.description ? { description: op.description } : {}),
			...(parameters.length ? { parameters } : {}),
			...(op.body
				? {
						requestBody: {
							required: true,
							content: {
								'application/json': { schema: ref(op.body) },
								...(op.textBody ? { 'text/plain': { schema: { type: 'string', description: op.textBody.description } } } : {})
							}
						}
					}
				: {}),
			responses
		};
	}
	return {
		openapi: '3.1.0',
		info: {
			title: 'TimeCassie',
			version: '1.0.0',
			description: 'Cryptographic Attestation of Stamps Signed by Independent Eyewitnesses. Acknowledges a SHA-256 hash between two times, each confirmed by a quorum of independent timestamp authorities. Receipts are self-contained and can be verified offline.'
		},
		servers: [{ url: serverUrl }],
		tags: [
			{ name: 'stamps', description: 'Create and complete receipts' },
			{ name: 'registry', description: 'Which authorities exist, how they are grouped and how they are doing' },
			{ name: 'service', description: 'About this service' }
		],
		paths,
		...(authenticated ? { security: [{ basic: [] }] } : {}),
		components: { schemas, ...(authenticated ? { securitySchemes: { basic: { type: 'http', scheme: 'basic', description: 'A user of this instance (curl -u name:password)' } } } : {}) }
	};
}
