/** One UDP request and its reply, timed on the monotonic clock. */
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { monotonicMs, type Transport } from './discipline.ts';

const MAX_REPLY_BYTES = 4096;

export const udpTransport: Transport = {
	async exchange(host, port, payload, timeoutMs) {
		const { address, family } = await lookup(host);
		const socket = createSocket(family === 6 ? 'udp6' : 'udp4');
		try {
			return await new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
				let sent = 0;
				socket.on('error', (e) => {
					clearTimeout(timer);
					reject(e);
				});
				socket.on('message', (reply, rinfo) => {
					const received = monotonicMs();
					// Only the server we asked; anything else on this port is ignored.
					if (rinfo.address !== address || rinfo.port !== port || reply.length > MAX_REPLY_BYTES) return;
					clearTimeout(timer);
					resolve({ reply, sent, received });
				});
				socket.connect(port, address, () => {
					sent = monotonicMs();
					socket.send(payload);
				});
			});
		} finally {
			socket.close();
		}
	}
};
