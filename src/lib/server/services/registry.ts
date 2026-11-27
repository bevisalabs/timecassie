/**
 * The authorities this service knows, loaded from config/authorities.json and the pinned
 * anchors in config/trust/. Any inconsistency stops the start (fail closed).
 *
 * Every enabled authority is listed, but only the usable ones (see core/policy.ts
 * availabilityOf) can be selected, are probed, or are ever contacted. Blocked authorities
 * stay in the verifier's trust list, so receipts issued earlier remain verifiable.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pemToDer } from '#lib/core/bytes.ts';
import { availabilityOf, inDefault, verdictFor } from '#lib/core/policy.ts';
import { parseCertificate } from '#lib/core/rfc3161.ts';
import { RegistryFile, type Availability, type DeploymentMode, type GroupInfo } from '#lib/core/schemas.ts';
import type { TrustList } from '#lib/core/verify.ts';
import type { Authority } from '../ports.ts';

function slug(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export class Registry {
	readonly mode: DeploymentMode;
	/** Every enabled authority, including blocked ones. */
	readonly listed: ReadonlyMap<string, Authority>;
	/** Only the authorities that may be contacted. */
	readonly authorities: ReadonlyMap<string, Authority>;
	readonly groups: ReadonlyMap<string, GroupInfo>;

	constructor(entries: Authority[], mode: DeploymentMode) {
		this.mode = mode;
		const enabled = entries.filter((a) => a.enabled);
		this.listed = new Map(enabled.map((a) => [a.id, a]));
		if (this.listed.size !== enabled.length) throw new Error('registry: duplicate authority id');
		this.authorities = new Map(enabled.filter((a) => availabilityOf(a, mode) === 'usable').map((a) => [a.id, a]));
		if (this.authorities.size === 0) throw new Error('registry: no usable authority');

		const groups = new Map<string, GroupInfo>();
		const add = (id: string, kind: GroupInfo['kind'], member: string, selectable = true) => {
			const g = groups.get(id) ?? { id, kind, selectable, members: [], operators: 0 };
			g.members.push(member);
			groups.set(id, g);
		};
		for (const a of enabled) {
			const availability = availabilityOf(a, mode);
			if (availability !== 'usable') {
				add(`unavailable:${availability.replace('_', '-')}`, 'blocked', a.id, false);
				continue;
			}
			if (inDefault(a, mode)) add('default', 'explicit', a.id);
			add('all', 'explicit', a.id);
			add(a.quality, 'quality', a.id);
			add(`region:${a.region}`, 'region', a.id);
			add(`country:${a.country}`, 'country', a.id);
			add(`operator:${slug(a.operator)}`, 'operator', a.id);
			add(`alg:${a.algorithm.signature.toLowerCase()}`, 'algorithm', a.id);
			add(`digest:${a.algorithm.digest.toLowerCase().replace('-', '')}`, 'digest', a.id);
			add(`terms:${verdictFor(a.terms, mode) ?? a.terms.status}`.replace('_', '-'), 'terms', a.id);
		}
		// The default group always exists, even if no authority qualifies for it in this mode.
		if (!groups.has('default')) groups.set('default', { id: 'default', kind: 'explicit', selectable: true, members: [], operators: 0 });
		for (const g of groups.values()) {
			g.members.sort();
			g.operators = new Set(g.members.map((m) => this.listed.get(m)!.operator)).size;
		}
		this.groups = groups;
	}

	operatorOf = (id: string): string | undefined => this.listed.get(id)?.operator;

	availabilityOf(id: string): Availability | undefined {
		const a = this.listed.get(id);
		return a ? availabilityOf(a, this.mode) : undefined;
	}

	groupsOf(id: string): string[] {
		return [...this.groups.values()].filter((g) => g.members.includes(id)).map((g) => g.id).sort();
	}

	/** Selectable groups only: blocked groups can never become part of a selection. */
	memberMap(): Map<string, readonly string[]> {
		return new Map([...this.groups].filter(([, g]) => g.selectable).map(([id, g]) => [id, g.members]));
	}

	/** What a verifier needs: who counts, as which operator, under which anchor. Includes blocked authorities. */
	trustList(): TrustList {
		return new Map([...this.listed].map(([id, a]) => [id, { operator: a.operator, anchors: a.anchors, name: a.name, quality: a.quality, country: a.country }]));
	}
}

export function loadRegistry(configDir: string, mode: DeploymentMode = 'public'): Registry {
	const file = RegistryFile.safeParse(JSON.parse(readFileSync(join(configDir, 'authorities.json'), 'utf8')));
	if (!file.success) {
		const issue = file.error.issues[0];
		throw new Error(`registry: ${issue.path.join('.')}: ${issue.message}`);
	}
	return new Registry(
		file.data.authorities.map((entry) => {
			const anchors = pemToDer(readFileSync(join(configDir, 'trust', entry.trust_anchor), 'utf8'));
			if (anchors.length === 0) throw new Error(`registry: ${entry.trust_anchor} contains no certificate`);
			for (const der of anchors) parseCertificate(der);
			return { ...entry, anchors, anchorSha256: anchors.map((d) => createHash('sha256').update(d).digest('hex')) };
		}),
		mode
	);
}
