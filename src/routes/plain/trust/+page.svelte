<script lang="ts">
	import { isoUtc, translator } from '#lib/plain/link.ts';

	let { data } = $props();
	const t = $derived(translator(data.lang));
	const c = $derived(data.clock);
</script>

<h1>{t('trust.title')}</h1>
<p>{t('trust.intro')}</p>

<h2>{t('clock.ref.title')}</h2>
<p>{t('clock.ref.intro')}</p>
<p>
	<strong>{c.synced ? t('clock.ref.synced') : t('clock.ref.unsynced')}</strong>:
	{c.synced ? t('clock.ref.summary', { uncertainty: c.uncertainty_ms ?? '–', ntp: c.ntp_operators, roughtime: c.roughtime_operators }) : t(`clock.reason.${c.reason ?? 'pending'}`)}
</p>
<p>{t('clock.ref.rules', { min: c.min_agreeing, rough: c.min_roughtime_agreeing, max: c.max_uncertainty_ms, interval: c.interval_seconds })}{#if c.checked_ms} {t('clock.ref.checked')} <code>{isoUtc(c.checked_ms)}</code>{/if}</p>
<table>
	<thead><tr><th>{t('clock.col.source')}</th><th>{t('clock.col.operator')}</th><th>{t('clock.col.state')}</th><th>{t('clock.col.detail')}</th></tr></thead>
	<tbody>
		{#each c.ntp as n (n.host)}
			<tr>
				<td>NTP <code>{n.host}</code></td>
				<td>{n.operator}</td>
				<td>{n.ok ? t('clock.ok') : n.error}</td>
				<td>{n.ok ? t('clock.ntp_detail', { stratum: n.stratum ?? '–', delay: `${n.delay_ms} ms`, bound: `${n.bound_ms} ms` }) : ''}</td>
			</tr>
		{/each}
		{#each c.roughtime as r (r.host)}
			<tr>
				<td>Roughtime <code>{r.host}</code></td>
				<td>{r.operator}</td>
				<td>{r.ok ? (r.agrees ? t('clock.confirms') : t('clock.contradicts')) : r.error}</td>
				<td>{r.ok ? t('clock.rough_detail', { radius: `${r.radius_ms} ms` }) : ''}</td>
			</tr>
		{/each}
	</tbody>
</table>

<h3>{t('trust.cfg.time')}</h3>
<ul>
	{#each data.ntp as n (n.host)}<li>NTP <code>{n.host}</code> ({n.operator})</li>{/each}
	{#each data.roughtime as r (r.host)}<li>Roughtime <code>{r.host}</code> ({r.operator}), {t('trust.cfg.key')} <code>{r.key}</code>, {r.version}</li>{/each}
</ul>
<p>{t('trust.cfg.time_rules', { ntp: data.ntp.length, operators: new Set(data.ntp.map((n) => n.operator)).size, min: data.rules.min, rough: data.roughtime.length, minRough: data.rules.minRough, max: data.rules.max })}</p>

<h2>{t('trust.cfg.title')}</h2>
<p>{t('trust.cfg.intro')}</p>
<p>{t('plain.trust_summary', { authorities: data.authorities, anchors: data.anchors, updated: data.updated })}</p>
<p>{t('trust.doc.digest')}: <code>{data.digest}</code></p>
<p>{t('trust.doc.key')}: <code>{data.publicKey}</code></p>
<p>{t('trust.cfg.signature')}: <code>{data.signature}</code></p>
<p><a href="/api/v1/trust" download="timecassie-trust.json">{t('trust.doc.download')}</a></p>
<p>{t('trust.doc.receipts')}</p>
