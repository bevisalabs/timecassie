/**
 * The reference-clock thread: does nothing but keep the time. Runs a round at start, then
 * every interval (and on request), and posts each result to the main thread.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { round, type TimeSources } from './discipline.ts';
import { udpTransport } from './udp.ts';

const { sources, intervalMs, timeoutMs } = workerData as { sources: TimeSources; intervalMs: number; timeoutMs: number };
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

async function tick(): Promise<void> {
	if (running) return;
	running = true;
	if (timer) clearTimeout(timer);
	try {
		parentPort?.postMessage({ type: 'round', result: await round(sources, udpTransport, timeoutMs) });
	} catch (e) {
		parentPort?.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
	} finally {
		running = false;
		timer = setTimeout(() => void tick(), intervalMs);
	}
}

parentPort?.on('message', (m: { type: string }) => {
	if (m?.type === 'check') void tick();
	if (m?.type === 'stop') {
		if (timer) clearTimeout(timer);
		parentPort?.close();
	}
});
void tick();
