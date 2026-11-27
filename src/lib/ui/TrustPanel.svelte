<script lang="ts">
	/**
	 * What this instance trusts and how it keeps time: the reference clock with every
	 * configured time source, and the configuration (trust document) itself, signed with the
	 * service key and checked here against that signature.
	 */
	import { onMount } from 'svelte';
	import type { ClockInfo, SignedTrustDocument } from '#lib/core/schemas.ts';
	import { statedAccuracy } from '#lib/core/trust.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import Code from './Code.svelte';
	import { accuracyText } from './format.ts';
	import { download } from './state.svelte.ts';
	import Time from './Time.svelte';

	let signed = $state<SignedTrustDocument | null>(null);
	let check = $state<'pending' | 'ok' | 'bad'>('pending');
	let clock = $state<ClockInfo | null>(null);
	let error = $state(false);

	const doc = $derived(signed?.document ?? null);
	const origin = $derived(typeof location === 'undefined' ? 'https://timething.example' : location.origin);
	const ms = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${v} ms`);
	const json = $derived(signed ? JSON.stringify(signed, null, 2) : '');

	/** Every configured time server, with its latest measurement when there is one. */
	const timeRows = $derived.by(() => {
		if (!doc) return [];
		const ntp = doc.time.ntp.map((s) => ({ kind: 'NTP', host: s.port ? `${s.host}:${s.port}` : s.host, key: s.host, operator: s.operator, note: s.note, live: clock?.ntp.find((n) => n.host === s.host) ?? null, rough: null }));
		const rough = doc.time.roughtime.map((s) => ({ kind: 'Roughtime', host: `${s.host}:${s.port}`, key: s.host, operator: s.operator, note: `${t('trust.cfg.key')} ${s.public_key.slice(0, 12)}… · ${s.version}`, live: null, rough: clock?.roughtime.find((r) => r.host === s.host) ?? null }));
		return [...ntp, ...rough];
	});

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
{/if}
{#if doc}
	<div class="table-scroll">
		<table>
			<thead>
				<tr><th>{t('clock.col.source')}</th><th>{t('clock.col.operator')}</th><th>{t('clock.col.state')}</th><th>{t('clock.col.detail')}</th></tr>
			</thead>
			<tbody>
				{#each timeRows as r (r.kind + r.key)}
					<tr>
						<td><span class="badge">{r.kind}</span> <span class="mono">{r.host}</span>{#if r.note}<br /><small class="hint">{r.note}</small>{/if}</td>
						<td>{r.operator}</td>
						{#if r.kind === 'NTP'}
							<td><span class="dot {r.live ? (r.live.ok ? 'up' : 'down') : 'unknown'}"></span>{r.live ? (r.live.ok ? t('clock.ok') : r.live.error) : '–'}</td>
							<td class="mono">{r.live?.ok ? t('clock.ntp_detail', { stratum: r.live.stratum ?? '–', delay: ms(r.live.delay_ms), bound: ms(r.live.bound_ms) }) : ''}</td>
						{:else}
							<td><span class="dot {r.rough ? (r.rough.ok && r.rough.agrees ? 'up' : 'down') : 'unknown'}"></span>{r.rough ? (r.rough.ok ? (r.rough.agrees ? t('clock.confirms') : t('clock.contradicts')) : r.rough.error) : '–'}</td>
							<td class="mono">{r.rough?.ok ? t('clock.rough_detail', { radius: ms(r.rough.radius_ms) }) : ''}</td>
						{/if}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

<h3>{t('trust.cfg.title')}</h3>
<p class="hint">{t('trust.cfg.intro')}</p>
{#if signed && doc}
	<dl class="facts">
		<dt>{t('trust.cfg.signature_state')}</dt>
		<dd>
			{#if check === 'ok'}<span class="badge terms-permitted">{t('trust.doc.signature_ok')}</span>{:else if check === 'bad'}<span class="badge terms-prohibited">{t('trust.doc.signature_bad')}</span>{:else}…{/if}
		</dd>
		<dt>{t('trust.cfg.format')}</dt>
		<dd class="mono">{doc.format} · {t('trust.cfg.updated', { date: doc.updated })}</dd>
		<dt>{t('trust.doc.digest')}</dt>
		<dd class="mono">{signed.digest}</dd>
		<dt>{t('trust.doc.key')}</dt>
		<dd class="mono">{signed.public_key} (Ed25519)</dd>
		<dt>{t('trust.cfg.signature')}</dt>
		<dd class="mono">{signed.signature}</dd>
	</dl>
	<p class="hint">{t('trust.doc.receipts')}</p>

	<h4>{t('trust.cfg.authorities', { count: doc.authorities.length })}</h4>
	<div class="table-scroll">
		<table>
			<thead>
				<tr><th>{t('auth.col.name')}</th><th>{t('auth.col.operator')}</th><th>{t('auth.col.quality')}</th><th>{t('trust.cfg.anchor')}</th><th>{t('auth.col.accuracy')}</th><th>{t('trust.cfg.flags')}</th></tr>
			</thead>
			<tbody>
				{#each doc.authorities as a (a.id)}
					{@const acc = statedAccuracy(a.clock.statements)}
					<tr>
						<td>{a.name}<br /><span class="mono hint">{a.id}</span></td>
						<td>{a.operator}</td>
						<td>{t(`auth.quality.${a.quality}`)}</td>
						<td class="mono">{#each a.trust_anchors as anchor (anchor.sha256)}{anchor.sha256.slice(0, 16)}…<br /><small class="hint">{t(`anchor.${anchor.source}`)}</small>{/each}</td>
						<td>{acc ? `${accuracyText(acc.accuracy_ms)} (${t(`clock.source.${acc.source}`)})` : t('clock.not_stated')}</td>
						<td>{a.enabled ? t('trust.cfg.enabled') : t('trust.cfg.disabled')}{#if a.default} · {t('auth.default')}{/if}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>

	<div class="grid cols-2">
		<div>
			<h4>{t('trust.doc.beacon')}</h4>
			<dl class="facts">
				<dt>drand chain</dt>
				<dd class="mono">{doc.beacon.drand.chain}</dd>
				<dt>{t('trust.cfg.period')}</dt>
				<dd>{doc.beacon.drand.period_s} s</dd>
				<dt>{t('trust.cfg.endpoints')}</dt>
				<dd class="mono">{#each doc.beacon.drand.endpoints as u (u)}{u}<br />{/each}</dd>
			</dl>
		</div>
		<div>
			<h4>{t('trust.cfg.anchoring')}</h4>
			<dl class="facts">
				<dt>{t('trust.doc.calendars')}</dt>
				<dd class="mono">{#each doc.anchoring.opentimestamps.calendars as u (u)}{u}<br />{/each}</dd>
				<dt>{t('trust.cfg.allowed')}</dt>
				<dd class="mono">{doc.anchoring.opentimestamps.allowed_calendar_domains.join(' ')}</dd>
				<dt>{t('trust.doc.explorers')}</dt>
				<dd class="mono">{#each doc.anchoring.opentimestamps.block_explorers as u (u)}{u}<br />{/each}</dd>
			</dl>
		</div>
	</div>

	<h4>{t('trust.cfg.time')}</h4>
	<p>{t('trust.cfg.time_rules', { ntp: doc.time.ntp.length, operators: new Set(doc.time.ntp.map((n) => n.operator)).size, min: doc.time.min_agreeing, rough: doc.time.roughtime.length, minRough: doc.time.min_roughtime_agreeing, max: doc.time.max_uncertainty_ms })}</p>

	<h4>{t('trust.cfg.signed')}</h4>
	<p class="row">
		<button type="button" onclick={() => download('timething-trust.json', $state.snapshot(signed))}>{t('trust.doc.download')}</button>
	</p>
	<details>
		<summary class="hint">{t('trust.cfg.show_json')}</summary>
		<pre class="json">{json}</pre>
	</details>
	<Code text={`curl -s ${origin}/api/v1/trust -o timething-trust.json\n# digest named in every receipt as service.trust_document:\njq -r .digest timething-trust.json`} />
{:else}
	<p class="hint">{t('auth.loading')}</p>
{/if}

<style>
	h3 {
		margin-top: 26px;
	}
	h4 {
		margin: 20px 0 8px;
		font-family: var(--display);
	}
	.facts {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 4px 16px;
		margin: 0;
	}
	.facts dt {
		color: var(--muted);
	}
	.facts dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.json {
		max-height: 420px;
		overflow: auto;
		padding: 12px;
		border-radius: var(--radius-small);
		background: var(--code-bg);
		color: var(--code-ink);
		font: 12px/1.45 var(--mono);
	}
</style>
