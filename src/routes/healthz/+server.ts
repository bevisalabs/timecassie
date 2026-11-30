/** Liveness for the container health check and proxies: open without login, says nothing but "ok". */
export const GET = () => new Response('ok\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
