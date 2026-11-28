<script lang="ts">
	import { unwrapReceiptFile } from '#lib/core/blind.ts';
	import type { Check, Part, Report } from '#lib/core/verify.ts';
	import ChainDiagram, { type NodeState } from './ChainDiagram.svelte';
	import { accuracyText, shortName } from './format.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import Code from './Code.svelte';
	import FileField from './FileField.svelte';
	import { manualCommands } from './manual.ts';
	import { app, download, hashFile } from './state.svelte.ts';
	import Time from './Time.svelte';

	let receiptInput = $state<unknown>(null);
	let salt = $state<string | null>(null);
	let receiptName = $state('');
	let documentFiles = $state<File[]>([]);
	/** File names the receipt file records for its (blinded) hashes: labels, not proof. */
	let namedInFile = $state<{ name: string; hash: string }[]>([]);
	/** Hashes of this verification's files, by the hash as it stands in the receipt. */
	let given = $state<{ name: string; hash: string }[]>([]);
	/** Files stamped a moment ago on the Stamp page, already hashed there. */
	let handedDocuments = $state<{ name: string; hash: string }[]>([]);
	const handedLabel = $derived(
		handedDocuments.length === 0 ? '' : handedDocuments.length === 1 ? handedDocuments[0].name || t('verify.hash_unnamed') : t('file.several', { count: handedDocuments.length })
	);
	const documentNames = $derived([...handedDocuments.map((d) => d.name || d.hash.slice(0, 12) + '…'), ...documentFiles.map((f) => f.name)]);
	let quorum = $state<number | null>(null);
	// Network checks, each separately; on by default (the page's CSP allows exactly these hosts).
	let checkBeacon = $state(true);
	let checkAnchor = $state(true);
	/** The part being checked right now; null when nothing runs. */
	let running = $state<Part | null>(null);
	let verifying = $state(false);
	let pin = $state(true);
	let busy = $state(false);
	let error = $state('');
	let message = $state('');
	let report = $state<Report | null>(null);

	const PARTS: Part[] = ['document', 'batch', 'lower', 'upper', 'window', 'beacon', 'anchor', 'service'];
	const SYMBOL = { ok: '✓', fail: '✕', info: '·' } as const;

	// A receipt handed over from the stamp panel is loaded and verified at once.
	$effect(() => {
		const handed = app.handover;
		if (!handed) return;
		app.handover = null;
		const unwrapped = unwrapReceiptFile(handed.file);
		receiptInput = unwrapped.receipt;
		salt = unwrapped.salt;
		namedInFile = unwrapped.documents;
		receiptName = handed.savedAs;
		handedDocuments = handed.documents;
		void run().then(() => (message = t('verify.handed', { name: shortName(handed.savedAs, 40) })));
	});

	async function loadReceipt(file: File | undefined) {
		report = null;
		error = message = '';
		if (!file) return;
		try {
			const unwrapped = unwrapReceiptFile(JSON.parse(await file.text()));
			receiptInput = unwrapped.receipt;
			salt = unwrapped.salt;
			namedInFile = unwrapped.documents;
			receiptName = file.name;
			handedDocuments = [];
		} catch {
			receiptInput = null;
			error = t('verify.error.json');
			return;
		}
		// Loading a receipt is the request to check it.
		void run();
	}

	/** Choosing the stamped files re-checks a loaded receipt with them. */
	function loadDocuments(chosen: File[]) {
		documentFiles = chosen;
		handedDocuments = [];
		if (receiptInput !== null) void run();
	}

	/**
	 * The verifier's trust: this service's signed trust document (authorities, operators,
	 * pinned anchors, beacon chain, block explorers), checked against its signature first.
	 */
	async function trustOptions() {
		const { trustListOf, verifierSourcesOf, verifySignedTrust } = await import('#lib/core/trust.ts');
		const signed = await fetch('/api/v1/trust').then((r) => (r.ok ? r.json() : Promise.reject(new Error('trust document unavailable'))));
		const document = await verifySignedTrust(signed);
		return { trust: trustListOf(document), sources: verifierSourcesOf(document) };
	}

	/** A run asked for while one is going: the current one finishes, then one more runs with the new input. */
	let again = false;
	async function run() {
		if (verifying) return void (again = true);
		error = message = '';
		if (receiptInput === null) return void (error = t('verify.error.receipt'));
		// The previous result stays until the first new one replaces it: nothing blinks.
		busy = verifying = true;
		try {
			const { verifyReceipt } = await import('#lib/core/verify.ts');
			const files = [...handedDocuments.map((d) => ({ name: d.name, hash: d.hash })), ...(await Promise.all(documentFiles.map(async (f) => ({ name: f.name, hash: await hashFile(f) }))))];
			const documentHashes = files.map((f) => f.hash);
			given = files;
			report = await verifyReceipt($state.snapshot(receiptInput), {
				...(await trustOptions()),
				quorum: quorum ?? undefined,
				documentHashes,
				salt: salt ?? undefined,
				serviceKey: pin ? app.service?.public_key : undefined,
				online: checkBeacon || checkAnchor ? { fetch: (url, init) => fetch(url, init), beacon: checkBeacon, anchor: checkAnchor } : undefined,
				// Every result shows as soon as it is known; `running` marks the part being checked.
				onProgress: (partial, part) => {
					report = partial;
					running = part;
				}
			});
		} catch (e) {
			report = null;
			error = (e as Error).message;
		} finally {
			busy = verifying = false;
			running = null;
			if (again) {
				again = false;
				void run();
			}
		}
	}

	async function upgrade() {
		busy = true;
		error = message = '';
		try {
			const response = await fetch('/api/v1/receipts/upgrade', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receipt: receiptInput }) });
			const body = await response.json();
			if (!response.ok) throw new Error(body.detail ?? body.title);
			if (body.anchored) {
				receiptInput = body.receipt;
				download(receiptName || 'receipt.json', salt ? { timecassie: 1, receipt: body.receipt, blinding: { salt } } : body.receipt);
				message = t('verify.upgraded');
				await run();
			} else message = t('verify.not_yet');
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	/**
	 * Each hash of the receipt and what ties it to the visitor: `proven` when a given file
	 * (salted with the receipt file's salt) produced it, `named` when the receipt file only
	 * names the file it came from.
	 */
	const hashRows = $derived.by(() => {
		if (!report?.receipt) return [];
		const blindedOf = new Map(report.checks.filter((c) => c.blinding).map((c) => [c.blinding!.file_hash, c.blinding!.blinded]));
		const proven = new Map(given.map((f) => [blindedOf.get(f.hash) ?? f.hash, f.name]));
		const matched = new Set(report.checks.filter((c) => c.code === 'document_match').map((c) => String(c.params?.hash)));
		const named = new Map(namedInFile.map((d) => [d.hash, d.name]));
		const fileOf = new Map(report.checks.filter((c) => c.blinding).map((c) => [c.blinding!.blinded, c.blinding!.file_hash]));
		return report.receipt.hashes.map((leaf) => ({
			hash: leaf.hash,
			position: leaf.index + 1,
			proven: matched.has(leaf.hash) ? (proven.get(leaf.hash) ?? '') : null,
			named: named.get(leaf.hash) ?? null,
			/** The plain SHA-256 of the visitor's file behind this hash (salted, or the same value). */
			fileHash: matched.has(leaf.hash) ? (fileOf.get(leaf.hash) ?? leaf.hash) : null
		}));
	});
	/** The hash the diagram follows: the one the visitor's file proves, else the named one, else the first. */
	const followed = $derived.by(() => {
		const row = hashRows.find((r) => r.proven !== null) ?? hashRows.find((r) => r.named !== null) ?? hashRows[0];
		if (!row) return null;
		const step = report?.checks.find((c) => c.blinding?.blinded === row.hash)?.blinding;
		const fileHash = step?.file_hash ?? (row.proven !== null ? row.hash : null);
		const fileName = row.proven !== null ? row.proven || null : row.named;
		return { hash: row.hash, fileHash, fileName };
	});
	const checksOf = (part: Part): Check[] => report?.checks.filter((c) => c.part === part) ?? [];
	/** ok / fail / info when done; running while checked; waiting until its turn. */
	/** Finished, valid, and no check failed: the window is proven. */
	const proven = $derived(!verifying && report !== null && report.valid && report.window !== null && !report.checks.some((c) => c.status === 'fail'));
	/** The timestamp shown: the middle of the window, and half its width as tolerance (seconds). */
	const middle = $derived(report?.window ? Math.floor((report.window.not_before_ms + report.window.not_after_ms) / 2) : 0);
	const half = $derived(report?.window ? ((report.window.not_after_ms - report.window.not_before_ms) / 2000).toFixed(3) : '0');
	/** A valid receipt checked without the stamped file: its hashes are fine, but not tied to a file. */
	const unmatched = $derived(!verifying && report !== null && given.length === 0);
	const partStatus = (part: Part) => {
		if (verifying && running === part) return 'running';
		if (verifying && (running === null || PARTS.indexOf(part) > PARTS.indexOf(running))) return 'waiting';
		if (part === 'document' && unmatched && !checksOf(part).some((c) => c.status === 'fail')) return 'warn';
		return checksOf(part).some((c) => c.status === 'fail') ? 'fail' : checksOf(part).some((c) => c.status === 'ok') ? 'ok' : 'info';
	};
	const text = (c: Check) => t(`check.${c.code}`, { ...c.params, ...(c.params?.reason ? { reason: t(`token.reason.${c.params.reason}`) } : {}) });
	const commands = $derived(report?.receipt ? manualCommands(report.receipt, location.origin) : null);
</script>

<div class="grid cols-2">
	<div class="field">
		<span class="label">{t('verify.receipt')}</span>
		<FileField id="receipt" label={t('file.choose')} accept="application/json,.json" current={receiptName} onfile={(f) => loadReceipt(f ?? undefined)} />
	</div>
	<div class="field">
		<span class="label">{t('verify.document')}</span>
		<!-- Files handed over from the Stamp page show in the field itself, like the receipt file. -->
		<FileField id="document" label={t('file.choose')} multiple current={handedLabel} onfiles={loadDocuments} />
	</div>
	<div class="field row">
		<label for="vquorum" style="margin: 0">{t('verify.quorum')}</label>
		<input id="vquorum" type="number" min="1" max="16" bind:value={quorum} />
		<small style="flex: 1 1 200px">{t('verify.quorum_hint')}</small>
	</div>
	<div class="field">
		<label class="inline" style="margin-bottom: 10px">
			<input type="checkbox" bind:checked={checkBeacon} />
			<span>{t('verify.online_beacon')}<br /><small>{t('verify.online_beacon_hint')}</small></span>
		</label>
		<label class="inline" style="margin-bottom: 10px">
			<input type="checkbox" bind:checked={checkAnchor} />
			<span>{t('verify.online_anchor')}<br /><small>{t('verify.online_anchor_hint')}</small></span>
		</label>
		<label class="inline"><input type="checkbox" bind:checked={pin} /><span>{t('verify.pin')}</span></label>
	</div>
</div>
<div class="row">
	<button class="primary" type="button" disabled={busy} onclick={run}>{busy ? t('verify.working') : t('verify.submit')}</button>
	{#if report?.anchor.state === 'pending'}<button type="button" disabled={busy} onclick={upgrade}>{t('verify.upgrade')}</button>{/if}
	{#if error}<span class="status-fail" role="alert">{error}</span>{/if}
	{#if message}<span>{message}</span>{/if}
</div>

{#if report?.receipt}
	<!-- Drawn as soon as the receipt is read, so nothing below moves: placeholders while
	     checking, the timestamp when no check failed, a short refusal otherwise. -->
	<div class="stamped {verifying ? 'pending' : proven ? (unmatched ? 'unmatched' : 'matched') : 'failed'}" role="region" aria-labelledby="stamped-title" aria-busy={verifying}>
		{#if verifying}
			<h3 id="stamped-title" class="card-title"><span class="ph short">{t('verify.ph.computing')}</span></h3>
			<div class="moment"><span class="ph time-ph">{t('verify.stamped.pending')}</span></div>
		{:else if proven && report.window}
			<h3 id="stamped-title" class="card-title">
				✓ {unmatched ? t('verify.stamped.hashes', { count: report.receipt.hashes.length }) : followed?.fileName ? t('verify.stamped.file', { name: shortName(followed.fileName, 40) }) : t('verify.stamped.hash')}
			</h3>
			<div class="moment">
				<Time ms={middle} large />
				<span class="tolerance">± {half} s</span>
			</div>
			<p class="hint">
				{t('verify.stamped.explain', { half })}
				{#if unmatched}<strong>{t('verify.stamped.add_file')}</strong>{/if}
			</p>
		{:else}
			<h3 id="stamped-title" class="card-title">✕ {t('verify.stamped.none')}</h3>
			<p class="hint">{t('verify.stamped.none_explain')}</p>
		{/if}
	</div>
{/if}
{#if report?.receipt && followed}
	<ChainDiagram
		receipt={report.receipt}
		imprints={report.imprints}
		leafHash={followed.hash}
		fileName={followed.fileName}
		fileHash={followed.fileHash}
		{salt}
		stateOf={(part) => partStatus(part) as NodeState}
	/>
{/if}
{#if report}
	<div class="verdict note {verifying ? '' : !report.valid ? 'bad' : unmatched ? 'warn' : 'ok'}" aria-live="polite" aria-busy={verifying}>
		{#if verifying}
			<strong class="checking"><span class="spinner" aria-hidden="true"></span>{t('verify.checking', { part: running ? t(`part.${running}`) : '…' })}</strong>
		{:else}
			<strong class={!report.valid ? 'status-fail' : unmatched ? 'status-warn' : 'status-ok'}>{!report.valid ? `✕ ${t('verify.invalid')}` : unmatched ? `✓ ${t('verify.valid_no_file')}` : `✓ ${t('verify.valid')}`}</strong>
		{/if}
		{#if report.receipt}
			<p>{t('verify.summary', { count: report.receipt.hashes.length })}</p>
			<p class="status-line">
				{#if verifying}<span class="ph">{t('verify.ph.computing')}</span>
				{:else if unmatched && report.valid}<strong>{t('verify.no_file', { count: report.receipt.hashes.length })}</strong>
				{:else if salt}{t('verify.salted')}{/if}
			</p>
			<ul class="hashes">
				{#each hashRows as row (row.hash)}
					<!-- The same two lines for every hash: the file (or a placeholder), then the stamped value. -->
					<li class:proven={row.proven !== null} class:named={row.proven === null && row.named !== null}>
						<dl class="kv pair">
							{#if row.proven !== null && row.fileHash}
								<dt class="file" title={row.proven}>✓ {shortName(row.proven || t('verify.hash_unnamed'), 28)}</dt>
								<dd class="hash">{row.fileHash}</dd>
							{:else}
								<dt class:file-named={row.named !== null} title={row.named ?? undefined}>{row.named !== null ? shortName(row.named, 28) : t('verify.pair.file_label')}</dt>
								<dd><span class="ph">{verifying && given.length > 0 ? t('verify.ph.computing') : row.named !== null ? t('verify.ph.add_file') : t('verify.ph.not_given')}</span></dd>
							{/if}
							<dt>{salt ? t('verify.pair.stamped_salted') : t('verify.pair.stamped_same')} <small class="where">· {t('verify.hash_position', { position: row.position, size: report.receipt.tree.size })}</small></dt>
							<dd class="hash">{row.hash}</dd>
						</dl>
					</li>
				{/each}
			</ul>
			<div class="grid cols-2">
				<div><small>{t('result.not_before')}</small><br />{#if report.window}<Time ms={report.window.not_before_ms} large />{:else}<span class="ph time-ph">{verifying ? t('verify.ph.computing') : t('verify.ph.no_window')}</span>{/if}</div>
				<div><small>{t('result.not_after')}</small><br />{#if report.window}<Time ms={report.window.not_after_ms} large />{:else}<span class="ph time-ph">{verifying ? t('verify.ph.computing') : t('verify.ph.no_window')}</span>{/if}</div>
			</div>
			<p class="hint" style="margin: 10px 0 0">
				{#if report.window}
					{t('verify.confirmed', { lower: report.operators.lower, upper: report.operators.upper, qlower: report.qualified.lower, qupper: report.qualified.upper, quorum: report.window.quorum })}
				{:else}
					<span class="ph">{verifying ? t('verify.ph.computing') : t('verify.ph.no_window')}</span>
				{/if}
			</p>
		{:else}
			{#each checksOf('format') as c (c.code)}<p>{text(c)}</p>{/each}
		{/if}
	</div>

	{#if report.receipt}
		<div class="parts">
			{#each PARTS as part, index (part)}
				<article class="panel part {partStatus(part)}">
					<header>
						<span class="step">{index + 1}</span>
						<div>
							<strong class="card-title">{t(`part.${part}`)}</strong>
							{#if partStatus(part) === 'running'}<span class="state running"><span class="spinner" aria-hidden="true"></span>{t('verify.part_running')}</span>{:else if partStatus(part) === 'waiting'}<span class="state">{t('verify.part_waiting')}</span>{/if}
							<p class="hint">{t(`part.${part}.attests`)}</p>
						</div>
					</header>
					<ul>
						{#if part === 'batch' && report.receipt}
							<li class="root">
								<span class="symbol" aria-hidden="true">⌂</span>
								<div>{t('verify.batch.root', { size: report.receipt.tree.size })}<span class="hash">{report.receipt.tree.root}</span></div>
							</li>
							<!-- Every hash of the receipt, known from the start; its check fills in when done. -->
							{#each report.receipt.hashes as leaf (leaf.hash)}
								{@const c = checksOf('batch').find((x) => x.params?.hash === leaf.hash)}
								<li>
									<span class="status-{c?.status ?? 'info'} symbol">{c ? SYMBOL[c.status] : '…'}</span>
									<div>
										{#if c}{text(c)}{:else}<span class="ph">{t('verify.ph.computing')}</span>{/if}
										<span class="hash">{leaf.hash}</span>
									</div>
								</li>
							{/each}
						{/if}
						{#each part === 'batch' ? checksOf(part).filter((x) => !x.params?.hash) : checksOf(part) as c, i (i)}
							<li>
								<span class="status-{c.status} symbol">{SYMBOL[c.status]}</span>
								<div>
									{#if c.authority}
										<strong>{app.authorities.find((a) => a.id === c.authority)?.name ?? c.authority}</strong>
										<span class="hint mono">({c.authority})</span>
									{/if}
									{text(c)}
									{#if c.part === 'service' && c.params?.key}<span class="hash">{c.params.key}</span>{/if}
									{#if c.code === 'document_not_given' && report.receipt}
										{#each report.receipt.hashes as h (h.hash)}<span class="hash">{h.hash}</span>{/each}
									{/if}
									{#if c.code === 'document_salted' && salt}
										<dl class="kv salt">
											<dt>{t('salt.file')}</dt>
											<dd><span class="ph">{t('verify.ph.add_file')}</span></dd>
											<dt>{t('salt.salt')}</dt>
											<dd class="hash">{salt}</dd>
											<dt>{t('salt.blinded')}</dt>
											<dd><span class="ph">{t('verify.ph.add_file')}</span></dd>
										</dl>
									{/if}
									{#if c.blinding}
										<dl class="kv salt">
											<dt>{t('salt.file')}{#if documentNames[i]} <small title={documentNames[i]}>({shortName(documentNames[i], 24)})</small>{/if}</dt>
											<dd class="hash">{c.blinding.file_hash}</dd>
											<dt>{t('salt.salt')}</dt>
											<dd class="hash">{c.blinding.salt}</dd>
											<dt>{t('salt.blinded')}</dt>
											<dd class="hash">{c.blinding.blinded}</dd>
										</dl>
										<small class="hint mono">SHA-256("timecassie/v1/blind\0" ‖ salt ‖ SHA-256(file))</small>
									{/if}
									{#if c.token}
										<br /><Time ms={c.token.time_ms} />
										<details>
											<summary class="hint">{c.token.signer.split(', ').find((p) => p.startsWith('CN='))?.slice(3) ?? c.token.signer}</summary>
											<dl class="kv">
												<dt>{t('token.signer')}</dt>
												<dd>{c.token.chain.join(' ← ')}</dd>
												<dt>{t('token.algorithm')}</dt>
												<dd>{c.token.algorithm}</dd>
												<dt>{t('token.policy')}</dt>
												<dd class="mono">{c.token.policy}</dd>
												<dt>{t('token.serial')}</dt>
												<dd class="mono">{c.token.serial}</dd>
												<dt>{t('token.resolution')}</dt>
												<dd>{c.token.resolution_ms === 1000 ? '1 s' : `${c.token.resolution_ms} ms`}</dd>
												<dt>{t('token.accuracy')}</dt>
												<dd>
													{typeof c.params?.accuracy_ms === 'number' ? accuracyText(c.params.accuracy_ms) : t('token.accuracy_none')}
													<small>({t(`clock.source.${c.params?.accuracy_source ?? 'none'}`)})</small>
												</dd>
											</dl>
											{#if c.token.qualified_statement}<span class="badge qualified">{t('token.qualified')}</span>{/if}
										</details>
									{:else if c.params?.time_ms}
										<br /><Time ms={Number(c.params.time_ms)} />
									{/if}
								</div>
							</li>
						{/each}
					</ul>
				</article>
			{/each}
		</div>
		<p class="hint">{t('verify.trust_note')}</p>

		{#if commands}
			<details class="manual">
				<summary><strong>{t('verify.manual.title')}</strong></summary>
				<p class="hint">{t('verify.manual.intro')}</p>
				<h3>{t('verify.manual.batch')}</h3>
				<Code text={commands.batch} />
				<h3>{t('verify.manual.imprints')}</h3>
				<Code text={commands.imprints} />
				<h3>{t('verify.manual.token')}</h3>
				<Code text={commands.token} />
				<p class="hint">{t('verify.manual.token_note')}</p>
				<h3>{t('verify.manual.service')}</h3>
				<Code text={commands.service} />
				{#if commands.anchor}
					<h3>{t('verify.manual.anchor')}</h3>
					<Code text={commands.anchor} />
				{/if}
			</details>
		{/if}
	{/if}
{/if}

<style>
	.verdict {
		margin: 22px 0 18px;
		padding: 18px 20px;
	}
	.verdict > strong {
		display: block;
		font: 600 var(--fs-body)/1.35 var(--display);
	}
	.verdict p {
		margin: 6px 0 12px;
	}
	.parts {
		display: grid;
		gap: 14px;
		margin-bottom: 12px;
	}
	.part {
		border-left: 4px solid var(--line);
	}
	.part.ok {
		border-left-color: var(--ok);
	}
	.part.fail {
		border-left-color: var(--bad);
	}
	.status-warn {
		color: var(--warn);
	}
	/* Each check line: its symbol, then a column taking the rest, so hashes centre in it. */
	/* Hashes in the numbered cards span the card's full width (the list is indented by
	   42px + the ✓ column + its gap), so they centre on the card like everywhere else. */
	.part li :global(.hash),
	.part li :global(.ph) {
		margin-left: calc(-42px - 1em - 10px);
		width: calc(100% + 42px + 1em + 10px);
	}
	.part li :global(.ph) {
		width: min(64ch, calc(100% + 42px + 1em + 10px));
		margin-right: auto;
		margin-left: max(calc(-42px - 1em - 10px), calc((100% - 64ch - 42px - 1em - 10px) / 2));
	}
	.part li > div {
		flex: 1;
		min-width: 0;
	}
	.part.warn {
		border-left-color: var(--warn);
	}
	.part.running {
		border-left-color: var(--signal);
	}
	.part.waiting {
		opacity: 0.55;
	}
	.state {
		margin-left: 10px;
		font-size: var(--fs-s);
		color: var(--muted);
	}
	.state.running {
		color: var(--signal);
	}
	.checking {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		height: 1.25em;
	}
	.spinner {
		display: inline-block;
		width: 0.9em;
		height: 0.9em;
		margin-right: 6px;
		vertical-align: -0.1em;
		border: 2px solid currentColor;
		border-right-color: transparent;
		border-radius: 50%;
		animation: spin 0.8s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.spinner {
			animation: none;
			border-right-color: currentColor;
			opacity: 0.6;
		}
	}
	.part header {
		display: flex;
		gap: 14px;
		align-items: flex-start;
	}
	.part header p {
		margin: 2px 0 0;
		max-width: 78ch;
	}
	.step {
		flex: none;
		width: 28px;
		height: 28px;
		display: grid;
		place-items: center;
		border-radius: 50%;
		background: var(--signal);
		color: var(--on-signal);
		font-weight: 600;
		font-size: var(--fs-s);
	}
	ul {
		list-style: none;
		margin: 12px 0 0 42px;
		padding: 0;
	}
	li {
		display: flex;
		gap: 10px;
		padding: 7px 0;
		border-top: 1px solid var(--line);
	}
	.symbol {
		font-weight: 600;
		width: 1em;
		flex: none;
	}
	details summary {
		cursor: pointer;
	}
	.manual {
		margin-top: 20px;
	}
	.label {
		font-weight: 600;
		display: block;
		margin-bottom: 6px;
	}
	.stamped {
		margin: 22px 0 6px;
		padding: 18px 22px 14px;
		border-radius: var(--radius);
		border: 1px solid var(--line);
		border-left: 4px solid var(--ok);
		background: color-mix(in srgb, var(--ok) 7%, var(--raised));
	}
	.stamped {
		min-height: 180px;
	}
	/* One slot for the sentence about file or salt: the same height in every state. */
	.status-line {
		min-height: 3.2em;
	}
	.stamped.pending {
		border-left-color: var(--signal);
		background: var(--raised);
	}
	.stamped.failed {
		border-left-color: var(--bad);
		background: color-mix(in srgb, var(--bad) 6%, var(--raised));
	}
	.stamped.failed h3 {
		color: var(--bad);
	}
	.ph.short {
		display: inline-block;
		width: auto;
		min-width: 18ch;
	}
	/* Same height as a large <Time>: three rows. */
	.ph.time-ph {
		display: flex;
		align-items: center;
		justify-content: center;
		width: min(32ch, 100%);
		margin: 0;
		height: 4.5em;
	}
	.stamped.unmatched {
		border-left-color: var(--warn);
		background: color-mix(in srgb, var(--warn) 7%, var(--raised));
	}
	.stamped h3 {
		margin: 0 0 14px;
		font-family: var(--display);
		font-size: 1em;
		overflow-wrap: anywhere;
	}
	.stamped.matched h3 {
		color: var(--ok);
	}
	.stamped.unmatched h3 {
		color: var(--warn);
	}
	.moment {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 6px 18px;
	}
	.tolerance {
		font: 600 var(--fs-body) var(--mono);
		color: var(--signal);
	}
	.stamped p {
		margin: 12px 0 0;
	}
	.hashes {
		list-style: none;
		margin: 4px 0 14px;
		padding: 0;
		display: grid;
		gap: 4px;
	}
	.hashes li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 12px;
		padding: 4px 8px;
		border-radius: var(--radius-small);
		border-left: 3px solid transparent;
		color: var(--muted);
	}
	/* A hash that is not there (yet): same place and width as a hash, plainly marked. */
	.pair dt.file-named {
		color: var(--signal);
		font-weight: 600;
	}
	.pair {
		flex-basis: 100%;
		margin: 2px 0 0;
	}
	.pair dt.file {
		color: var(--ok);
		font-weight: 600;
	}
	.hashes .where {
		font-size: var(--fs-s);
		color: var(--muted);
	}
	.hashes li.proven {
		color: var(--ink);
		border-left-color: var(--ok);
		background: color-mix(in srgb, var(--ok) 12%, transparent);
	}
	.hashes li.named {
		color: var(--ink);
		border-left-color: var(--signal);
		background: color-mix(in srgb, var(--signal) 8%, transparent);
	}
	.tag {
		font-size: var(--fs-s);
		font-weight: 600;
		color: var(--signal);
	}
	.tag.ok {
		color: var(--ok);
	}
	.salt {
		margin: 6px 0 2px;
	}
	.salt > dt {
		max-width: 16em;
	}
</style>
