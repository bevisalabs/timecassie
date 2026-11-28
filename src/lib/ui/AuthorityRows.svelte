<script lang="ts">
	/** The rows of the authority list on the Stamp page; a name opens its details. */
	import type { AuthorityInfo } from '#lib/core/schemas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { accuracyText, algorithmText, errorText } from './format.ts';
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
			<!-- The same four sections for every authority. Terms verdicts are for the operator of
			     this service and decide what is selectable; they are not repeated here. -->
			<div class="facets">
				<div class="facet" role="group">
					<h4>{t('auth.d.technical')}</h4>
					<dl class="kv">
						<dt>{t('auth.d.endpoint')}</dt>
						<dd class="mono">{a.url}{#each a.aliases as alias (alias)}<br />{alias}{/each}</dd>
						<dt>{t('auth.d.signature')}</dt>
						<dd class="mono">{algorithmText(a.algorithm)}</dd>
						{#if a.health.observed_algorithm}
							<dt>{t('auth.d.observed')}</dt>
							<dd class="mono">{a.health.observed_algorithm}{#if a.health.algorithm_mismatch} <span class="badge terms-prohibited">{t('auth.mismatch')}</span>{/if}</dd>
						{/if}
						<dt>{t('auth.d.anchor')}</dt>
						<dd>{t(`anchor.${a.anchor_source}`)}<br /><span class="mono hint">SHA-256 {a.trust_anchor_sha256[0]?.slice(0, 16)}…</span></dd>
						{#if a.quality_evidence}
							<dt>{t('auth.d.trusted_list')}</dt>
							<dd>{a.quality_evidence.provider} · {a.quality_evidence.service}<br /><small>{countryName(a.quality_evidence.list_country)}, {t(`auth.matched.${a.quality_evidence.matched}`)}, {a.quality_evidence.checked}</small></dd>
						{/if}
						{#if a.health.next_check_ms}
							<dt>{t('auth.d.next_check')}</dt>
							<dd><Time ms={a.health.next_check_ms} />{#if a.health.state === 'rate_limited'}<br /><small class="status-warn">{t('auth.d.backoff')}</small>{/if}</dd>
						{/if}
						<dt>{t('auth.d.checked')}</dt>
						<dd>
							{#if a.health.checked_ms}<Time ms={a.health.checked_ms} />{:else}–{/if}
							{#if a.health.state === 'down' && a.health.error}<br /><small class="status-fail">{errorText(a.health.error)}</small>{/if}
						</dd>
					</dl>
				</div>

				<div class="facet" role="group">
					<h4>{t('clock.title')}</h4>
					{#if a.clock_statements.length === 0}
						<p class="note warn">{t('clock.none')}</p>
					{:else}
						<ul class="statements">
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
										<small><a href={s.url} rel="noreferrer noopener" target="_blank">{t('clock.source_link')}</a> · {t('clock.found', { date: s.found })}</small>
									{/if}
								</li>
							{/each}
						</ul>
						<p class="hint">{t('clock.rule')}</p>
					{/if}
				</div>

				<div class="facet" role="group">
					<h4>{t('auth.d.documents')}</h4>
					{#if a.terms.sources.length}
						<ul class="documents">
							{#each a.terms.sources as d (d.url)}
								<li><a href={d.url} rel="noreferrer noopener" target="_blank">{d.title}</a><br /><small>{#if d.version}{d.version} · {/if}<span class="mono">{d.lang}</span></small></li>
							{/each}
						</ul>
					{:else}
						<p class="hint">{t('auth.d.no_documents')}</p>
					{/if}
				</div>

				<div class="facet" role="group">
					<h4>{t('auth.d.links')}</h4>
					<ul class="links">
						{#if a.availability === 'usable' || a.availability === 'time_shift' || a.availability === 'rate_limited'}<li><a class="button" href="/statistics?authorities={a.id}">{t('auth.statistics')}</a></li>{/if}
						<li><a href="/request?authority={a.id}">{t('auth.manual_request')}</a></li>
						<li><a href="/api/v1/authorities/{a.id}/trust" download="{a.id}.pem">{t('auth.d.anchor_download')}</a></li>
					</ul>
				</div>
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
		font-weight: 600;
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
	/* Always 2 × 2: technical details | clock accuracy, documents | links. */
	.facets {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		align-items: start;
		gap: 12px;
		padding: 6px 0 10px;
	}
	@media (max-width: 760px) {
		.facets {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	.facet {
		padding: 12px 14px;
		border: 1px solid var(--line);
		border-radius: var(--radius-small);
		background: var(--panel);
		min-width: 0;
	}
	.facet h4 {
		margin-top: 0;
	}
	.facet ul {
		margin: 0;
		padding-left: 0;
		list-style: none;
		display: grid;
		gap: 8px;
		font-size: var(--fs-s);
	}
	.links .button {
		display: inline-block;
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
