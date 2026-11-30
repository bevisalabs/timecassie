/**
 * Opt-in end-to-end check of the page in a real browser, against a running server and the
 * real timestamp authorities:
 *
 *   npm run build && PORT=3210 node build &
 *   node tests/e2e/browser.ts http://127.0.0.1:3210 [screenshot-dir]
 *
 * Needs `chromium` on the PATH. Drives it through the DevTools protocol with Node's
 * built-in WebSocket, so no browser automation package is required.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:3210';
const shots = process.argv[3];
const port = 9333 + Math.floor(Math.random() * 500);
// Browser profile and downloads live in throw-away folders, removed at the end.
const profile = mkdtempSync(join(tmpdir(), 'tc-e2e-'));
const downloads = mkdtempSync(join(tmpdir(), 'timecassie-e2e-'));
const chrome = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1280,1000', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
	if (!ok) failed++;
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
};

try {
	let target: { webSocketDebuggerUrl: string } | undefined;
	for (let i = 0; i < 50 && !target; i++) {
		await sleep(200);
		target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((t: { type: string }) => t.type === 'page'), () => undefined);
	}
	if (!target) throw new Error('chromium did not start');
	const ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
	let id = 0;
	const waiting = new Map<number, (v: any) => void>();
	const errors: string[] = [];
	ws.onmessage = (m) => {
		const msg = JSON.parse(String(m.data));
		if (msg.id) waiting.get(msg.id)?.(msg.result ?? msg);
		if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
		if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push(msg.params.entry.text);
	};
	const send = (method: string, params: object = {}): Promise<any> => new Promise((resolve) => (waiting.set(++id, resolve), ws.send(JSON.stringify({ id, method, params }))));
	const js = async (expression: string) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;
	const until = async (expression: string, ms = 30_000) => {
		for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await js(expression)) return true;
		return false;
	};
	const shot = async (name: string) => {
		if (!shots) return;
		const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1280, height: await js('document.documentElement.scrollHeight'), scale: 0.6 } });
		writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
	};

	// Downloads land in a throw-away folder, so the test can see the saved receipt.
	await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
	await send('DOM.enable');
	await send('Runtime.enable');
	await send('Log.enable');
	await send('Page.enable');
	const go = async (path: string, ready: string) => {
		await send('Page.navigate', { url: base + path });
		return until(ready);
	};
	const clickTab = async (href: string) => js(`document.querySelector('nav.tabs a[href="${href}"]').click()`);

	// One page: inputs, the authority list with quick picks, the action bar
	check('the footer shows the program version', await until(`/Version [0-9][0-9A-Za-z.+_-]*-[0-9]+-[0-9a-f]{7}/.test(document.querySelector('footer')?.innerText ?? '')`, 10_000) || (await go('/', `/Version [0-9][0-9A-Za-z.+_-]*-[0-9]+-[0-9a-f]{7}/.test(document.querySelector('footer')?.innerText ?? '')`)));
	check('stamp page loads with the authority list', await go('/', `!!document.querySelector('#hash') && document.querySelectorAll('#authorities tbody tr').length >= 10`));
	const firstWord = await js(`document.querySelector('h1 .word').textContent`);
	await sleep(2800);
	check('headline word changes', (await js(`document.querySelector('h1 .word').textContent`)) !== firstWord && (await js(`document.querySelector('h1').getAttribute('aria-label')`)) === 'Prove a file, a hash or a signature existed.');
	check('the community authorities are preselected', (await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`)) === 'FreeTSA|Sigstore public timestamp authority', await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`));
	check('the Community pick shows as active', (await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.trim() === 'Community')?.getAttribute('aria-pressed')`)) === 'true');
	check('the checklist counts the selection', /2 authorities selected, from 2 operators/.test(await js(`document.querySelector('.actionbar').innerText`)));
	check('without a hash, Stamp is disabled and the checklist says why', (await js(`document.querySelector('.actionbar button.primary').disabled`)) === true && /✕\s*No hash or file given yet/.test(await js(`document.querySelector('.actionbar').innerText`)));
	check('the list has no terms column', !(await js(`[...document.querySelectorAll('thead th')].some((th) => th.textContent.trim() === 'Terms')`)));
	check('unusable authorities are collapsed, with disabled boxes', await js(`(() => { const d = document.querySelector('details.unusable'); return !!d && !d.open && [...d.querySelectorAll('input[type=checkbox]')].every((c) => c.disabled); })()`));
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.trim() === 'All').click()`);
	check('a quick pick ticks the boxes in the list', (await js(`document.querySelectorAll('#authorities tbody input[type=checkbox]:checked').length`)) >= 10);
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.trim() === 'None').click()`);
	check('None clears the list', (await js(`document.querySelectorAll('#authorities tbody input[type=checkbox]:checked').length`)) === 0);
	await js(`(() => { for (const id of ['sslcom', 'georgia']) [...document.querySelectorAll('#authorities tbody tr')].find((r) => r.textContent.includes(id))?.querySelector('input').click(); })()`);
	check('ticking single boxes builds the selection', (await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`)) === 'Georgian Public Service Development Agency TSA|SSL.com Timestamping Unit', await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`));
	check('every file picker is the styled one', (await js(`document.querySelectorAll('input[type=file]:not(.native)').length`)) === 0);
	// A quorum the selection cannot reach is explained, and Stamp is disabled until fixed.
	await js(`(() => { const q = document.querySelector('#quorum'); q.value = '5'; q.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	check('an impossible quorum says why', await until(`/needs 5 independent operators; your selection has 2/.test(document.querySelector('.quorum-why')?.innerText ?? '') && document.querySelector('.actionbar button.primary').disabled`, 3000));
	await js(`(() => { const q = document.querySelector('#quorum'); q.value = '2'; q.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	check('a reachable quorum is ticked again', await until(`!document.querySelector('.quorum-why') && /✓\\s*Quorum 2 reachable/.test(document.querySelector('.actionbar').innerText)`, 3000));
	const hash = 'c0ffee'.padEnd(64, 'a');
	await js(`(() => { const i = document.querySelector('#hash'); i.value = '${hash}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	check('with a hash and a reachable quorum, every prerequisite is ticked and Stamp is enabled', await until(`!document.querySelector('.actionbar button.primary').disabled && document.querySelectorAll('.prereq li.missing').length === 0`, 5000));
	await js(`(() => { const i = document.querySelector('#hash'); i.value = '${hash}'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('form button.primary').click(); })()`);
	check('the receipt opens verified on the Verify tab', await until(`location.pathname === '/verify' && !!document.querySelector('.verdict')`, 60_000));
	check('the Verify tab says where the receipt was saved', await until(`/Receipt saved as receipt-[^ ]+\.json/.test(document.body.innerText)`, 10_000));
	const saved = readdirSync(downloads).filter((f) => /^receipt-.+\.json$/.test(f));
	const savedFile = saved.length ? JSON.parse(readFileSync(join(downloads, saved[0]), 'utf8')) : null;
	check('the receipt file was downloaded, with its salt', savedFile?.timecassie === 1 && /^[0-9a-f]{64}$/.test(savedFile?.blinding?.salt ?? ''), saved.join(', '));
	const verdict = (await js(`document.querySelector('.verdict')?.innerText`)) ?? '';
	check('the stamped hash went through the salt step', (await js(`document.querySelectorAll('dl.salt').length`)) === 1);
	check('a result card above the diagram shows one timestamp inside the window', /Your hash was timestamped[\s\S]*UTC[\s\S]*± [0-9]+\.[0-9]{3} s/.test((await js(`document.querySelector('.stamped')?.innerText`)) ?? '') && (await js(`document.querySelector('.stamped').classList.contains('matched')`)) === true && !/Not before|Not after/.test(await js(`document.querySelector('.stamped').innerText`)));
	check('the verdict card keeps not before and not after', /Not before[\s\S]*Not after/.test(await js(`document.querySelector('.verdict').innerText`)));
	check('the result card comes before the diagram', (await js(`!!(document.querySelector('.stamped').compareDocumentPosition(document.querySelector('figure.chain')) & Node.DOCUMENT_POSITION_FOLLOWING)`)) === true);
	check('the chain diagram shows every step, the salt included, all confirmed', (await js(`document.querySelectorAll('figure.chain g.node').length`)) === 10 && !!(await js(`document.querySelector('figure.chain g.node[aria-label^="Salt:"]')`)) && (await js(`[...document.querySelectorAll('figure.chain g.node')].every((n) => n.classList.contains('ok'))`)) === true);
	await js(`document.querySelector('figure.chain g.node[aria-label^="Binding"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
	check('a step of the diagram shows its exact value', await until(`/SHA-256\\(bind\\)[\\s\\S]*[0-9a-f]{64}/.test(document.querySelector('figure.chain .detail')?.innerText ?? '')`, 3000));
	{
		const heights: number[] = [];
		for (const label of ['Your file', 'Binding', 'Lower edge', 'Seed']) {
			await js(`document.querySelector('figure.chain g.node[aria-label^="${label}"]').dispatchEvent(new PointerEvent('pointerenter'))`);
			await sleep(80);
			heights.push(await js(`document.querySelector('.verdict').getBoundingClientRect().top`));
		}
		check('pointing at diagram steps never moves the page below', new Set(heights).size === 1, heights.join(', '));
		const overflowing = await js(`(async () => { const out = []; for (const g of document.querySelectorAll('figure.chain g.node, figure.chain g.path-group')) { g.dispatchEvent(new PointerEvent('pointerenter')); await new Promise((r) => setTimeout(r, 30)); const d = document.querySelector('figure.chain .detail'); if (d.scrollHeight > d.clientHeight + 1) out.push(g.getAttribute('aria-label')?.split(':')[0]); } return out.join(', '); })()`);
		check('the detail panel fits every step without scrolling', overflowing === '', overflowing);
	}
	check('the first card lists the hash, highlighted as yours', (await js(`(() => { const li = document.querySelector('.verdict .hashes li.proven'); return li ? /^[0-9a-f]{64}$/.test(li.querySelector('.hash').textContent) : false; })()`)) === true);
	check('both network checks are on by default', (await js(`[...document.querySelectorAll('input[type=checkbox]')].filter((c) => /drand|Bitcoin anchor/.test(c.closest('label')?.innerText ?? '')).map((c) => c.checked).join()`)) === 'true,true');
	check('verdict is Valid', /Valid/.test(verdict) && !/Not valid/.test(verdict), verdict.split('\n')[0]);
	check('all eight parts are explained', (await js(`document.querySelectorAll('.part').length`)) === 8);
	check('no part failed', (await js(`document.querySelectorAll('.part.fail').length`)) === 0);
	check('a salted receipt says so in the overview', /Salted/.test(verdict), verdict.split('\n').slice(0, 3).join(' / '));
	await shot('2-verified.png');
	// Results show while the rest is still being checked.
	await js(`[...document.querySelectorAll('button.primary')].find((b) => b.textContent.trim() === 'Verify').click()`);
	check('parts show their state while checking', await until(`!!document.querySelector('.part.running') || /Checking/.test(document.querySelector('.verdict')?.innerText ?? '')`, 10_000));
	check('verification completes again', await until(`!document.querySelector('.part.running, .part.waiting') && /Valid/.test(document.querySelector('.verdict')?.innerText ?? '')`, 60_000));

	// A very long file name is shortened in the middle next to the hashes; the full name stays in the title.
	const longName = 'quarterly-financial-statement-of-the-holding-and-all-subsidiaries-final-signed-version-2026.pdf';
	writeFileSync(join(downloads, longName), 'long name test ' + Date.now());
	await go('/', `document.querySelectorAll('#authorities tbody tr').length >= 10`);
	const { root } = await send('DOM.getDocument');
	const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
	await send('DOM.setFileInputFiles', { nodeId, files: [join(downloads, longName)] });
	await until(`/^[0-9a-f]{64}$/.test(document.querySelector('#hash').value)`, 10_000);
	await js(`document.querySelector('.actionbar button.primary').click()`);
	check('long file: verified on the Verify tab', await until(`location.pathname === '/verify' && /Valid/.test(document.querySelector('.verdict')?.innerText ?? '') && !document.querySelector('.part.running')`, 60_000));
	const shown = await js(`(() => { const s = document.querySelector('dl.salt dt small'); return s ? [s.textContent, s.title] : null; })()`);
	check('after a stamp, both file fields show their file', await until(`(() => { const names = [...document.querySelectorAll('input[type=file]')].map((i) => i.parentElement.querySelector('.name')?.textContent ?? ''); return names.length === 2 && names.every((n) => n && !/No file chosen/.test(n)) && /quarterly-fin/.test(names[1]); })()`, 5000), await js(`[...document.querySelectorAll('input[type=file]')].map((i) => i.parentElement.querySelector('.name')?.textContent).join(' | ')`));
	check('long file name is shortened next to the hashes', !!shown && shown[0].length <= 28 && shown[0].includes('…') && shown[0].endsWith('.pdf)') && shown[1] === longName, shown?.[0]);
	await shot('8-long-name.png');

	// Loading files starts the check: no button press.
	const receiptFile = readdirSync(downloads).find((f) => f.startsWith('receipt-quarterly'));
	// Wait for the running app (the service key is loaded in the browser), not just the server-rendered field.
	await go('/verify', `!!document.querySelector('#receipt') && /Service key/.test(document.querySelector('footer')?.innerText ?? '')`);
	const setFile = async (selector: string, path: string) => {
		const { root: r } = await send('DOM.getDocument');
		const { nodeId: n } = await send('DOM.querySelector', { nodeId: r.nodeId, selector });
		await send('DOM.setFileInputFiles', { nodeId: n, files: [path] });
	};
	await setFile('#receipt', join(downloads, receiptFile ?? 'missing.json'));
	// The layout is drawn at once and does not move while the checks finish.
	await until(`!!document.querySelector('.verdict') && document.querySelectorAll('.part').length === 8`, 30_000);
	const early = await js(`[document.querySelector('.verdict').getBoundingClientRect().top + scrollY, document.querySelector('.parts').getBoundingClientRect().top + scrollY].map(Math.round).join()`);
	await until(`!document.querySelector('.part.running, .part.waiting')`, 60_000);
	await sleep(300);
	const late = await js(`[document.querySelector('.verdict').getBoundingClientRect().top + scrollY, document.querySelector('.parts').getBoundingClientRect().top + scrollY].map(Math.round).join()`);
	check('the layout does not move while verifying', early === late, `${early} → ${late}`);
	check('a loaded receipt is checked at once', await until(`/valid/i.test(document.querySelector('.verdict')?.innerText ?? '') && !document.querySelector('.part.running, .part.waiting')`, 60_000), receiptFile);
	check('without the file, the first card is orange and says the file is missing', (await js(`document.querySelector('.verdict').classList.contains('warn')`)) && /file not matched yet[\s\S]*Add the stamped file/.test(await js(`document.querySelector('.verdict').innerText`)));
	check('without the file, the diagram marks the file step orange', (await js(`document.querySelector('figure.chain g.node[aria-label^="Your file"]')?.classList.contains('warn')`)) === true);
	check('without the file, the salt step shows the salt and placeholders', (await js(`(() => { const dl = document.querySelector('.part dl.salt'); return !!dl && dl.querySelectorAll('.ph').length === 2 && /[0-9a-f]{64}/.test(dl.innerText); })()`)) === true);
	check('card 1 is called Hash and marked orange', (await js(`(() => { const p = document.querySelector('.part'); return p.classList.contains('warn') && /^Hash/.test(p.querySelector('header strong').textContent); })()`)) === true);
	check('without the file, the named row shows the name and a placeholder for its hash', /quarterly-fin[\s\S]*add the file to compute its SHA-256/.test((await js(`document.querySelector('.verdict .hashes li.named')?.innerText`)) ?? ''), await js(`document.querySelector('.verdict .hashes')?.innerText`));
	check('without the file, the result card is orange and asks for it', await until(`!!document.querySelector('.stamped.unmatched') && /Add the stamped file/.test(document.querySelector('.stamped').innerText)`, 10_000), await js(`(document.querySelector('.stamped')?.className ?? 'no card') + ' | ' + [...document.querySelectorAll('.part')].filter((p) => p.classList.contains('fail')).map((p) => p.innerText.split('\\n')[0]).join(',')`));
	await setFile('#document', join(downloads, longName));
	check('choosing the stamped file re-checks with the salt step', await until(`document.querySelectorAll('dl.salt').length === 1 && /Valid/.test(document.querySelector('.verdict')?.innerText ?? '')`, 60_000));
	check('with the file, the result card names it', await until(`/quarterly-fin.*was timestamped/.test(document.querySelector('.stamped.matched')?.innerText ?? '')`, 10_000));
	check('with the file, the first card is green', (await js(`document.querySelector('.verdict').classList.contains('ok')`)) === true);
	check('the proven row shows the file name next to its hash, then the stamped hash', /✓ quarterly-fin[^\n]*\s+[0-9a-f]{64}[\s\S]*Stamped, with salt[^\n]*\s+[0-9a-f]{64}/.test((await js(`document.querySelector('.verdict .hashes li.proven')?.innerText`)) ?? ''), await js(`document.querySelector('.verdict .hashes li.proven')?.innerText`));
	{
		const centres = await js(`[...document.querySelectorAll('.hash, .ph:not(.time-ph):not(.short)')].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => Math.round(r.left + r.width / 2))`);
		check('every hash on the page is centred on the same axis', Math.max(...centres) - Math.min(...centres) <= 2, [...new Set(centres)].join(','));
	}
	check('the service card shows its key in the hash style', /^[0-9a-f]{64}$/.test((await js(`[...document.querySelectorAll('.part')].find((x) => /^Service/.test(x.querySelector('header strong').textContent))?.querySelector('.hash')?.textContent`)) ?? ''));
	check('the batch card shows the root and every hash', (await js(`(() => { const p = [...document.querySelectorAll('.part')].find((x) => /^Batch/.test(x.querySelector('header strong').textContent)); return /[0-9a-f]{64}/.test(p.querySelector('li.root').innerText) && p.querySelectorAll('.hash').length >= 2; })()`)) === true);
	check('with the file, the hash is proven yours', /✓ quarterly-fin/.test((await js(`document.querySelector('.verdict .hashes li.proven')?.innerText`)) ?? ''), await js(`document.querySelector('.verdict .hashes')?.innerText`));
	{
		// A receipt whose window was edited: no result card, the verdict shows the failure.
		const tampered = JSON.parse(readFileSync(join(downloads, receiptFile ?? 'missing.json'), 'utf8'));
		tampered.receipt.window.not_before_ms -= 3_600_000;
		writeFileSync(join(downloads, 'tampered.json'), JSON.stringify(tampered));
		await setFile('#receipt', join(downloads, 'tampered.json'));
		check('a tampered receipt gets no timestamp, in the same place', await until(`/Not valid/.test(document.querySelector('.verdict')?.innerText ?? '') && !document.querySelector('.part.running, .part.waiting')`, 60_000) && !!(await js(`document.querySelector('.stamped.failed')`)) && !(await js(`document.querySelector('.stamped.matched, .stamped.unmatched')`)));
	}
	await shot('9-hash-list.png');

	// Manual request page
	check('request page shows commands for a usable authority', await go('/request?authority=sslcom', `/openssl ts -query/.test(document.body.innerText) && /ts\.ssl\.com/.test(document.body.innerText)`));
	check('request page shows commands for an unavailable authority, with the reason', await go('/request?authority=identrust', `/Unavailable: terms and conditions/.test(document.body.innerText) && /openssl ts -query/.test(document.body.innerText)`));
	check('request page names the weak algorithm', await go('/request?authority=apple', `/Unavailable: weak hashing algorithm/.test(document.body.innerText)`));
	await shot('3-request.png');

	// Details by clicking the name, statistics page
	await go('/', `document.querySelectorAll('#authorities tbody tr').length >= 10`);
	await js(`document.querySelector('#authorities tbody button.name').click()`);
	check('clicking the name opens the details', await until(`!!document.querySelector('tr.detail a[href^="/statistics"]')`, 5000));
	check('statistics draw every checked authority by default', await go('/statistics', `document.querySelectorAll('.overview tbody tr').length >= 10 && document.querySelectorAll('figure.chart').length === 3 && document.querySelectorAll('figure.chart:first-of-type .legend button').length >= 10`));
	await js(`document.querySelector('figure.chart .legend button').dispatchEvent(new PointerEvent('pointerenter'))`);
	check('hovering a service emphasises its line in every chart', (await js(`document.querySelectorAll('figure.chart g.series.focus').length`)) === 3);
	check('deselecting keeps the rest', await go('/statistics?authorities=sslcom,georgia&range=24h', `document.querySelectorAll('.overview tbody tr').length === 2 && document.querySelectorAll('figure.chart').length === 3`));
	check('charts draw lines or points', (await js(`document.querySelectorAll('figure.chart path[d^="M"], figure.chart circle').length`)) >= 2);
	await shot('5-statistics.png');

	// Stated accuracy in the list, quick pick by accuracy, statements in the details
	await go('/', `document.querySelectorAll('#authorities tbody tr').length >= 10`);
	check('accuracy column shows value and source', /±1 s[\s\S]*from its policy/.test(await js(`document.querySelector('#authorities').innerText`)) && /not stated/.test(await js(`document.querySelector('#authorities').innerText`)));
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.trim() === 'All').click()`);
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.includes('500 ms')).click()`);
	check('accuracy filter narrows the pick (All, up to ±500 ms)', (await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`)) === 'Microsoft Public RSA Time Stamping Authority', await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`));
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.includes('500 ms')).click()`);
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.includes('stated in its tokens')).click()`);
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.includes('±1 s')).click()`);
	const tokenAndSecond = await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`);
	check('filters combine: stated in tokens and up to ±1 s', /SSL\.com/.test(tokenAndSecond) && /Microsoft/.test(tokenAndSecond) && !/Georgian|DigiCert|FreeTSA/.test(tokenAndSecond), tokenAndSecond);
	await js(`[...document.querySelectorAll('#authorities tbody button.name')].find((b) => b.textContent.includes('Sectigo')).click()`);
	check('details quote the policy statement', await until(`/assures time with ±1 second/.test(document.querySelector('tr.detail')?.innerText ?? '')`, 5000));
	check('details have the four sections', (await js(`[...document.querySelectorAll('tr.detail .facet h4')].map((h) => h.textContent).join('|')`)) === 'Technical details|Clock accuracy, as stated|Published documents|More');
	check('details carry no terms verdicts', !/Public service:|Dedicated instance:/.test(await js(`document.querySelector('tr.detail').innerText`)));
	check('details link the pinned certificate', !!(await js(`document.querySelector('tr.detail a[href$="/trust"][download]')`)));
	await js(`[...document.querySelectorAll('#authorities .chip')].find((b) => b.textContent.trim() === 'Stated accuracy').click()`);
	check('group by is a row of buttons', await until(`[...document.querySelectorAll('#authorities .chip')].find((b) => b.textContent.trim() === 'Stated accuracy')?.getAttribute('aria-pressed') === 'true' && /Up to ±500 ms/.test(document.querySelector('#authorities').innerText)`, 3000));
	check('old /authorities links land on the list', await go('/authorities', `location.pathname === '/' && location.hash === '#authorities'`));
	await shot('6-accuracy.png');

	// Trust tab: signed document checked in the browser, reference clock
	check('trust tab: signature valid and clock listed', await go('/trust', `/signature valid/.test(document.body.innerText) && document.querySelectorAll('tbody tr').length >= 6`));
	check('trust tab: reference clock confirmed', /confirmed/.test(await js(`document.querySelector('main').innerText`)));
	check('trust tab: the configured time servers are listed, without the host clock', await until(`/ptbtime1\\.ptb\\.de/.test(document.querySelector('main').innerText) && /roughtime\\.se/.test(document.querySelector('main').innerText) && !/host clock [+-]?[0-9]|differs from the reference/i.test(document.querySelector('main').innerText)`, 10_000));
	check('trust tab: the configuration lists every authority and the signature', (await js(`document.querySelectorAll('main table')[1]?.querySelectorAll('tbody tr').length`)) >= 20 && /Signature\s+[0-9a-f]{128}/.test(await js(`document.querySelector('main').innerText`)));
	check('trust tab: the signed document can be opened as JSON', /"signature": "[0-9a-f]{128}"/.test(await js(`document.querySelector('pre.json')?.textContent ?? ''`)));
	await shot('7-trust.png');

	// Language
	await js(`(() => { const s = document.querySelector('header select'); s.value = 'de'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
	check('language switches to German', await until(`document.querySelector('nav.tabs a[href="/request"]').textContent === 'Manuelle Anfrage'`, 5000));
	check('html lang follows', (await js('document.documentElement.lang')) === 'de');
	await clickTab('/');
	check('German stamp page with the list', await until(`/Nicht nutzbar/.test(document.body.innerText) && /Zeitstempeldienste/.test(document.body.innerText)`, 5000));
	await shot('4-german-stamp.png');
	// Plain style: no JavaScript, no CSS; stamping and verifying through ordinary forms.
	const html = { Accept: 'text/html' };
	const clean = (page: string) => !/<script|<style|rel="stylesheet"|modulepreload| style=/i.test(page);
	for (const path of ['/?style=plain', '/verify?style=plain', '/trust?style=plain', '/request?style=plain&authority=sslcom', '/?style=plain&lang=de']) {
		const page = await fetch(base + path, { headers: html }).then((r) => r.text());
		check(`plain ${path}: no JavaScript, no CSS`, clean(page));
	}
	const plainHash = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
	const stampForm = new URLSearchParams([['hashes', `${plainHash}  plain.txt`], ['quorum', '2'], ['servers', 'sslcom'], ['servers', 'georgia'], ['beacon', 'on']]);
	const stamped = await fetch(base + '/?style=plain', { method: 'POST', headers: { ...html, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: stampForm }).then((r) => r.text());
	const data = /href="data:application\/json;base64,([^"]+)"/.exec(stamped)?.[1];
	check('plain stamp returns a downloadable receipt', !!data && clean(stamped));
	if (data) {
		const body = new FormData();
		body.append('receipt', new Blob([Buffer.from(data, 'base64')], { type: 'application/json' }), 'receipt.json');
		body.append('hashes', plainHash);
		const verified = await fetch(base + '/verify?style=plain', { method: 'POST', headers: { ...html, Origin: base }, body }).then((r) => r.text());
		check('plain verify: valid, and the hash is marked as yours', /✓ Valid/.test(verified) && /your file/.test(verified) && clean(verified));
	}
	check('plain German page', /Stempeln/.test(await fetch(base + '/?style=plain&lang=de', { headers: html }).then((r) => r.text())));
	check('no script errors or CSP violations', errors.length === 0, errors.slice(0, 3).join(' | '));
	ws.close();
} finally {
	const exited = new Promise((r) => chrome.once('exit', r));
	chrome.kill();
	await Promise.race([exited, sleep(5000)]);
	for (const dir of [profile, downloads]) rmSync(dir, { recursive: true, force: true });
}
console.log(failed === 0 ? '\nall checks passed' : `\n${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
