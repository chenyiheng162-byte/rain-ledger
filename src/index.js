import {
  BALANCE_OF, GENERATIONS, MULTICALL3, POOL_TOKEN_SET,
  decodeAggregate3, decodeString, decodeWord, encodeAggregate3, withUint,
} from './abi.js';
import { fetchRules } from './ipfs.js';

export { createRpc } from './rpc.js';
export { fetchRules, verifyBlock, unixfsFile } from './ipfs.js';

const DEFAULT_GATEWAYS = ['https://ipfs.filebase.io', 'https://gateway.pinata.cloud'];
const hex = (n) => '0x' + n.toString(16);
const topicAddress = (t) => '0x' + t.slice(26).toLowerCase();

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

async function getLogs(rpc, filter, from, to, span) {
  const logs = [];
  for (let lo = from; lo <= to; lo += span) {
    logs.push(...await rpc('eth_getLogs', [{ ...filter, fromBlock: hex(lo), toBlock: hex(Math.min(to, lo + span - 1)) }]));
  }
  return logs;
}

/** Read `views` for every row at one block. A failed call gives `missing`, or null if the view is optional. */
async function readViews(rpc, block, rows, views, callOf) {
  const calls = rows.flatMap((row) => views.map(([, selector]) => callOf(row, selector)));
  const words = [];
  for (let i = 0; i < calls.length; i += 700) {
    words.push(...decodeAggregate3(await rpc('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(calls.slice(i, i + 700)) }, hex(block)])));
  }
  return rows.map((_, i) => {
    const v = Object.fromEntries(views.map(([name, , type], j) => [name, decodeWord(words[i * views.length + j], type)]));
    const missing = views.filter(([n, , , optional]) => v[n] === null && !optional).map(([n]) => n);
    return missing.length ? { missing } : v;
  });
}

/** baseTokenDecimals() on these pools returns 10**d, not d. Accept either. */
export function tokenDecimals(raw) {
  if (raw <= 36n) return Number(raw);
  const s = raw.toString();
  if (!/^10*$/.test(s)) throw new Error(`unexpected baseTokenDecimals ${s}`);
  return s.length - 1;
}

export function formatUnits(value, decimals) {
  const s = value.toString().padStart(decimals + 1, '0');
  const cut = s.length - decimals;
  const frac = s.slice(cut).replace(/0+$/, '');
  return frac ? `${s.slice(0, cut)}.${frac}` : s.slice(0, cut);
}

/** oracleEndTime() holds a duration on most pools and a timestamp on some old ones. */
export function resultDeadline(endTime, raw) {
  return raw < 1_000_000_000 ? endTime + raw : raw;
}

export function classify(q, now) {
  if (q.winner > 0) {
    if (q.appealed) return 'resolved-after-appeal';
    return q.disputed ? 'resolved-after-dispute' : 'resolved';
  }
  if (q.finalized) return 'finalized-without-winner';
  if (now < q.endTime) return 'trading';
  return now < q.deadline ? 'awaiting-result' : 'overdue';
}

export const isOpen = (status) => ['trading', 'awaiting-result', 'overdue'].includes(status);

/** End time in the published rules, in seconds, or null. */
export function rulesEndTime(rules) {
  const old = Number(rules.contractData?.end_time);
  if (Number.isFinite(old) && old > 0) return old;
  const ms = Date.parse(rules.endDate ?? '');
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

/** Compare the published rules with the contract. */
export function checkRules(rules, market) {
  const flags = [];
  if (!Array.isArray(rules.options) || rules.options.length !== market.numberOfOptions) flags.push('option-count-differs');
  // The contract moves the end time when a question closes, so only open ones can be compared.
  const end = rulesEndTime(rules);
  if (end !== null && market.questions.some((q) => isOpen(q.status) && Math.abs(q.endTime - end) > 60)) flags.push('end-time-differs');
  if (String(rules.poolDescription ?? '').trim().length < 40) flags.push('almost-no-rules-text');
  return flags;
}

async function findMarkets(rpc, gen, head, span) {
  // Public Arbitrum RPCs only allow wide ranges with one value per filter position.
  const from = gen.fromBlock;
  const created = await getLogs(rpc, { address: gen.factory, topics: [gen.created] }, from, head, span);
  const tokens = await getLogs(rpc, { address: gen.factory, topics: [POOL_TOKEN_SET] }, from, head, span);
  const symbols = new Map(tokens.map((l) => [topicAddress(l.topics[1]), decodeString(l.data, 2)]));
  return created.map((l) => {
    const pool = topicAddress(l.topics[1]);
    return { pool, generation: gen.generation, creator: topicAddress(l.topics[2]), uri: decodeString(l.data), createdBlock: Number(l.blockNumber), token: symbols.get(pool) ?? null };
  });
}

/** Read every contract value of one factory's markets at a single block. */
async function readState(rpc, gen, base, block, now) {
  const views = await readViews(rpc, block, base, gen.marketViews, (m, s) => ({ target: m.pool, data: s }));
  // The earliest pools do not report decimals or a token symbol. Later pools with the same token do.
  const decimals = new Map();
  const symbols = new Map();
  views.forEach((v, i) => {
    if (v.missing) return;
    if (v.baseTokenDecimals !== null) decimals.set(v.baseToken, v.baseTokenDecimals);
    if (base[i].token) symbols.set(v.baseToken, base[i].token);
  });

  const markets = base.map((m, i) => {
    const v = views[i];
    if (v.missing) return { ...m, questions: [], unreadable: v.missing };
    const units = v.baseTokenDecimals ?? decimals.get(v.baseToken);
    if (units === undefined) return { ...m, questions: [], unreadable: ['baseTokenDecimals'] };
    return {
      ...m, token: m.token ?? symbols.get(v.baseToken) ?? null, public: v.isPublic, startTime: Number(v.startTime), endTime: Number(v.endTime), oracleEndTime: Number(v.oracleEndTime),
      numberOfOptions: Number(v.numberOfOptions), tokenAddress: v.baseToken, decimals: tokenDecimals(units), resolverIsAI: v.resolverIsAI,
      questions: gen.questionViews ? [] : [{
        option: null, endTime: v.endTime, finalized: v.poolFinalized, winner: v.winner, funds: v.allFunds,
        disputed: v.isDisputed, appealed: v.isAppealed, resolver: v.resolver,
      }],
    };
  });
  const readable = markets.filter((m) => !m.unreadable);
  const held = await readViews(rpc, block, readable, [['balance', BALANCE_OF, 'uint']], (m, s) => ({ target: m.tokenAddress, data: withUint(s, m.pool) }));
  readable.forEach((m, i) => { m.balance = held[i].missing ? null : formatUnits(held[i].balance, m.decimals); });
  if (gen.questionViews) {
    const rows = markets.flatMap((m) => Array.from({ length: m.numberOfOptions ?? 0 }, (_, i) => ({ m, option: i + 1 })));
    const read = await readViews(rpc, block, rows, gen.questionViews, (r, s) => ({ target: r.m.pool, data: withUint(s, r.option) }));
    rows.forEach((r, i) => {
      if (read[i].missing) (r.m.unreadable ??= []).push(`option ${r.option}`);
      else r.m.questions.push({ option: r.option, ...read[i] });
    });
  }
  for (const m of markets) {
    m.questions = m.questions.map((q) => {
      const endTime = Number(q.endTime);
      const out = { ...q, endTime, deadline: resultDeadline(endTime, m.oracleEndTime), winner: Number(q.winner), funds: formatUnits(q.funds, m.decimals) };
      return { ...out, status: classify(out, now) };
    });
    delete m.oracleEndTime;
    delete m.decimals;
  }
  return markets;
}

const STALE = /missing trie node|stale|header not found/i;

/** Public nodes drop old state within seconds, so take a fresh block and start over if that happens. */
async function readLatest(rpc, gen, base, now, attempts = 4) {
  for (let attempt = 1; ; attempt++) {
    const head = await rpc('eth_getBlockByNumber', ['latest', false]);
    const block = Number(head.number);
    // Judge deadlines by the block that was read, not by the local clock.
    const time = now ?? Number(head.timestamp);
    try {
      return { block, time, markets: await readState(rpc, gen, base, block, time) };
    } catch (err) {
      if (attempt >= attempts || !STALE.test(err.message)) throw err;
    }
  }
}

export async function snapshot({
  rpc, gateways = DEFAULT_GATEWAYS, fetchImpl = fetch, now, generations = GENERATIONS,
  span = 9_999_000, cache = new Map(), log = () => {}, rulesBudgetMs = Infinity,
}) {
  const head = Number(await rpc('eth_blockNumber', []));
  const markets = [];
  const blocks = {};
  let takenAt = 0;
  for (const gen of generations) {
    const base = await findMarkets(rpc, gen, head, span);
    const read = await readLatest(rpc, gen, base, now);
    log(`generation ${gen.generation}: ${base.length} markets at block ${read.block}`);
    markets.push(...read.markets);
    blocks[gen.generation] = read.block;
    takenAt = Math.max(takenAt, read.time);
  }
  // Gateways are slow, so read the markets that still matter first: open ones, then the newest.
  const open = (m) => m.questions.some((q) => isOpen(q.status));
  const queue = [...markets].sort((a, b) => open(b) - open(a) || b.createdBlock - a.createdBlock);
  const stopAt = Date.now() + rulesBudgetMs;
  await mapLimit(queue, 3, async (m) => {
    // The text of private markets is neither fetched nor linked, although the chain exposes its CID.
    if (!m.public) { m.rules = m.unreadable ? 'market-unreadable' : 'private'; delete m.uri; return; }
    // A CID never changes, so rules that were verified once can be reused.
    const known = cache.has(m.uri);
    if (!known && Date.now() >= stopAt) { m.rules = 'not-fetched-yet'; return; }
    const r = known ? { ok: true, rules: cache.get(m.uri) } : await fetchRules(m.uri, { gateways, fetchImpl, stopAt });
    m.rules = r.ok ? 'verified' : r.reason;
    if (!r.ok) return;
    cache.set(m.uri, r.rules);
    m.flags = checkRules(r.rules, m);
    m.question = String(r.rules.question ?? '');
    m.options = (Array.isArray(r.rules.options) ? r.rules.options : []).map(String);
    m.description = String(r.rules.poolDescription ?? '');
    m.rulesEndTime = rulesEndTime(r.rules);
  });
  return { blocks, takenAt: new Date(takenAt * 1000).toISOString(), summary: summarize(markets), markets };
}

const tally = (values) => values.reduce((o, k) => { o[k] = (o[k] ?? 0) + 1; return o; }, {});

export function summarize(markets) {
  const questions = markets.flatMap((m) => m.questions);
  const held = {}; // token balance of every market that still has an open question
  for (const m of markets) {
    if (!m.balance || !m.questions.some((q) => isOpen(q.status))) continue;
    const key = `generation ${m.generation}, ${m.token ?? m.tokenAddress}`;
    held[key] = Math.round(((held[key] ?? 0) + Number(m.balance)) * 100) / 100;
  }
  return {
    markets: tally(markets.map((m) => `generation ${m.generation}`)),
    questions: questions.length,
    status: tally(questions.map((q) => q.status)),
    marketsPublic: markets.filter((m) => m.public).length,
    overduePublic: markets.filter((m) => m.public).flatMap((m) => m.questions).filter((q) => q.status === 'overdue').length,
    rules: tally(markets.map((m) => m.rules)),
    flags: tally(markets.flatMap((m) => m.flags ?? [])),
    unreadable: markets.filter((m) => m.unreadable).length,
    heldByOpenMarkets: held,
  };
}

/** One row per question, the unit that gets its own result. */
export function toRows(markets) {
  return markets.flatMap((m) => m.questions.map((q) => ({
    pool: m.pool, generation: m.generation, option: q.option, public: m.public, question: m.question ?? '',
    optionText: q.option ? m.options?.[q.option - 1] ?? '' : '', status: q.status, endTime: q.endTime, deadline: q.deadline,
    winner: q.winner, token: m.token, funds: q.funds, resolverIsAI: m.resolverIsAI, disputed: q.disputed, appealed: q.appealed,
    rules: m.rules, flags: (m.flags ?? []).join(' '),
  })));
}

export function toCsv(markets) {
  const cols = ['pool', 'generation', 'option', 'public', 'question', 'optionText', 'status', 'endTime', 'deadline', 'winner', 'token', 'funds', 'resolverIsAI', 'disputed', 'appealed', 'rules', 'flags'];
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // market text is untrusted: no spreadsheet formulas
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [cols, ...toRows(markets).map((r) => cols.map((c) => r[c]))].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}
