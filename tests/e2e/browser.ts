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
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:3210';
const shots = process.argv[3];
const port = 9333 + Math.floor(Math.random() * 500);
const chrome = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'tt-e2e-'))}`, '--window-size=1280,1000', 'about:blank'], { stdio: 'ignore' });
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

	await send('Runtime.enable');
	await send('Log.enable');
	await send('Page.enable');
	const go = async (path: string, ready: string) => {
		await send('Page.navigate', { url: base + path });
		return until(ready);
	};
	const clickTab = async (href: string) => js(`document.querySelector('nav.tabs a[href="${href}"]').click()`);

	// One page: inputs, the authority list with quick picks, the action bar
	check('stamp page loads with the authority list', await go('/', `!!document.querySelector('#hash') && document.querySelectorAll('#authorities tbody tr').length >= 10`));
	const firstWord = await js(`document.querySelector('h1 .word').textContent`);
	await sleep(2800);
	check('headline word changes', (await js(`document.querySelector('h1 .word').textContent`)) !== firstWord && (await js(`document.querySelector('h1').getAttribute('aria-label')`)) === 'Prove that a file, a hash or a signature existed.');
	check('the community authorities are preselected', (await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`)) === 'FreeTSA|Sigstore public timestamp authority', await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`));
	check('the Community pick shows as active', (await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.trim() === 'Community')?.getAttribute('aria-pressed')`)) === 'true');
	check('the action bar counts the selection', /2 authorities · 2 operators · quorum 2/.test(await js(`document.querySelector('.actionbar').innerText`)));
	check('the list has no terms column', !(await js(`[...document.querySelectorAll('thead th')].some((th) => th.textContent.trim() === 'Terms')`)));
	check('unusable authorities are collapsed, with disabled boxes', await js(`(() => { const d = document.querySelector('details.unusable'); return !!d && !d.open && [...d.querySelectorAll('input[type=checkbox]')].every((c) => c.disabled); })()`));
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.trim() === 'All').click()`);
	check('a quick pick ticks the boxes in the list', (await js(`document.querySelectorAll('#authorities tbody input[type=checkbox]:checked').length`)) >= 10);
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.trim() === 'None').click()`);
	check('None clears the list', (await js(`document.querySelectorAll('#authorities tbody input[type=checkbox]:checked').length`)) === 0);
	await js(`(() => { for (const id of ['sslcom', 'georgia']) [...document.querySelectorAll('#authorities tbody tr')].find((r) => r.textContent.includes(id))?.querySelector('input').click(); })()`);
	check('ticking single boxes builds the selection', (await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`)) === 'Georgian Public Service Development Agency TSA|SSL.com Timestamping Unit', await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`));
	check('every file picker is the styled one', (await js(`document.querySelectorAll('input[type=file]:not(.native)').length`)) === 0);
	const hash = 'c0ffee'.padEnd(64, 'a');
	await js(`(() => { const i = document.querySelector('#hash'); i.value = '${hash}'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('form button.primary').click(); })()`);
	check('stamp returns a receipt', await until(`!!document.querySelector('.result')`));
	const result = await js(`document.querySelector('.result')?.innerText ?? document.querySelector('[role=alert]')?.innerText`);
	check('receipt shows both edges in UTC and local time', /Not before[\s\S]*UTC[\s\S]*your time[\s\S]*Not after[\s\S]*UTC/.test(result ?? ''), (result ?? '').slice(0, 80));
	await shot('1-stamped.png');

	// Verify tab via the hand-over button
	await js(`[...document.querySelectorAll('.result button')].find((b) => b.textContent.includes('Verify'))?.click()`);
	check('in-browser verification finishes', await until(`location.pathname === '/verify' && !!document.querySelector('.verdict')`, 60_000));
	const verdict = (await js(`document.querySelector('.verdict')?.innerText`)) ?? '';
	check('verdict is Valid', /Valid/.test(verdict) && !/Not valid/.test(verdict), verdict.split('\n')[0]);
	check('all eight parts are explained', (await js(`document.querySelectorAll('.part').length`)) === 8);
	check('no part failed', (await js(`document.querySelectorAll('.part.fail').length`)) === 0);
	check('a salted receipt says so in the overview', /Salted/.test(verdict), verdict.split('\n').slice(0, 3).join(' / '));
	await shot('2-verified.png');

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
	await js(`[...document.querySelectorAll('#authorities button.chip')].find((b) => b.textContent.includes('500 ms')).click()`);
	check('quick pick by accuracy (up to ±500 ms)', (await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`)) === 'Microsoft Public RSA Time Stamping Authority', await js(`[...document.querySelectorAll('#authorities tbody input[type=checkbox]:checked')].map((b) => b.getAttribute('aria-label')).sort().join('|')`));
	await js(`[...document.querySelectorAll('#authorities tbody button.name')].find((b) => b.textContent.includes('Sectigo')).click()`);
	check('details quote the policy statement', await until(`/assures time with ±1 second/.test(document.querySelector('tr.detail')?.innerText ?? '')`, 5000));
	check('old /authorities links land on the list', await go('/authorities', `location.pathname === '/' && location.hash === '#authorities'`));
	await shot('6-accuracy.png');

	// Trust tab: signed document checked in the browser, reference clock
	check('trust tab: signature valid and clock listed', await go('/trust', `/signature valid/.test(document.body.innerText) && document.querySelectorAll('tbody tr').length >= 6`));
	check('trust tab: reference clock confirmed', /confirmed/.test(await js(`document.querySelector('main').innerText`)));
	await shot('7-trust.png');

	// Language
	await js(`(() => { const s = document.querySelector('header select'); s.value = 'de'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
	check('language switches to German', await until(`document.querySelector('nav.tabs a[href="/request"]').textContent === 'Manuelle Anfrage'`, 5000));
	check('html lang follows', (await js('document.documentElement.lang')) === 'de');
	await clickTab('/');
	check('German stamp page with the list', await until(`/Nicht nutzbar/.test(document.body.innerText) && /Zeitstempeldienste/.test(document.body.innerText)`, 5000));
	await shot('4-german-stamp.png');
	check('no script errors or CSP violations', errors.length === 0, errors.slice(0, 3).join(' | '));
	ws.close();
} finally {
	chrome.kill();
}
console.log(failed === 0 ? '\nall checks passed' : `\n${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
