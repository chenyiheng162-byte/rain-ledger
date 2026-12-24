export class RpcError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createRpc(url = 'https://arb1.arbitrum.io/rpc', { fetchImpl = fetch, retries = 4, timeoutMs = 60_000, wait = sleep } = {}) {
  let id = 0;
  return async function rpc(method, params) {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        // A JSON-RPC error is an answer. Retrying would only repeat it.
        if (body.error) throw new RpcError(`${method}: ${body.error.message}`);
        return body.result;
      } catch (err) {
        if (err instanceof RpcError || attempt >= retries) throw err;
        await wait(500 * 2 ** attempt);
      }
    }
  };
}
