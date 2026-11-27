/**
 * The API contract as data. Routes validate with these schemas and the OpenAPI document
 * is generated from this list, so the two cannot drift apart.
 */
import type { z } from 'zod';
import { AuthorityList, GroupList, HistoryRange, HistoryResponse, Problem, Receipt, ServiceInfo, SignedTrustDocument, StampRequest, Ticket, UpgradeRequest, UpgradeResponse } from '#lib/core/schemas.ts';

export interface Operation {
	method: 'get' | 'post';
	path: string;
	operationId: string;
	tag: 'stamps' | 'registry' | 'service';
	summary: string;
	description?: string;
	/** JSON request body. */
	body?: z.ZodType;
	/** The body may also be sent as plain text with the object's other fields as query parameters. */
	textBody?: { fields: string[]; description: string };
	pathParams?: Record<string, string>;
	/** Query parameters of a GET operation. */
	query?: Record<string, { description: string; schema: z.ZodType }>;
	success: { status: number; description: string; schema?: z.ZodType; contentType?: string };
	/** Further successful answers, for example 202 in batched mode. */
	alsoSuccess?: { status: number; description: string; schema: z.ZodType }[];
	errors: number[];
}

export const API_PREFIX = '/api/v1';

export const operations: Operation[] = [
	{
		method: 'post',
		path: '/stamps',
		operationId: 'createStamp',
		tag: 'stamps',
		summary: 'Attest one or more SHA-256 hashes between two independently signed times',
		description:
			'The hashes become leaves of a Merkle tree (RFC 9162); the selected timestamp authorities sign a fresh unpredictable value (lower edge) and then the tree root bound to those answers (upper edge). The receipt carries each hash with its path to the root and can be verified offline. In instant mode the answer is the receipt (201). In batched mode all requests of a time step share one tree: the answer is a ticket (202) with the moment the batch closes; fetch the receipt from its url afterwards. Send JSON, or text with one hash per line and the options as query parameters (lists comma separated); the output of sha256sum, also for several files, is accepted as it is.',
		body: StampRequest,
		textBody: { fields: ['hash', 'hashes'], description: 'One hash per line, each optionally followed by whitespace and a file name.' },
		success: { status: 201, description: 'Receipt (instant mode)', schema: Receipt },
		alsoSuccess: [{ status: 202, description: 'Ticket (batched mode)', schema: Ticket }],
		errors: [400, 413, 422, 429, 503]
	},
	{
		method: 'get',
		path: '/stamps/{ticket}',
		operationId: 'getStamp',
		tag: 'stamps',
		summary: 'Fetch the receipt of a batched request',
		description: 'While the batch has not been attested yet the answer is the ticket again (202, with Retry-After). Tickets are kept for 24 hours.',
		pathParams: { ticket: 'Ticket from POST /stamps' },
		success: { status: 200, description: 'Receipt', schema: Receipt },
		alsoSuccess: [{ status: 202, description: 'Still pending', schema: Ticket }],
		errors: [404, 422, 503]
	},
	{
		method: 'post',
		path: '/receipts/upgrade',
		operationId: 'upgradeReceipt',
		tag: 'stamps',
		summary: 'Complete the pending Bitcoin anchor of a receipt',
		description: 'Stateless: send the receipt, get it back with the finished proof once Bitcoin has confirmed (typically after a few hours).',
		body: UpgradeRequest,
		success: { status: 200, description: 'The receipt, upgraded if possible', schema: UpgradeResponse },
		errors: [400, 413, 415, 422, 429, 503]
	},
	{
		method: 'get',
		path: '/authorities',
		operationId: 'listAuthorities',
		tag: 'registry',
		summary: 'Timestamp authorities with quality level, location and current health',
		success: { status: 200, description: 'Authorities', schema: AuthorityList },
		errors: []
	},
	{
		method: 'get',
		path: '/authorities/{id}/trust',
		operationId: 'getTrustAnchor',
		tag: 'registry',
		summary: 'Pinned trust anchor of one authority (PEM)',
		pathParams: { id: 'Authority id' },
		success: { status: 200, description: 'PEM certificate bundle', contentType: 'application/x-pem-file' },
		errors: [404]
	},
	{
		method: 'get',
		path: '/authorities/{id}/history',
		operationId: 'getHealthHistory',
		tag: 'registry',
		summary: 'Health checks of one authority as a time series',
		description: 'Aggregated results of the periodic health probes: availability, latency and clock offset per bucket, and the latest failures. Authorities that are never contacted have no history.',
		pathParams: { id: 'Authority id' },
		query: { range: { description: 'Time range, default 24h', schema: HistoryRange } },
		success: { status: 200, description: 'History', schema: HistoryResponse },
		errors: [400, 404]
	},
	{
		method: 'get',
		path: '/groups',
		operationId: 'listGroups',
		tag: 'registry',
		summary: 'Groups of authorities usable in a stamp request',
		success: { status: 200, description: 'Groups', schema: GroupList },
		errors: []
	},
	{
		method: 'get',
		path: '/service',
		operationId: 'getService',
		tag: 'service',
		summary: 'Public key, receipt format, defaults and limits of this service',
		success: { status: 200, description: 'Service description', schema: ServiceInfo },
		errors: []
	},
	{
		method: 'get',
		path: '/trust',
		operationId: 'getTrustDocument',
		tag: 'service',
		summary: 'The trust document of this instance (authorities, anchors, beacon, calendars, time sources), signed with the service key',
		success: { status: 200, description: 'Signed trust document', schema: SignedTrustDocument },
		errors: []
	},
	{
		method: 'get',
		path: '/openapi.json',
		operationId: 'getOpenApi',
		tag: 'service',
		summary: 'This document',
		success: { status: 200, description: 'OpenAPI 3.1 document' },
		errors: []
	}
];

export { Problem };
