import { createHash } from 'node:crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58(text) {
  let n = 0n;
  for (const c of text) {
    const v = ALPHABET.indexOf(c);
    if (v < 0) throw new Error('not base58');
    n = n * 58n + BigInt(v);
  }
  return Buffer.from(n.toString(16).padStart(68, '0'), 'hex');
}

export const isCidV0 = (s) => /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(s);

/** True only if the block's bytes hash to the CID that the chain stores. */
export function verifyBlock(cid, block) {
  const digest = createHash('sha256').update(block).digest();
  return base58(cid).equals(Buffer.concat([Buffer.from([0x12, 0x20]), digest]));
}

function* fields(buf) {
  let i = 0;
  const varint = () => {
    let v = 0; let mul = 1;
    for (;;) {
      if (i >= buf.length) throw new Error('truncated protobuf');
      const b = buf[i++];
      v += (b & 0x7f) * mul;
      if (b < 0x80) return v;
      mul *= 128;
    }
  };
  while (i < buf.length) {
    const key = varint();
    const wire = key & 7;
    if (wire === 0) yield [key >> 3, varint()];
    else if (wire === 2) {
      const len = varint();
      if (i + len > buf.length) throw new Error('truncated protobuf');
      yield [key >> 3, buf.subarray(i, i += len)];
    } else throw new Error(`unexpected wire type ${wire}`);
  }
}

/** Unwrap a single-block UnixFS file. Multi-block files are refused. */
export function unixfsFile(block) {
  let data;
  for (const [n, v] of fields(block)) {
    if (n === 2) throw new Error('file spans several blocks');
    if (n === 1) data = v;
  }
  if (!data) throw new Error('no UnixFS data');
  for (const [n, v] of fields(data)) if (n === 2) return Buffer.from(v);
  return Buffer.alloc(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fetch one CID, verify it and parse it. If every gateway fails and one said HTTP 429, wait and go round again. */
export async function fetchRules(cid, { gateways, fetchImpl = fetch, timeoutMs = 30_000, retries = 5, wait = sleep, stopAt = Infinity } = {}) {
  if (!isCidV0(cid)) return { ok: false, reason: 'not-a-cid' };
  let reason = 'unreachable';
  for (let round = 0; ; round++) {
    let limited = false;
    for (const gateway of gateways) {
      try {
        const res = await fetchImpl(`${gateway}/ipfs/${cid}?format=raw`, {
          headers: { accept: 'application/vnd.ipld.raw' },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          limited ||= res.status === 429;
          reason = `http-${res.status}`;
          continue;
        }
        const block = Buffer.from(await res.arrayBuffer());
        if (!verifyBlock(cid, block)) { reason = 'hash-mismatch'; continue; }
        const rules = JSON.parse(unixfsFile(block).toString('utf8'));
        if (rules === null || typeof rules !== 'object' || Array.isArray(rules)) throw new Error('not a JSON object');
        return { ok: true, rules };
      } catch (err) {
        reason = err.name === 'TimeoutError' ? 'timeout' : 'unreadable';
      }
    }
    if (!limited || round >= retries || Date.now() >= stopAt) return { ok: false, reason };
    await wait(1000 * 2 ** round);
  }
}
