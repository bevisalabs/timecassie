<script lang="ts">
	/** The rows of the authority list on the Stamp page; a name opens its details. */
	import type { AuthorityInfo } from '#lib/core/schemas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { accuracyText, algorithmText, conditionText, errorText } from './format.ts';
	import { app, toggle } from './state.svelte.ts';
	import Time from './Time.svelte';

	let {
		members,
		selectable = true
	}: { members: AuthorityInfo[]; selectable?: boolean } = $props();

	let open = $state<string | null>(null);
	const regionNames = $derived.by(() => {
		try {
			return new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'region' });
		} catch {
			return null;
		}
	});
	const countryName = (code: string) => (code === 'ZZ' ? t('auth.country_unknown') : (regionNames?.of(code) ?? code));
	const seconds = (ms: number | null) => (ms === null ? '–' : (ms / 1000).toFixed(1));
</script>

{#snippet details(a: AuthorityInfo)}
	<tr class="detail">
		<td></td>
		<td colspan="7">
			<div class="grid cols-2">
				<div>
					<strong>{t('auth.col.terms')}</strong>
					<p>
						{t('terms.mode.public')}: <span class="badge terms-{a.terms.public ?? a.terms.status}">{t(`terms.${a.terms.public ?? a.terms.status}`)}</span>
						· {t('terms.mode.dedicated')}: <span class="badge terms-{a.terms.dedicated ?? a.terms.status}">{t(`terms.${a.terms.dedicated ?? a.terms.status}`)}</span>
					</p>
					{#if a.terms.conditions.length}
						<ul>
							{#each a.terms.conditions as c (c.code)}<li>{conditionText(c)}</li>{/each}
						</ul>
					{/if}
					{#if a.terms.summary}<p class="hint">{a.terms.summary}</p>{/if}
					{#if a.terms.contact}<p><small>{t('terms.contact')}: <span class="mono">{a.terms.contact}</span></small></p>{/if}
					{#if a.terms.reviewed}<p><small>{t('terms.reviewed', { date: a.terms.reviewed })}</small></p>{/if}
					{#if a.terms.sources.length}
						<details>
							<summary class="hint">{t('terms.sources', { count: a.terms.sources.length })}</summary>
							<ul>
								{#each a.terms.sources as d (d.url)}<li><a href={d.url} rel="noreferrer noopener" target="_blank">{d.title}</a>{#if d.version}<small> · {d.version}</small>{/if} <small class="mono">{d.lang}</small></li>{/each}
							</ul>
						</details>
					{/if}
				</div>
				<div>
					<strong>{t('auth.technical')}</strong>
					<p class="mono">{a.url}</p>
					{#if a.aliases.length}<p><small>{t('auth.aliases')}: <span class="mono">{a.aliases.join(', ')}</span></small></p>{/if}
					<p><small>{t('auth.algorithm')}: <span class="mono">{algorithmText(a.algorithm)}</span></small></p>
					{#if a.health.observed_algorithm}
						<p>
							<small>{t('auth.observed', { algorithm: a.health.observed_algorithm })}</small>
							{#if a.health.algorithm_mismatch}<span class="badge terms-prohibited">{t('auth.mismatch')}</span>{/if}
						</p>
					{/if}
					<p><small>{t('auth.anchor', { source: t(`anchor.${a.anchor_source}`) })}</small></p>
					{#if a.quality_evidence}
						<p>
							<small>
								{t('auth.evidence', {
									country: countryName(a.quality_evidence.list_country),
									provider: a.quality_evidence.provider,
									service: a.quality_evidence.service,
									matched: t(`auth.matched.${a.quality_evidence.matched}`),
									checked: a.quality_evidence.checked
								})}
							</small>
						</p>
					{/if}
					{#if a.health.checked_ms}<p><small>{t('auth.health.checked')}: <Time ms={a.health.checked_ms} /></small></p>{/if}
					{#if a.health.state === 'down' && a.health.error}<p><small>{errorText(a.health.error)}</small></p>{/if}
					<p class="row">
						{#if a.availability === 'usable' || a.availability === 'time_shift'}<a class="button" href="/statistics?authorities={a.id}">{t('auth.statistics')}</a>{/if}
						<a href="/request?authority={a.id}">{t('auth.manual_request')}</a>
					</p>
				</div>
			</div>
			<div class="clock">
				<strong>{t('clock.title')}</strong>
				{#if a.clock_statements.length === 0}
					<p class="note warn">{t('clock.none')}</p>
				{:else}
					<ul>
						{#each a.clock_statements as s, i (i)}
							<li>
								<span class="badge">{accuracyText(s.accuracy_ms)}</span>
								<span class="badge src-{s.source}">{t(`clock.source.${s.source}`)}</span>
								{#if s.source === 'token'}
									<small>{t('clock.token_observed', { date: s.observed, step: s.resolution_ms === 1000 ? '1 s' : `${s.resolution_ms} ms` })}</small>
								{:else}
									<small>{s.section}</small>
									<blockquote>
										<p>„{s.quote}“</p>
										{#if s.translation}<p class="hint">{s.translation}</p>{/if}
									</blockquote>
									<small><a href={s.url} rel="noreferrer noopener" target="_blank">{t('clock.source_link')}</a>{#if s.document} · <span class="mono">{s.document}</span>{/if} · {t('clock.found', { date: s.found })}</small>
								{/if}
							</li>
						{/each}
					</ul>
					<p class="hint">{t('clock.rule')}</p>
				{/if}
			</div>
		</td>
	</tr>
{/snippet}

{#snippet row(a: AuthorityInfo, selectable: boolean)}
	<tr class:blocked={!selectable}>
		<td>
			<input type="checkbox" aria-label={a.name} disabled={!selectable} checked={selectable && app.selected.includes(a.id)} onchange={(e) => toggle(a.id, e.currentTarget.checked)} />
		</td>
		<td>
			<button class="name" type="button" aria-expanded={open === a.id} onclick={() => (open = open === a.id ? null : a.id)}>{a.name}</button><br />
			<span class="mono hint">{a.id}</span>
			{#if a.in_default}<span class="badge">{t('auth.default')}</span>{/if}
		</td>
		<td>{a.operator}</td>
		<td><span class="badge mono">{a.country}</span> {countryName(a.country)}<br /><small>{t(`auth.region.${a.region}`)}</small></td>
		<td><span class="badge {a.quality}" title={t(`auth.quality.${a.quality}.long`)}>{t(`auth.quality.${a.quality}`)}</span></td>
		<td class="mono">{algorithmText(a.algorithm)}</td>
		<td>
			{#if a.stated_accuracy}
				<span class="mono">{accuracyText(a.stated_accuracy.accuracy_ms)}</span><br /><small class="src-{a.stated_accuracy.source}">{t(`clock.source.${a.stated_accuracy.source}`)}</small>
			{:else}
				<span class="badge warn" title={t('clock.none')}>{t('clock.not_stated')}</span>
			{/if}
		</td>
		<td>
			<span class="dot {a.health.state}"></span>{t(`auth.health.${a.health.state}`)}
			{#if a.health.state === 'up'}
				<br /><small>{t('auth.health.detail', { latency: a.health.latency_ms ?? '–', offset: seconds(a.health.clock_offset_ms), successes: a.health.successes, checks: a.health.checks })}</small>
			{/if}
			<button class="chip more" type="button" aria-expanded={open === a.id} aria-label={t('auth.details')} title={t('auth.details')} onclick={() => (open = open === a.id ? null : a.id)}>{open === a.id ? '−' : '+'}</button>
		</td>
	</tr>
	{#if open === a.id}{@render details(a)}{/if}
{/snippet}

{#snippet table(rows: AuthorityInfo[], selectable: boolean)}
	<div class="table-scroll">
		<!-- Every group is its own table: fixed columns keep them aligned with each other. -->
		<table class="authorities">
			<colgroup>
				<col class="c-pick" />
				<col class="c-name" />
				<col class="c-operator" />
				<col class="c-location" />
				<col class="c-quality" />
				<col class="c-signature" />
				<col class="c-accuracy" />
				<col class="c-status" />
			</colgroup>
			<thead>
				<tr>
					<th></th>
					<th>{t('auth.col.name')}</th>
					<th>{t('auth.col.operator')}</th>
					<th>{t('auth.col.location')}</th>
					<th>{t('auth.col.quality')}</th>
					<th>{t('auth.col.algorithm')}</th>
					<th>{t('auth.col.accuracy')}</th>
					<th>{t('auth.col.health')}</th>
				</tr>
			</thead>
			<tbody>
				{#each rows as a (a.id)}{@render row(a, selectable)}{/each}
			</tbody>
		</table>
	</div>
{/snippet}

{@render table(members, selectable)}

<style>
	.name {
		all: unset;
		font-weight: 700;
		cursor: pointer;
		border-radius: 4px;
	}
	.name:hover {
		color: var(--signal);
		text-decoration: underline;
	}
	.name:focus-visible {
		outline: 2px solid var(--signal);
		outline-offset: 2px;
	}
	tr.blocked td {
		color: var(--muted);
	}
	.more {
		padding: 1px 9px;
		margin-left: 6px;
	}
	.detail td {
		border-top: 0;
		padding-top: 0;
	}
	.detail p {
		margin: 4px 0;
		max-width: 80ch;
	}
	.detail ul {
		margin: 4px 0 8px;
		padding-left: 18px;
	}
	.clock {
		margin-top: 10px;
		padding-top: 8px;
		border-top: 1px solid var(--line);
	}
	.clock li {
		margin-bottom: 8px;
	}
	blockquote {
		margin: 4px 0;
		padding-left: 10px;
		border-left: 2px solid var(--line-strong);
		max-width: 80ch;
	}
	.warn {
		border-color: var(--warn, var(--bad));
		color: var(--warn, var(--bad));
	}
	table.authorities {
		table-layout: fixed;
		width: 100%;
		min-width: 860px;
	}
	.c-pick {
		width: 40px;
	}
	.c-name {
		width: 21%;
	}
	.c-operator {
		width: 12%;
	}
	.c-location {
		width: 12%;
	}
	.c-quality {
		width: 11%;
	}
	.c-signature {
		width: 13%;
	}
	.c-accuracy {
		width: 11%;
	}
	table.authorities td {
		overflow-wrap: anywhere;
	}
</style>
