<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { replaceState } from '$app/navigation';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from './format.ts';
	import LineChart, { type Series } from './LineChart.svelte';
	import { app } from './state.svelte.ts';
	import Time from './Time.svelte';

	type Range = '24h' | '7d' | '30d' | '90d';
	interface Bucket {
		start_ms: number;
		checks: number;
		successes: number;
		latency: { min: number; avg: number; max: number } | null;
		offset: { min: number; avg: number; max: number; low: number; high: number } | null;
		time_shifts: number;
	}
	interface History {
		from_ms: number;
		to_ms: number;
		bucket_ms: number;
		max_time_shift_ms: number;
		retention_days: number;
		buckets: Bucket[];
		failures: { checked_ms: number; error: string | null }[];
	}

	const RANGES: Range[] = ['24h', '7d', '30d', '90d'];
	let range = $state<Range>('24h');
	/** Deselected authorities; everything that is checked is shown unless deselected here. */
	let hidden = $state<string[]>([]);
	/** The service emphasised in all three charts at once. */
	let focus = $state<string | null>(null);
	let histories = $state<Record<string, History | 'error'>>({});
	let ready = $state(false);

	const probed = $derived(app.authorities.filter((a) => a.availability === 'usable' || a.availability === 'time_shift' || a.availability === 'rate_limited'));
	const neverProbed = $derived(app.authorities.filter((a) => a.availability === 'terms' || a.availability === 'weak_algorithm'));
	const selected = $derived(probed.map((a) => a.id).filter((id) => !hidden.includes(id)));
	const toggle = (id: string, on: boolean) => (hidden = on ? hidden.filter((x) => x !== id) : [...hidden, id]);

	onMount(() => {
		const r = page.url.searchParams.get('range');
		if (r && (RANGES as string[]).includes(r)) range = r as Range;
		const only = page.url.searchParams.get('authorities');
		if (only) pendingOnly = only.split(',').filter(Boolean);
		ready = true;
	});
	let pendingOnly: string[] | null = null;
	let initialised = false;
	// A link with ?authorities=a,b shows only those; otherwise every checked authority.
	$effect(() => {
		if (!ready || initialised || !app.loaded) return;
		initialised = true;
		if (pendingOnly) hidden = probed.map((a) => a.id).filter((id) => !pendingOnly!.includes(id));
	});

	// Keep the URL shareable.
	$effect(() => {
		if (!ready || !initialised) return;
		const url = new URL(page.url.href);
		url.searchParams.set('range', range);
		if (hidden.length && selected.length) url.searchParams.set('authorities', selected.join(','));
		else url.searchParams.delete('authorities');
		if (url.search !== page.url.search) replaceState(url, {});
	});

	// Load what is missing for the current range; each range of each authority once.
	const pending = new Set<string>();
	$effect(() => {
		const r = range;
		for (const id of selected) {
			const key = `${id}|${r}`;
			if (key in histories || pending.has(key)) continue;
			pending.add(key);
			fetch(`/api/v1/authorities/${encodeURIComponent(id)}/history?range=${r}`)
				.then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
				.then((h: History) => (histories[key] = h))
				.catch(() => (histories[key] = 'error'))
				.finally(() => pending.delete(key));
		}
	});

	const loaded = $derived(selected.map((id) => ({ id, h: histories[`${id}|${range}`] })).filter((x): x is { id: string; h: History } => !!x.h && x.h !== 'error'));
	const first = $derived(loaded[0]?.h ?? null);
	const limit = $derived(first?.max_time_shift_ms ?? 3000);
	const xs = $derived(first ? Array.from({ length: Math.round((first.to_ms - first.from_ms) / first.bucket_ms) }, (_, i) => first.from_ms + i * first.bucket_ms) : []);
	const label = (id: string) => app.authorities.find((a) => a.id === id)?.name ?? id;

	const valuesOf = (h: History, pick: (b: Bucket) => number | null) => {
		const byStart = new Map(h.buckets.map((b) => [b.start_ms, b]));
		return xs.map((x) => (byStart.has(x) ? pick(byStart.get(x)!) : null));
	};
	const seriesOf = (pick: (b: Bucket) => number | null): Series[] => loaded.map(({ id, h }) => ({ id, label: label(id), values: valuesOf(h, pick) }));
	const availability = $derived(seriesOf((b) => (b.checks ? (b.successes / b.checks) * 100 : null)));
	const latency = $derived(seriesOf((b) => b.latency?.avg ?? null));
	const offset = $derived(seriesOf((b) => b.offset?.avg ?? null));

	const summary = $derived(
		loaded.map(({ id, h }) => {
			const checks = h.buckets.reduce((n, b) => n + b.checks, 0);
			const successes = h.buckets.reduce((n, b) => n + b.successes, 0);
			const withLatency = h.buckets.filter((b) => b.latency);
			const weight = withLatency.reduce((n, b) => n + b.successes, 0);
			const offsets = h.buckets.filter((b) => b.offset).map((b) => b.offset!);
			return {
				id,
				checks,
				availability: checks ? (successes / checks) * 100 : null,
				latencyAvg: weight ? Math.round(withLatency.reduce((n, b) => n + b.latency!.avg * b.successes, 0) / weight) : null,
				latencyMax: withLatency.length ? Math.max(...withLatency.map((b) => b.latency!.max)) : null,
				offsetMin: offsets.length ? Math.min(...offsets.map((o) => o.min)) : null,
				offsetMax: offsets.length ? Math.max(...offsets.map((o) => o.max)) : null,
				shifts: h.buckets.reduce((n, b) => n + b.time_shifts, 0),
				failures: h.failures
			};
		})
	);
	const pct = (v: number) => `${Number.isInteger(v) ? v : v.toFixed(1)} %`;
	const ms = (v: number) => `${Math.round(v)} ms`;
	const sec = (v: number) => `${(v / 1000).toFixed(1)} s`;
</script>

<div class="controls">
	<div class="row">
		{#each RANGES as r (r)}<button type="button" class="chip" aria-pressed={range === r} onclick={() => (range = r)}>{t(`stats.range.${r}`)}</button>{/each}
	</div>
	<div class="row">
		<button type="button" class="chip" onclick={() => (hidden = [])} disabled={hidden.length === 0}>{t('stats.select_all')}</button>
		<button type="button" class="chip" onclick={() => (hidden = probed.map((a) => a.id))} disabled={selected.length === 0}>{t('stats.select_none')}</button>
	</div>
</div>

<div class="picker" aria-label={t('stats.authorities')}>
	{#each probed as a (a.id)}
		{@const on = !hidden.includes(a.id)}
		<label class="pick" class:on class:focus={focus === a.id} onpointerenter={() => on && (focus = a.id)} onpointerleave={() => (focus = null)}>
			<input type="checkbox" checked={on} onchange={(e) => toggle(a.id, e.currentTarget.checked)} />
			<span>{a.name}</span>
		</label>
	{/each}
</div>
{#if neverProbed.length}<p class="hint">{t('stats.never_probed', { names: neverProbed.map((a) => a.name).join(', ') })}</p>{/if}

{#if selected.length === 0}
	<p class="note">{t('stats.pick_first')}</p>
{:else if loaded.length === 0}
	<p class="hint">{t('auth.loading')}</p>
{:else}
	<LineChart title={t('stats.chart.availability')} {xs} series={availability} format={pct} yMin={0} yMax={100} bind:focus />
	<LineChart title={t('stats.chart.latency')} {xs} series={latency} format={ms} yMin={0} bind:focus />
	<LineChart
		title={t('stats.chart.offset')}
		{xs}
		series={offset}
		format={sec}
		bind:focus
		refLines={[
			{ y: limit, label: t('stats.limit', { seconds: limit / 1000 }) },
			{ y: -limit, label: t('stats.limit', { seconds: -limit / 1000 }) }
		]}
	/>
	<p class="hint">{t('stats.offset_note')}</p>

	<h3>{t('stats.summary')}</h3>
	<div class="table-scroll">
		<table class="overview">
			<thead>
				<tr>
					<th>{t('auth.col.name')}</th>
					<th class="num">{t('stats.col.checks')}</th>
					<th class="num">{t('stats.col.availability')}</th>
					<th class="num">{t('stats.col.latency')}</th>
					<th class="num">{t('stats.col.offset')}</th>
					<th class="num">{t('stats.col.shifts')}</th>
					<th>{t('stats.col.last_failure')}</th>
				</tr>
			</thead>
			<tbody>
				{#each summary as s (s.id)}
					<tr class:focus={focus === s.id} onpointerenter={() => (focus = s.id)} onpointerleave={() => (focus = null)}>
						<td><strong>{label(s.id)}</strong></td>
						<td class="num mono">{s.checks}</td>
						<td class="num mono">{s.availability === null ? '–' : pct(s.availability)}</td>
						<td class="num mono">{s.latencyAvg === null ? '–' : `${ms(s.latencyAvg)} / ${ms(s.latencyMax!)}`}</td>
						<td class="num mono">{s.offsetMin === null ? '–' : `${sec(s.offsetMin)} … ${sec(s.offsetMax!)}`}</td>
						<td class="num mono" class:alert={s.shifts > 0}>{s.shifts}</td>
						<td>
							{#if s.failures.length}
								{errorText(s.failures[0].error)} <small>({t('stats.failures_count', { count: s.failures.length })})</small><br /><Time ms={s.failures[0].checked_ms} />
							{:else}
								<small>{t('stats.no_failures_short')}</small>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<p class="hint">{t('stats.retention', { days: first?.retention_days ?? 90 })}</p>
{/if}

<style>
	.controls {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 10px 24px;
		margin-bottom: 12px;
	}
	.picker {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-bottom: 8px;
	}
	.pick {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		margin: 0;
		padding: 3px 10px 3px 6px;
		border-radius: var(--radius-small);
		border: 1px solid var(--line);
		background: var(--raised);
		font-weight: 400;
		font-size: var(--fs-s);
		color: var(--muted);
		cursor: pointer;
	}
	.pick.on {
		color: var(--ink);
	}
	.pick.focus {
		border-color: var(--signal);
		color: var(--signal);
	}
	.pick input {
		margin: 0;
		width: 15px;
		height: 15px;
	}
	.overview {
		font-size: var(--fs-s);
	}
	.overview td,
	.overview th {
		padding: 6px 10px;
	}
	.overview tr.focus td {
		background: var(--signal-soft);
	}
	.num {
		text-align: right;
		white-space: nowrap;
	}
	.alert {
		color: var(--bad);
		font-weight: 600;
	}
	h3 {
		margin-top: 8px;
	}
</style>
