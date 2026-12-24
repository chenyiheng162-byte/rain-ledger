import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BALANCE_OF, GENERATIONS, POOL_TOKEN_SET, decodeAggregate3, decodeString, encodeAggregate3, withUint } from '../src/abi.js';
import { checkRules, classify, createRpc, fetchRules, formatUnits, resultDeadline, snapshot, toCsv, tokenDecimals, verifyBlock } from '../src/index.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/rules-block.json', import.meta.url), 'utf8'));
const block = Buffer.from(fixture.block, 'hex');
const w = (n) => BigInt(n).toString(16).padStart(64, '0');
const text = (s) => { const b = Buffer.from(s); return w(b.length) + b.toString('hex').padEnd(Math.ceil(b.length / 32) * 64, '0'); };
const topic = (address) => '0x' + address.slice(2).padStart(64, '0');
const reply = (words) => {
  const items = words.map((x) => (x === null ? w(0) + w(64) + w(0) : w(1) + w(64) + w(32) + x));
  let offset = items.length * 32;
  const heads = items.map((i) => { const h = w(offset); offset += i.length / 2; return h; });
  return '0x' + w(32) + w(items.length) + heads.join('') + items.join('');
};
const ok = (body) => ({ ok: true, status: 200, arrayBuffer: async () => body });

test('multicall calldata has the documented layout', () => {
  const target = '0x' + '11'.repeat(20);
  const data = encodeAggregate3([{ target, data: withUint('d9234b3e', 2) }]);
  assert.equal(data, '0x82ad56cb' + w(32) + w(1) + w(32) + target.slice(2).padStart(64, '0') + w(1) + w(96) + w(36)
    + ('d9234b3e' + w(2)).padEnd(128, '0'));
});

test('multicall replies decode, and failed calls become null', () => {
  assert.deepEqual(decodeAggregate3(reply([w(7), null, w(9)])), [w(7), null, w(9)]);
  assert.throws(() => decodeAggregate3('0x' + w(32) + w(1)), /truncated/);
  assert.equal(decodeString('0x' + w(32) + text('Qm✓')), 'Qm✓');
});

test('a rules file is accepted only when its bytes match the CID', async () => {
  assert.equal(verifyBlock(fixture.cid, block), true);
  const good = await fetchRules(fixture.cid, { gateways: ['https://gw'], fetchImpl: async () => ok(block) });
  assert.equal(good.ok, true);
  assert.equal(good.rules.options.length, 3);
  const bad = Buffer.from(block);
  bad[40] ^= 1;
  assert.deepEqual(await fetchRules(fixture.cid, { gateways: ['https://gw'], fetchImpl: async () => ok(bad) }), { ok: false, reason: 'hash-mismatch' });
  assert.deepEqual(await fetchRules('https://example.com/x', { gateways: [] }), { ok: false, reason: 'not-a-cid' });
});

test('a rate-limited gateway is skipped, and all are retried after a pause', async () => {
  const seen = []; const waits = [];
  let limited = 3;
  const r = await fetchRules(fixture.cid, {
    gateways: ['https://a', 'https://b'], wait: async (ms) => { waits.push(ms); },
    fetchImpl: async (url) => { seen.push(url.slice(8, 9)); return limited-- > 0 ? { ok: false, status: 429 } : ok(block); },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(seen, ['a', 'b', 'a', 'b']);
  assert.deepEqual(waits, [1000]);
  const gone = await fetchRules(fixture.cid, { gateways: ['https://a'], wait: async () => assert.fail('must not wait'), fetchImpl: async () => ({ ok: false, status: 404 }) });
  assert.deepEqual(gone, { ok: false, reason: 'http-404' });
});

test('RPC errors are not retried, transport errors are', async () => {
  let calls = 0;
  const failing = createRpc('http://x', { wait: async () => {}, fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ error: { message: 'no' } }) }; } });
  await assert.rejects(failing('eth_call', []), /eth_call: no/);
  assert.equal(calls, 1);
  calls = 0;
  const flaky = createRpc('http://x', { wait: async () => {}, fetchImpl: async () => { if (++calls < 3) throw new Error('reset'); return { ok: true, json: async () => ({ result: '0x1' }) }; } });
  assert.equal(await flaky('eth_blockNumber', []), '0x1');
  assert.equal(calls, 3);
});

test('status follows the contract, then the clock', () => {
  const q = { winner: 0, finalized: false, disputed: false, appealed: false, endTime: 100, deadline: 200 };
  assert.equal(classify(q, 99), 'trading');
  assert.equal(classify(q, 100), 'awaiting-result');
  assert.equal(classify(q, 200), 'overdue');
  assert.equal(classify({ ...q, finalized: true }, 999), 'finalized-without-winner');
  assert.equal(classify({ ...q, winner: 2 }, 0), 'resolved');
  assert.equal(classify({ ...q, winner: 2, disputed: true }, 0), 'resolved-after-dispute');
  assert.equal(classify({ ...q, winner: 1, disputed: true, appealed: true }, 0), 'resolved-after-appeal');
});

test('units and deadlines handle both encodings found on chain', () => {
  assert.equal(tokenDecimals(1_000_000n), 6);
  assert.equal(tokenDecimals(6n), 6);
  assert.throws(() => tokenDecimals(1_500_000n));
  assert.equal(formatUnits(1_050_000n, 6), '1.05');
  assert.equal(formatUnits(5n, 6), '0.000005');
  assert.equal(formatUnits(0n, 18), '0');
  assert.equal(resultDeadline(1_790_000_000, 7200), 1_790_007_200);
  assert.equal(resultDeadline(1_790_000_000, 1_790_086_400), 1_790_086_400);
});

test('end times are compared only while a question is open', () => {
  const rules = { options: ['a'], endDate: '2026-12-31T00:00:00Z', poolDescription: 'x'.repeat(40) };
  const market = (status) => ({ numberOfOptions: 1, questions: [{ status, endTime: 1 }] });
  assert.deepEqual(checkRules(rules, market('overdue')), ['end-time-differs']);
  assert.deepEqual(checkRules(rules, market('resolved')), []);
  assert.deepEqual(checkRules({}, market('resolved')), ['option-count-differs', 'almost-no-rules-text']);
});

const generation = (n) => GENERATIONS.find((g) => g.generation === n);

function fakeChain({ isPublic = 1, staleOnce = false } = {}) {
  const gen = generation(3);
  const pool = '0x' + 'ab'.repeat(20);
  const market = { numberOfOptions: 3, startTime: 1000, endTime: 5000, oracleEndTime: 100, isPublic, baseToken: 5, baseTokenDecimals: 1_000_000, resolverIsAI: 1 };
  const question = (n) => ({ endTime: 5000, finalized: n === 1 ? 1 : 0, winner: n === 1 ? 2 : 0, funds: n * 1_000_000, disputed: 0, appealed: 0, resolver: 9 });
  let latest = 500_000_000;
  let stale = staleOnce;
  const rpc = async (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + latest.toString(16);
    if (method === 'eth_getBlockByNumber') return { number: '0x' + (++latest).toString(16), timestamp: '0x' + (5200).toString(16) };
    if (method === 'eth_getLogs') {
      const f = params[0];
      if (Number(f.fromBlock) !== gen.fromBlock) return [];
      if (f.topics[0] === gen.created) return [{ topics: [gen.created, topic(pool), topic('0x' + 'cd'.repeat(20))], data: '0x' + w(64) + w(1) + text(fixture.cid), blockNumber: '0x1bf4a5c0' }];
      if (f.topics[0] === POOL_TOKEN_SET) return [{ topics: [POOL_TOKEN_SET, topic(pool), topic('0x05')], data: '0x' + w(6) + w(96) + w(160) + text('Dollar') + text('USD') }];
    }
    if (method === 'eth_call') {
      if (stale) { stale = false; throw new Error('eth_call: missing trie node'); }
      const input = params[0].data;
      if (input.includes(BALANCE_OF)) return reply([w(4_000_000)]);
      const byMarket = gen.marketViews.map(([name]) => w(market[name]));
      if (!input.includes(gen.questionViews[1][1] + w(1))) return reply(byMarket);
      return reply([1, 2, 3].flatMap((n) => gen.questionViews.map(([name]) => w(question(n)[name]))));
    }
    throw new Error(`unexpected ${method}`);
  };
  return { rpc, gen };
}

test('a snapshot joins events, contract state and verified rules', async () => {
  const { rpc, gen } = fakeChain({ staleOnce: true });
  const snap = await snapshot({ rpc, generations: [gen], gateways: ['https://gw'], fetchImpl: async () => ok(block) });
  assert.equal(snap.markets.length, 1);
  const [m] = snap.markets;
  assert.equal(m.token, 'USD');
  assert.equal(m.rules, 'verified');
  assert.deepEqual(m.questions.map((q) => [q.option, q.status, q.funds]), [[1, 'resolved', '1'], [2, 'overdue', '2'], [3, 'overdue', '3']]);
  assert.equal(snap.summary.overduePublic, 2);
  assert.deepEqual(snap.summary.heldByOpenMarkets, { 'generation 3, USD': 4 });
  assert.equal(snap.takenAt, new Date(5200 * 1000).toISOString());
  assert.equal(toCsv(snap.markets).split('\n').length, 5);
});

test('text of private markets is not republished', async () => {
  const { rpc, gen } = fakeChain({ isPublic: 0 });
  const snap = await snapshot({ rpc, generations: [gen], gateways: ['https://gw'], fetchImpl: async () => assert.fail('must not fetch private rules') });
  assert.equal(snap.markets[0].public, false);
  assert.equal(snap.markets[0].rules, 'private');
  assert.equal('uri' in snap.markets[0], false);
  assert.equal('question' in snap.markets[0], false);
  assert.equal('description' in snap.markets[0], false);
});

test('rules that do not fit in the time budget are marked, not guessed', async () => {
  const { rpc, gen } = fakeChain();
  const snap = await snapshot({ rpc, generations: [gen], gateways: ['https://gw'], rulesBudgetMs: 0, fetchImpl: async () => assert.fail('no time left') });
  assert.equal(snap.markets[0].rules, 'not-fetched-yet');
  assert.equal(snap.markets[0].questions.length, 3);
});

test('early first-factory pools that lack some views are still read', async () => {
  const gen = generation(1);
  const pools = ['0x' + 'a1'.repeat(20), '0x' + 'a2'.repeat(20)];
  const values = { numberOfOptions: 2, startTime: 1000, endTime: 5000, oracleEndTime: 100, isPublic: 1, baseToken: 5, baseTokenDecimals: 1_000_000, resolverIsAI: 1, poolFinalized: 0, winner: 0, allFunds: 2_500_000, resolver: 9, isDisputed: 0, isAppealed: 0 };
  const optional = gen.marketViews.filter((v) => v[3]).map(([name]) => name);
  assert.deepEqual(optional.sort(), ['baseTokenDecimals', 'isAppealed', 'isDisputed', 'resolverIsAI']);
  const views = (early) => gen.marketViews.map(([name]) => (early && optional.includes(name) ? null : w(values[name])));
  const rpc = async (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + gen.fromBlock.toString(16);
    if (method === 'eth_getBlockByNumber') return { number: '0x' + gen.fromBlock.toString(16), timestamp: '0x' + (5200).toString(16) };
    if (method === 'eth_getLogs') {
      if (params[0].topics[0] === gen.created) return pools.map((p) => ({ topics: [gen.created, topic(p), topic('0x09')], data: '0x' + w(32) + text(fixture.cid), blockNumber: '0x1' }));
      return [{ topics: [POOL_TOKEN_SET, topic(pools[1]), topic('0x05')], data: '0x' + w(6) + w(96) + w(160) + text('Dollar') + text('USD') }];
    }
    if (params[0].data.includes(BALANCE_OF)) return reply([w(0), w(0)]);
    return reply([...views(true), ...views(false)]);
  };
  const snap = await snapshot({ rpc, generations: [gen], gateways: [], rulesBudgetMs: 0 });
  assert.equal(snap.summary.unreadable, 0);
  assert.deepEqual(snap.markets.map((m) => [m.token, m.resolverIsAI, m.questions[0].funds, m.questions[0].status]), [['USD', null, '2.5', 'overdue'], ['USD', true, '2.5', 'overdue']]);
});

test('CSV cells cannot start a spreadsheet formula', () => {
  const csv = toCsv([{ pool: '0x1', generation: 3, public: true, question: '=HYPERLINK("x")', options: ['a,b'], rules: 'verified', questions: [{ option: 1, status: 'trading', winner: 0, funds: '1' }] }]);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /"a,b"/);
});
