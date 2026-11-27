<script lang="ts">
	/**
	 * What this instance trusts and how it keeps time: the signed trust document (checked in
	 * the browser against its signature) and the reference clock with every source.
	 */
	import { onMount } from 'svelte';
	import type { ClockInfo, SignedTrustDocument } from '#lib/core/schemas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import Code from './Code.svelte';
	import { download } from './state.svelte.ts';
	import Time from './Time.svelte';

	let signed = $state<SignedTrustDocument | null>(null);
	let check = $state<'pending' | 'ok' | 'bad'>('pending');
	let clock = $state<ClockInfo | null>(null);
	let error = $state(false);

	const counts = $derived.by(() => {
		if (!signed) return null;
		const a = signed.document.authorities;
		return {
			authorities: a.length,
			anchors: a.reduce((n, x) => n + x.trust_anchors.length, 0),
			statements: a.filter((x) => x.clock.statements.some((s) => s.source !== 'token')).length
		};
	});
	const origin = $derived(typeof location === 'undefined' ? 'https://timething.example' : location.origin);
	const ms = (v: number | null) => (v === null ? '–' : `${v} ms`);

	async function loadClock() {
		try {
			const service = await fetch('/api/v1/service').then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
			clock = service.clock;
		} catch {
			error = true;
		}
	}

	onMount(() => {
		void (async () => {
			try {
				signed = await fetch('/api/v1/trust').then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
				const { verifySignedTrust } = await import('#lib/core/trust.ts');
				await verifySignedTrust($state.snapshot(signed));
				check = 'ok';
			} catch {
				check = signed ? 'bad' : 'pending';
				error = !signed;
			}
		})();
		void loadClock();
		const timer = setInterval(loadClock, 30_000);
		return () => clearInterval(timer);
	});
</script>

{#if error}<p class="note bad">{t('trust.error')}</p>{/if}

<h3>{t('clock.ref.title')}</h3>
<p class="hint">{t('clock.ref.intro')}</p>
{#if clock}
	<p>
		{#if clock.synced}
			<span class="badge terms-permitted">{t('clock.ref.synced')}</span>
			{t('clock.ref.summary', { uncertainty: clock.uncertainty_ms ?? '–', ntp: clock.ntp_operators, roughtime: clock.roughtime_operators })}
		{:else}
			<span class="badge terms-prohibited">{t('clock.ref.unsynced')}</span>
			{t(`clock.reason.${clock.reason ?? 'pending'}`)}
		{/if}
	</p>
	<p class="hint">
		{t('clock.ref.rules', { min: clock.min_agreeing, rough: clock.min_roughtime_agreeing, max: clock.max_uncertainty_ms, interval: clock.interval_seconds })}
		{#if clock.checked_ms}{t('clock.ref.checked')} <Time ms={clock.checked_ms} />{/if}
	</p>
	{#if clock.system_offset_ms !== null}
		<p class:warn={Math.abs(clock.system_offset_ms) > 500}>{t('clock.ref.system', { offset: clock.system_offset_ms })}</p>
	{/if}
	<div class="table-scroll">
		<table>
			<thead>
				<tr><th>{t('clock.col.source')}</th><th>{t('clock.col.operator')}</th><th>{t('clock.col.state')}</th><th>{t('clock.col.detail')}</th></tr>
			</thead>
			<tbody>
				{#each clock.ntp as n (n.host)}
					<tr>
						<td><span class="badge">NTP</span> <span class="mono">{n.host}</span></td>
						<td>{n.operator}</td>
						<td><span class="dot {n.ok ? 'up' : 'down'}"></span>{n.ok ? t('clock.ok') : n.error}</td>
						<td class="mono">{n.ok ? t('clock.ntp_detail', { stratum: n.stratum ?? '–', delay: ms(n.delay_ms), bound: ms(n.bound_ms), offset: ms(n.system_offset_ms) }) : ''}</td>
					</tr>
				{/each}
				{#each clock.roughtime as r (r.host)}
					<tr>
						<td><span class="badge">Roughtime</span> <span class="mono">{r.host}</span></td>
						<td>{r.operator}</td>
						<td><span class="dot {r.ok && r.agrees ? 'up' : 'down'}"></span>{r.ok ? (r.agrees ? t('clock.confirms') : t('clock.contradicts')) : r.error}</td>
						<td class="mono">{r.ok ? t('clock.rough_detail', { radius: ms(r.radius_ms) }) : ''}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{:else}
	<p class="hint">{t('auth.loading')}</p>
{/if}

<h3>{t('trust.doc.title')}</h3>
{#if signed && counts}
	<p>
		{#if check === 'ok'}<span class="badge terms-permitted">{t('trust.doc.signature_ok')}</span>{:else if check === 'bad'}<span class="badge terms-prohibited">{t('trust.doc.signature_bad')}</span>{/if}
		{t('trust.doc.summary', { authorities: counts.authorities, anchors: counts.anchors, statements: counts.statements, updated: signed.document.updated })}
	</p>
	<dl class="facts">
		<dt>{t('trust.doc.digest')}</dt>
		<dd class="mono">{signed.digest}</dd>
		<dt>{t('trust.doc.key')}</dt>
		<dd class="mono">{signed.public_key}</dd>
		<dt>{t('trust.doc.beacon')}</dt>
		<dd class="mono">drand {signed.document.beacon.drand.chain.slice(0, 16)}… · {signed.document.beacon.drand.endpoints.join(', ')}</dd>
		<dt>{t('trust.doc.calendars')}</dt>
		<dd class="mono">{signed.document.anchoring.opentimestamps.calendars.join(', ')}</dd>
		<dt>{t('trust.doc.explorers')}</dt>
		<dd class="mono">{signed.document.anchoring.opentimestamps.block_explorers.join(', ')}</dd>
	</dl>
	<p class="hint">{t('trust.doc.receipts')}</p>
	<p class="row">
		<button type="button" onclick={() => download('timething-trust.json', $state.snapshot(signed))}>{t('trust.doc.download')}</button>
	</p>
	<Code text={`curl -s ${origin}/api/v1/trust -o timething-trust.json\n# digest named in every receipt as service.trust_document:\njq -r .digest timething-trust.json`} />
{:else}
	<p class="hint">{t('auth.loading')}</p>
{/if}

<style>
	h3 {
		margin-top: 26px;
	}
	.facts {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 4px 16px;
	}
	.facts dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.warn {
		color: var(--warn);
	}
</style>
