<script lang="ts" module>
	export type NodeState = 'ok' | 'fail' | 'warn' | 'running' | 'waiting' | 'info';
</script>

<script lang="ts">
	/**
	 * How one hash is bound into the window, drawn from the receipt being verified.
	 *
	 *   top lane     file → SHA-256 → stamped hash → Merkle path → batch root ─┐
	 *                                                                         binding → [upper edge] not after ]
	 *   bottom lane  [ not before: seed (+ drand) → SHA-256(pre image) → lower edge ┘
	 *
	 * Nodes take the state of the verification part that checks them, live. Every node can
	 * be focused or tapped to show its exact value and what that step proves.
	 */
	import type { Receipt } from '#lib/core/schemas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { shortName } from './format.ts';

	let {
		receipt,
		imprints,
		leafHash,
		fileName,
		fileHash,
		salt,
		stateOf
	}: {
		receipt: Receipt;
		imprints: { pre: string; bind: string } | null;
		/** The hash of the receipt to follow (the one proven or named for the visitor, else the first). */
		leafHash: string;
		fileName: string | null;
		/** The plain SHA-256 of the visitor's file, when known. */
		fileHash: string | null;
		/** Blinding salt from the receipt file (hex), or null when the receipt is not salted. */
		salt: string | null;
		stateOf: (part: 'document' | 'batch' | 'lower' | 'upper' | 'beacon') => NodeState;
	} = $props();

	const salted = $derived(salt !== null);
	const leaf = $derived(receipt.hashes.find((h) => h.hash === leafHash) ?? receipt.hashes[0]);
	const MAX_STEPS = 6;
	const steps = $derived(Math.min(leaf.path.length, MAX_STEPS));
	const hidden = $derived(leaf.path.length - steps);

	type Key = 'file' | 'fileHash' | 'salt' | 'stamped' | 'path' | 'root' | 'seed' | 'pre' | 'lower' | 'bind' | 'upper';
	interface Node {
		key: Key;
		x: number;
		y: number;
		title: string;
		value: string;
		state: NodeState;
		edge?: 'lower' | 'upper';
	}
	const short = (hex: string | null | undefined) => (hex ? `${hex.slice(0, 8)}…${hex.slice(-4)}` : '—');
	const time = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 23);

	const fileState = $derived<NodeState>(fileHash ? stateOf('document') : stateOf('document') === 'fail' ? 'fail' : 'warn');
	const nodes = $derived<Node[]>([
		{ key: 'file', x: 70, y: 152, title: t('chain.file'), value: fileName ? shortName(fileName, 16) : fileHash ? t('verify.hash_unnamed') : t('chain.not_given'), state: fileState },
		{ key: 'fileHash', x: 250, y: 152, title: 'SHA-256', value: short(fileHash), state: fileState },
		// The stamped hash itself is proven by its path to the root; only the link to a file needs the file.
		{ key: 'stamped', x: 430, y: 152, title: salted ? t('chain.salted') : t('chain.stamped'), value: short(leaf.hash), state: stateOf('document') === 'fail' ? 'fail' : stateOf('batch') },
		...(salt !== null ? [{ key: 'salt' as const, x: 340, y: 52, title: t('chain.salt'), value: short(salt), state: stateOf('document') === 'fail' ? ('fail' as const) : ('ok' as const) }] : []),
		{ key: 'root', x: 790, y: 152, title: t('chain.root'), value: short(receipt.tree.root), state: stateOf('batch') },
		{ key: 'seed', x: 330, y: 312, title: receipt.beacon ? t('chain.seed_beacon') : t('chain.seed'), value: receipt.beacon ? `drand #${receipt.beacon.round}` : short(receipt.seed), state: receipt.beacon ? stateOf('beacon') : stateOf('lower') },
		{ key: 'pre', x: 545, y: 312, title: t('chain.pre'), value: short(imprints?.pre), state: stateOf('lower') },
		{ key: 'lower', x: 775, y: 312, title: t('chain.lower'), value: t('chain.tokens', { count: receipt.pre.length }), state: stateOf('lower'), edge: 'lower' },
		{ key: 'bind', x: 990, y: 232, title: t('chain.bind'), value: short(imprints?.bind), state: stateOf('upper') },
		{ key: 'upper', x: 1168, y: 232, title: t('chain.upper'), value: t('chain.tokens', { count: receipt.post.length }), state: stateOf('upper'), edge: 'upper' }
	]);
	const at = (key: Key) => nodes.find((n) => n.key === key)!;

	// The Merkle path: the leaf, one sibling per level (above the line), up to the root.
	const PATH_X0 = 532;
	const PATH_X1 = 690;
	const pathNodes = $derived(Array.from({ length: steps + 1 }, (_, i) => ({ x: PATH_X0 + (steps === 0 ? 0 : (i / steps) * (PATH_X1 - PATH_X0)), y: 152 })));

	/** Connections, each with the state of the node it leads to. */
	const edges = $derived.by(() => {
		const list: { d: string; state: NodeState; label?: string; lx?: number; ly?: number; from: Key; to: Key }[] = [];
		const line = (from: Key, to: Key, label?: string, state?: NodeState) => {
			const a = at(from);
			const b = at(to);
			const x1 = a.x + 62;
			const x2 = b.x - 62;
			const d = a.y === b.y ? `M${x1},${a.y} H${x2}` : `M${x1},${a.y} C${(x1 + x2) / 2},${a.y} ${(x1 + x2) / 2},${b.y} ${x2},${b.y}`;
			list.push({ d, state: state ?? b.state, label, lx: (x1 + x2) / 2, ly: a.y === b.y ? a.y - 9 : (a.y + b.y) / 2 - 10, from, to });
		};
		line('file', 'fileHash', 'SHA-256');
		line('fileHash', 'stamped', salted ? t('chain.blinded') : undefined, fileState);
		if (salted) {
			// The salt joins the file hash from above: SHA-256(tag || salt || file hash).
			const sa = at('salt');
			const st = at('stamped');
			list.push({ d: `M${sa.x},${sa.y + 29} C${sa.x},${sa.y + 62} ${st.x},${st.y - 62} ${st.x},${st.y - 29}`, state: at('stamped').state, label: 'SHA-256(tag ‖ salt ‖ hash)', lx: sa.x + 150, ly: sa.y + 4, from: 'salt', to: 'stamped' });
		}
		list.push({ d: `M${at('stamped').x + 62},152 H${PATH_X0}`, state: stateOf('batch'), from: 'stamped', to: 'path' });
		list.push({ d: `M${PATH_X0},152 H${PATH_X1}`, state: stateOf('batch'), label: leaf.path.length === 0 ? t('chain.path_single') : t('chain.path', { count: leaf.path.length }), lx: (PATH_X0 + PATH_X1) / 2, ly: 196, from: 'path', to: 'path' });
		list.push({ d: `M${PATH_X1},152 H${at('root').x - 62}`, state: stateOf('batch'), from: 'path', to: 'root' });
		line('root', 'bind');
		line('seed', 'pre', 'SHA-256');
		line('pre', 'lower', t('chain.signed'));
		line('lower', 'bind', t('chain.hashed_in'));
		line('bind', 'upper', t('chain.signed'));
		return list;
	});

	let focus = $state<Key | null>(null);
	let pinned = $state<Key | null>(null);
	const shown = $derived<Key>(focus ?? pinned ?? 'stamped');
	const related: Record<Key, Key[]> = {
		file: ['fileHash'],
		fileHash: ['file', 'stamped'],
		salt: ['stamped'],
		stamped: ['fileHash', 'salt', 'path'],
		path: ['stamped', 'root'],
		root: ['path', 'bind'],
		seed: ['pre'],
		pre: ['seed', 'lower'],
		lower: ['pre', 'bind'],
		bind: ['root', 'lower', 'upper'],
		upper: ['bind']
	};
	const lit = (key: Key) => focus !== null && (key === focus || related[focus].includes(key));
	const edgeLit = (from: Key, to: Key) => focus !== null && (from === focus || to === focus);

	/** What the detail panel shows for a node: exact values and what the step proves. */
	function detailOf(k: Key) {
		const values: [string, string][] = [];
		if (k === 'file') values.push([t('chain.v.name'), fileName ?? (fileHash ? t('verify.hash_unnamed') : t('chain.not_given'))]);
		if (k === 'fileHash') values.push(['SHA-256', fileHash ?? t('chain.not_given')]);
		if (k === 'salt' && salt) values.push([t('chain.salt'), salt], [t('chain.v.formula'), 'SHA-256("timecassie/v1/blind\\0" ‖ salt ‖ SHA-256(file))']);
		if (k === 'stamped') {
			if (salted) values.push([t('chain.v.formula'), 'SHA-256("timecassie/v1/blind\\0" ‖ salt ‖ SHA-256(file))']);
			values.push([t('chain.v.stamped'), leaf.hash], [t('chain.v.nonce'), leaf.nonce]);
		}
		if (k === 'path') {
			values.push([t('chain.v.position'), t('verify.hash_position', { position: leaf.index + 1, size: receipt.tree.size })]);
			leaf.path.forEach((p, i) => values.push([t('chain.v.sibling', { level: i + 1 }), p]));
		}
		if (k === 'root') values.push([t('chain.v.root'), receipt.tree.root]);
		if (k === 'seed') {
			values.push([t('chain.v.seed'), receipt.seed]);
			if (receipt.beacon) values.push([`drand #${receipt.beacon.round}`, receipt.beacon.randomness]);
		}
		if (k === 'pre') values.push(['SHA-256(pre)', imprints?.pre ?? '—']);
		if (k === 'lower') for (const e of receipt.pre) values.push([e.authority, `${time(e.time_ms)} UTC`]);
		if (k === 'bind') values.push(['SHA-256(bind)', imprints?.bind ?? '—']);
		if (k === 'upper') for (const e of receipt.post) values.push([e.authority, `${time(e.time_ms)} UTC`]);
		const node = k === 'path' ? null : at(k);
		return { title: node?.title ?? t('chain.path_title'), text: t(`chain.x.${k}`), values, state: node?.state ?? stateOf('batch') };
	}
	const detail = $derived(detailOf(shown));

	/**
	 * The panel is as tall as the largest step of this receipt needs, so pointing at another
	 * step never scrolls it and never moves the page below. A hash takes two rows (label,
	 * then the hash on its own line). Very deep Merkle paths are capped and scroll.
	 */
	const ROW_PX = 23.5;
	const panelHeight = $derived.by(() => {
		const keys: Key[] = ['file', 'fileHash', 'stamped', 'path', 'root', 'seed', 'pre', 'lower', 'bind', 'upper', ...(salted ? (['salt'] as Key[]) : [])];
		const rows = Math.max(
			...keys.map((k) => detailOf(k).values.reduce((n, [, v]) => n + (/^[0-9a-f]{64}$/.test(v) ? 2.2 : 1), 0))
		);
		// padding and title, an explanation of up to three lines, then the rows
		return Math.min(640, Math.ceil(28 + 26 + 3 * 22 + rows * ROW_PX));
	});

	function select(key: Key) {
		pinned = pinned === key ? null : key;
	}
	function onkey(event: KeyboardEvent, key: Key) {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			select(key);
		}
	}
</script>

<figure class="chain" aria-labelledby="chain-title">
	<figcaption id="chain-title">
		<strong>{t('chain.title')}</strong>
		<span class="hint">{t('chain.hint')}</span>
	</figcaption>
	<div class="canvas">
		<svg viewBox="0 0 1260 380" role="group" aria-label={t('chain.title')}>
			<!-- connections -->
			{#each edges as e, i (i)}
				<path class="edge {e.state}" class:lit={edgeLit(e.from, e.to)} d={e.d} pathLength="1" />
				{#if e.label}<text class="edge-label" x={e.lx} y={e.ly} text-anchor="middle">{e.label}</text>{/if}
			{/each}

			<!-- Merkle path: leaf, siblings above, root -->
			<g
				class="path-group {stateOf('batch')}"
				class:lit={lit('path')}
				role="button"
				tabindex="0"
				aria-label={`${t('chain.path_title')}: ${t('chain.path', { count: leaf.path.length })}`}
				aria-pressed={pinned === 'path'}
				onpointerenter={() => (focus = 'path')}
				onpointerleave={() => (focus = null)}
				onfocus={() => (focus = 'path')}
				onblur={() => (focus = null)}
				onclick={() => select('path')}
				onkeydown={(e) => onkey(e, 'path')}
			>
				<rect class="hit" x={PATH_X0 - 14} y="90" width={PATH_X1 - PATH_X0 + 28} height="80" rx="8" />
				{#each pathNodes as p, i (i)}
					{#if i > 0}
						<line class="sibling-link" x1={p.x} y1={p.y} x2={p.x - (pathNodes[1].x - pathNodes[0].x) / 2} y2="112" />
						<circle class="sibling" cx={p.x - (pathNodes[1].x - pathNodes[0].x) / 2} cy="112" r="5" />
					{/if}
					<circle class="path-node" class:leaf={i === 0} cx={p.x} cy={p.y} r={i === 0 ? 8 : 6} />
				{/each}
				{#if hidden > 0}<text class="edge-label" x={PATH_X1 - 10} y="72" text-anchor="end">+{hidden}</text>{/if}
				<text class="node-label" x={PATH_X0} y="176" text-anchor="middle">{t('chain.leaf')}</text>
			</g>

			<!-- nodes -->
			{#each nodes as n (n.key)}
				<g
					class="node {n.state}"
					class:lit={lit(n.key)}
					class:pinned={pinned === n.key}
					role="button"
					tabindex="0"
					aria-label={`${n.title}: ${n.value}`}
					aria-pressed={pinned === n.key}
					onpointerenter={() => (focus = n.key)}
					onpointerleave={() => (focus = null)}
					onfocus={() => (focus = n.key)}
					onblur={() => (focus = null)}
					onclick={() => select(n.key)}
					onkeydown={(e) => onkey(e, n.key)}
				>
					<rect x={n.x - 62} y={n.y - 29} width="124" height="58" rx="9" />
					{#if n.edge === 'lower'}<path class="bracket" d="M{n.x - 70},{n.y - 36} h-8 v72 h8" />{/if}
					{#if n.edge === 'upper'}<path class="bracket" d="M{n.x + 70},{n.y - 36} h8 v72 h-8" />{/if}
					<text class="node-title" x={n.x} y={n.y - 6} text-anchor="middle">{n.title}</text>
					<text class="node-value" x={n.x} y={n.y + 14} text-anchor="middle">{n.value}</text>
					{#if n.edge}<text class="edge-name" x={n.x} y={n.y + 50} text-anchor="middle">{n.edge === 'lower' ? t('result.not_before') : t('result.not_after')}</text>{/if}
				</g>
			{/each}
		</svg>
	</div>

	<div class="detail {detail.state}" aria-live="polite" style:height="{panelHeight}px">
		<strong>{detail.title}</strong>
		<p>{detail.text}</p>
		{#if detail.values.length}
			<dl class="kv">
				{#each detail.values as [k, v], i (i)}
					<dt>{k}</dt>
					<dd class={/^[0-9a-f]{64}$/.test(v) ? 'hash' : 'mono'}>{v}</dd>
				{/each}
			</dl>
		{/if}
	</div>
</figure>

<style>
	.chain {
		margin: 22px 0 6px;
		padding: 16px 18px 12px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background:
			linear-gradient(var(--grid-line) 1px, transparent 1px) 0 0 / 24px 24px,
			linear-gradient(90deg, var(--grid-line) 1px, transparent 1px) 0 0 / 24px 24px,
			var(--raised);
	}
	figcaption {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 14px;
		align-items: baseline;
		margin-bottom: 6px;
	}
	figcaption strong {
		font-family: var(--display);
		font-size: 1em;
	}
	.canvas {
		overflow-x: auto;
	}
	svg {
		display: block;
		width: 100%;
		min-width: 820px;
		height: auto;
	}

	/* connections: drawn in as their part is confirmed */
	.edge {
		fill: none;
		stroke: var(--line-strong);
		stroke-width: 2;
		stroke-dasharray: 1;
		stroke-dashoffset: 0;
		transition:
			stroke 0.3s,
			stroke-dashoffset 0.7s ease-out;
	}
	.edge.waiting {
		stroke-dasharray: 0.012 0.012;
		opacity: 0.6;
	}
	.edge.running {
		stroke: var(--signal);
		stroke-dasharray: 0.03 0.02;
		animation: flow 1.2s linear infinite;
	}
	.edge.ok {
		stroke: var(--ok);
	}
	.edge.fail {
		stroke: var(--bad);
	}
	.edge.warn {
		stroke: var(--warn);
		stroke-dasharray: 0.02 0.015;
	}
	.edge.lit {
		stroke-width: 3.5;
	}
	@keyframes flow {
		to {
			stroke-dashoffset: -0.1;
		}
	}
	.edge-label,
	.edge-name,
	.node-label {
		font: var(--fs-xs) var(--mono);
		fill: var(--muted);
	}
	.edge-name {
		font: 600 var(--fs-xs) var(--display);
		fill: var(--signal);
	}

	/* nodes */
	.node,
	.path-group {
		cursor: pointer;
		outline: none;
	}
	.node rect {
		fill: var(--panel);
		stroke: var(--line-strong);
		stroke-width: 1.5;
		transition:
			stroke 0.3s,
			fill 0.3s;
	}
	.node-title {
		font: 600 var(--fs-s) var(--display);
		fill: var(--ink);
	}
	.node-value {
		font: var(--fs-xs) var(--mono);
		fill: var(--muted);
	}
	.node.ok rect {
		stroke: var(--ok);
	}
	.node.fail rect {
		stroke: var(--bad);
		fill: color-mix(in srgb, var(--bad) 10%, var(--panel));
	}
	.node.warn rect {
		stroke: var(--warn);
		stroke-dasharray: 5 4;
		fill: color-mix(in srgb, var(--warn) 8%, var(--panel));
	}
	.node.running rect {
		stroke: var(--signal);
		stroke-width: 2.5;
	}
	.node.waiting {
		opacity: 0.55;
	}
	.node.lit rect,
	.node.pinned rect,
	.node:focus-visible rect {
		stroke-width: 3;
		fill: var(--signal-soft);
	}
	.node:focus-visible rect,
	.path-group:focus-visible .hit {
		stroke: var(--signal);
	}
	.bracket {
		fill: none;
		stroke: var(--signal);
		stroke-width: 3;
	}

	.hit {
		fill: transparent;
		stroke: transparent;
		stroke-width: 2;
	}
	.path-group.lit .hit {
		fill: var(--signal-soft);
	}
	.path-node {
		fill: var(--raised);
		stroke: var(--line-strong);
		stroke-width: 2;
	}
	.path-node.leaf {
		fill: var(--signal);
		stroke: var(--signal);
	}
	.path-group.ok .path-node:not(.leaf) {
		stroke: var(--ok);
	}
	.path-group.fail .path-node:not(.leaf) {
		stroke: var(--bad);
	}
	.sibling {
		fill: var(--line);
		stroke: var(--line-strong);
		stroke-width: 1;
	}
	.sibling-link {
		stroke: var(--line-strong);
		stroke-width: 1;
	}

	/* detail of the focused node */
	.detail {
		margin-top: 6px;
		padding: 10px 14px;
		border-left: 3px solid var(--line-strong);
		background: var(--panel);
		border-radius: var(--radius-small);
		overflow-y: auto;
		overscroll-behavior: contain;
		/* Room for the scrollbar on both sides: hashes stay centred on the card. */
		scrollbar-gutter: stable both-edges;
	}
	.detail.ok {
		border-left-color: var(--ok);
	}
	.detail.fail {
		border-left-color: var(--bad);
	}
	.detail.warn {
		border-left-color: var(--warn);
	}
	.detail.running {
		border-left-color: var(--signal);
	}
	.detail p {
		margin: 4px 0 6px;
		font-size: var(--fs-s);
		max-width: 80ch;
	}
	@media (prefers-reduced-motion: reduce) {
		.edge,
		.node rect {
			transition: none;
		}
		.edge.running {
			animation: none;
		}
	}
</style>
