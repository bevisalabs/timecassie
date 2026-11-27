<script lang="ts" module>
	export interface Series {
		id: string;
		label: string;
		values: (number | null)[];
	}
</script>

<script lang="ts">
	/**
	 * Many series on one axis. Every line is drawn in a quiet tone; the line under the pointer
	 * (or the hovered legend entry) is emphasised and named, so any number of services stays
	 * readable without a colour per service.
	 */
	import { locale, t } from '#lib/i18n/index.svelte.ts';
	import Time from './Time.svelte';

	let {
		title,
		xs,
		series,
		format,
		yMin,
		yMax,
		refLines = [],
		focus = $bindable(null)
	}: {
		title: string;
		xs: number[];
		series: Series[];
		format: (v: number) => string;
		yMin?: number;
		yMax?: number;
		refLines?: { y: number; label: string }[];
		/** Emphasised series, shared between the charts of a page. */
		focus?: string | null;
	} = $props();

	const W = 760;
	const H = 240;
	const M = { l: 60, r: 14, t: 12, b: 26 };
	const PICK_RADIUS = 18;
	let hover = $state<number | null>(null);
	let svg = $state<SVGSVGElement | null>(null);

	const values = $derived(series.flatMap((s) => s.values.filter((v): v is number => v !== null)));
	const domain = $derived.by(() => {
		let lo = yMin ?? Math.min(0, ...values, ...refLines.map((r) => r.y));
		let hi = yMax ?? Math.max(1, ...values, ...refLines.map((r) => r.y));
		if (yMin === undefined && lo < 0) lo *= 1.1;
		if (yMax === undefined) hi *= 1.1;
		return [lo, hi === lo ? lo + 1 : hi] as const;
	});
	const ticks = $derived.by(() => {
		const [lo, hi] = domain;
		const raw = (hi - lo) / 4;
		const mag = 10 ** Math.floor(Math.log10(raw));
		const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
		const out: number[] = [];
		for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Number(v.toFixed(6)));
		return out;
	});
	const x = (i: number) => M.l + (xs.length <= 1 ? (W - M.l - M.r) / 2 : (i / (xs.length - 1)) * (W - M.l - M.r));
	const y = (v: number) => M.t + (1 - (v - domain[0]) / (domain[1] - domain[0])) * (H - M.t - M.b);

	function path(vals: (number | null)[]): string {
		let d = '';
		let pen = false;
		vals.forEach((v, i) => {
			if (v === null) return void (pen = false);
			d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
			pen = true;
		});
		return d;
	}
	const isolated = (vals: (number | null)[]) => vals.map((v, i) => (v !== null && (vals[i - 1] ?? null) === null && (vals[i + 1] ?? null) === null ? i : -1)).filter((i) => i >= 0);

	const span = $derived(xs.length > 1 ? xs[xs.length - 1] - xs[0] : 0);
	const tickFormat = $derived(new Intl.DateTimeFormat(locale(), span <= 86_400_000 ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' }));
	const xTicks = $derived(xs.length < 2 ? xs.map((_, i) => i) : [0, 1, 2, 3, 4].map((k) => Math.round((k / 4) * (xs.length - 1))));

	// The emphasised series is drawn last, on top of the others.
	const ordered = $derived([...series].sort((a, b) => (a.id === focus ? 1 : 0) - (b.id === focus ? 1 : 0)));
	const focused = $derived(series.find((s) => s.id === focus) ?? null);

	function pick(event: PointerEvent) {
		if (!svg || xs.length === 0) return;
		const box = svg.getBoundingClientRect();
		const px = ((event.clientX - box.left) / box.width) * W;
		const py = ((event.clientY - box.top) / box.height) * H;
		const i = xs.length <= 1 ? 0 : Math.max(0, Math.min(xs.length - 1, Math.round(((px - M.l) / (W - M.l - M.r)) * (xs.length - 1))));
		hover = i;
		// The nearest line at this point in time, if it is close enough to the pointer.
		let best: { id: string; d: number } | null = null;
		for (const s of series) {
			const v = s.values[i];
			if (v === null) continue;
			const d = Math.abs(y(v) - py);
			if (d <= PICK_RADIUS && (!best || d < best.d)) best = { id: s.id, d };
		}
		focus = best?.id ?? null;
	}
	function key(event: KeyboardEvent) {
		if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || series.length === 0) return;
		event.preventDefault();
		if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
			const step = event.key === 'ArrowLeft' ? -1 : 1;
			hover = Math.max(0, Math.min(xs.length - 1, (hover ?? (step > 0 ? -1 : xs.length)) + step));
			if (!focus) focus = series[0].id;
		} else {
			const index = series.findIndex((s) => s.id === focus);
			const step = event.key === 'ArrowUp' ? -1 : 1;
			focus = series[(index + step + series.length) % series.length].id;
			hover ??= xs.length - 1;
		}
	}
	function leave() {
		hover = null;
		focus = null;
	}
	const same = $derived(hover !== null && focused && focused.values[hover] !== null ? series.filter((s) => s.id !== focused.id && s.values[hover!] === focused.values[hover!]).length : 0);
	const tipLeft = $derived(hover === null ? 0 : (x(hover) / W) * 100);
</script>

<figure class="chart">
	<figcaption><strong>{title}</strong></figcaption>
	<!-- A focusable chart region: arrow keys move through time and between services; the table below holds every value. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div class="plot" role="application" aria-label={`${title}. ${t('stats.keys')}`} tabindex="0" onpointermove={pick} onpointerleave={leave} onkeydown={key} onblur={leave}>
		<svg bind:this={svg} viewBox="0 0 {W} {H}" aria-hidden="true">
			{#each ticks as v (v)}
				<line class="grid" x1={M.l} x2={W - M.r} y1={y(v)} y2={y(v)} />
				<text class="axis" x={M.l - 8} y={y(v) + 4} text-anchor="end">{format(v)}</text>
			{/each}
			{#each refLines as r (r.y)}
				<line class="ref" x1={M.l} x2={W - M.r} y1={y(r.y)} y2={y(r.y)} />
				<text class="axis ref-label" x={W - M.r - 4} y={y(r.y) - 5} text-anchor="end">{r.label}</text>
			{/each}
			{#each xTicks as i, k (i)}
				{#if xs[i] !== undefined}
					<text class="axis" x={x(i)} y={H - 6} text-anchor={k === 0 ? 'start' : k === xTicks.length - 1 ? 'end' : 'middle'}>{tickFormat.format(new Date(xs[i]))}</text>
				{/if}
			{/each}
			{#each ordered as s (s.id)}
				<g class="series" class:focus={s.id === focus} class:dim={focus !== null && s.id !== focus}>
					<path d={path(s.values)} />
					{#each isolated(s.values) as i (i)}<circle cx={x(i)} cy={y(s.values[i]!)} r="3" />{/each}
				</g>
			{/each}
			{#if hover !== null}
				<line class="crosshair" x1={x(hover)} x2={x(hover)} y1={M.t} y2={H - M.b} />
				{#if focused && focused.values[hover] !== null}<circle class="marker" cx={x(hover)} cy={y(focused.values[hover]!)} r="5" />{/if}
			{/if}
		</svg>
		{#if hover !== null}
			<div class="tip" style="left: clamp(0px, calc({tipLeft}% - 120px), calc(100% - 250px))" role="status">
				<Time ms={xs[hover]} />
				{#if focused}
					<div class="tip-row">
						<strong>{focused.values[hover] === null ? '–' : format(focused.values[hover]!)}</strong>
						<span>{focused.label}</span>
					</div>
					{#if same > 0}<small>{t('stats.same_value', { count: same })}</small>{/if}
				{:else}
					<small>{t('stats.point_at_line')}</small>
				{/if}
			</div>
		{/if}
	</div>
	<ul class="legend" aria-label={t('stats.legend')}>
		{#each series as s (s.id)}
			<li>
				<button type="button" class:on={s.id === focus} onpointerenter={() => (focus = s.id)} onpointerleave={() => (focus = null)} onfocus={() => (focus = s.id)} onblur={() => (focus = null)}>
					{s.label}
				</button>
			</li>
		{/each}
	</ul>
	<details>
		<summary class="hint">{t('stats.table')}</summary>
		<div class="table-scroll">
			<table>
				<thead>
					<tr><th>{t('stats.time')}</th>{#each series as s (s.id)}<th>{s.label}</th>{/each}</tr>
				</thead>
				<tbody>
					{#each xs as ms, i (ms)}
						{#if series.some((s) => s.values[i] !== null)}
							<tr>
								<td class="mono">{new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC · {ms / 1000}</td>
								{#each series as s (s.id)}<td class="mono">{s.values[i] === null ? '–' : format(s.values[i]!)}</td>{/each}
							</tr>
						{/if}
					{/each}
				</tbody>
			</table>
		</div>
	</details>
</figure>

<style>
	.chart {
		margin: 0 0 26px;
	}
	figcaption {
		margin-bottom: 6px;
	}
	.plot {
		position: relative;
		border-radius: var(--radius-small);
	}
	.plot:focus-visible {
		outline: 2px solid var(--signal);
	}
	svg {
		width: 100%;
		height: auto;
		display: block;
		touch-action: pan-y;
	}
	.grid {
		stroke: var(--line);
		stroke-width: 1;
	}
	.axis {
		fill: var(--muted);
		font-size: var(--fs-xs);
		font-family: var(--mono);
	}
	.ref {
		stroke: var(--bad);
		stroke-width: 1;
		stroke-dasharray: 4 4;
	}
	.ref-label {
		fill: var(--bad);
	}
	.series path {
		fill: none;
		stroke: var(--muted);
		stroke-width: 1.5;
		stroke-linejoin: round;
		stroke-linecap: round;
		opacity: 0.55;
	}
	.series circle {
		fill: var(--muted);
		opacity: 0.55;
	}
	.series.dim path,
	.series.dim circle {
		opacity: 0.18;
	}
	.series.focus path {
		stroke: var(--signal);
		stroke-width: 2.5;
		opacity: 1;
	}
	.series.focus circle {
		fill: var(--signal);
		opacity: 1;
	}
	.crosshair {
		stroke: var(--muted);
		stroke-width: 1;
	}
	.marker {
		fill: var(--signal);
		stroke: var(--raised);
		stroke-width: 2;
	}
	.tip {
		position: absolute;
		top: 4px;
		width: 250px;
		padding: 8px 10px;
		border-radius: var(--radius-small);
		background: var(--raised);
		border: 1px solid var(--line-strong);
		font-size: var(--fs-s);
		pointer-events: none;
	}
	.tip-row {
		display: flex;
		gap: 8px;
		align-items: baseline;
		margin-top: 4px;
	}
	.tip-row span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		list-style: none;
		margin: 8px 0 4px;
		padding: 0;
	}
	.legend button {
		padding: 2px 8px;
		border-radius: 4px;
		border-color: var(--line);
		font-size: var(--fs-s);
		font-weight: 400;
		color: var(--muted);
	}
	.legend button.on {
		border-color: var(--signal);
		color: var(--signal);
	}
</style>
