/**
 * Opt-in browser check of the login, against a running server with AUTH_MODE=password:
 *
 *   TIMECASSIE_USER=alice TIMECASSIE_PASSWORD='…' node tests/e2e/auth.ts http://127.0.0.1:3001
 *
 * Needs `chromium` on the PATH; drives it through the DevTools protocol (Node's WebSocket).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:3001';
const user = process.env.TIMECASSIE_USER ?? '';
const password = process.env.TIMECASSIE_PASSWORD ?? '';
if (!user || !password) {
	console.error('set TIMECASSIE_USER and TIMECASSIE_PASSWORD');
	process.exit(2);
}
const port = 9333 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'tc-e2e-auth-'));
const chrome = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1280,1000', 'about:blank'], { stdio: 'ignore' });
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
	ws.onmessage = (m) => {
		const msg = JSON.parse(String(m.data));
		if (msg.id) waiting.get(msg.id)?.(msg.result ?? msg);
	};
	const send = (method: string, params: object = {}): Promise<any> => new Promise((resolve) => (waiting.set(++id, resolve), ws.send(JSON.stringify({ id, method, params }))));
	const js = async (expression: string) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;
	const until = async (expression: string, ms = 20_000) => {
		for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await js(expression)) return true;
		return false;
	};
	await send('Runtime.enable');
	await send('Page.enable');
	const fill = (field: string, value: string) => js(`(() => { const i = document.querySelector('input[name=${field}]'); i.value = ${JSON.stringify(value)}; return true; })()`);

	await send('Page.navigate', { url: `${base}/verify` });
	check('a page without login leads to the login form', await until(`location.pathname === '/login' && !!document.querySelector('input[type=password]')`));
	check('the login remembers where to go back', (await js('new URLSearchParams(location.search).get("next")')) === '/verify');

	await fill('name', user);
	await fill('password', 'wrong password, surely');
	await js(`document.querySelector('form').submit()`);
	check('a wrong password shows one error', await until(`!!document.querySelector('[role=alert]') && location.pathname === '/login'`));

	await fill('password', password);
	await js(`document.querySelector('form').submit()`);
	check('the right password returns to the page', await until(`location.pathname === '/verify'`));
	check('the header shows the user and Sign out', await until(`document.querySelector('header form[action="/logout"]')?.innerText.includes(${JSON.stringify(user)})`));

	await send('Page.navigate', { url: `${base}/` });
	check('the stamp page loads its data through the session', await until(`document.querySelectorAll('#authorities tbody tr').length >= 5`));
	check('the session cookie is not readable by scripts', !(await js('document.cookie')).includes('timecassie-session'));

	await send('Page.navigate', { url: `${base}/?style=plain` });
	check('the plain style shows Sign out too', await until(`[...document.querySelectorAll('form[action^="/logout"] button')].length === 1`));

	await send('Page.navigate', { url: `${base}/` });
	await until(`!!document.querySelector('header form[action="/logout"] button')`);
	await js(`document.querySelector('header form[action="/logout"] button').click()`);
	check('Sign out returns to the login', await until(`location.pathname === '/login'`));
	await send('Page.navigate', { url: `${base}/trust` });
	check('after Sign out the pages are closed again', await until(`location.pathname === '/login'`));
	ws.close();
} catch (e) {
	failed++;
	console.log('FAIL', (e as Error).message);
} finally {
	const exited = new Promise((r) => chrome.once('exit', r));
	chrome.kill();
	await Promise.race([exited, sleep(5000)]);
	rmSync(profile, { recursive: true, force: true });
}
console.log(failed === 0 ? '\nall checks passed' : `\n${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
