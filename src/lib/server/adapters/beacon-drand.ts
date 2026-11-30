import { drandFetch, type DrandChain, type Fetch } from '#lib/core/external.ts';
import type { Beacon } from '#lib/core/schemas.ts';
import type { BeaconSource, Clock } from '../ports.ts';

const MAX_AGE_MS = 30_000;

export class DrandBeacon implements BeaconSource {
	readonly kind = 'beacon.drand' as const;
	private readonly fetchFn: Fetch;
	private readonly clock: Clock;
	private readonly chain: DrandChain;

	constructor(chain: DrandChain, fetchFn: Fetch, clock: Clock) {
		this.chain = chain;
		this.fetchFn = fetchFn;
		this.clock = clock;
	}

	async current(): Promise<Beacon> {
		const beacon = await drandFetch(this.chain, this.fetchFn, 'latest');
		// A stale or future round would not say anything useful about "now".
		if (Math.abs(this.clock.now() - beacon.time_ms) > MAX_AGE_MS) throw new Error('drand round is not current');
		return beacon;
	}
}
