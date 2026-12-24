#!/usr/bin/env node
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { createRpc, snapshot, toCsv, toRows } from './index.js';

const HELP = `rain-ledger <command>

  snapshot [--out file.json] [--cache dir] [--rpc url] [--gateway url ...] [--rules-minutes n]
                                                               read chain and IPFS
  overdue  --in file.json [--all]                              list questions past their deadline with no result
  csv      --in file.json [--out file.csv]                     export a snapshot
`;

async function save(path, text) {
  if (!path) { process.stdout.write(text); return; }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, text);
  await rename(`${path}.tmp`, path);
}

async function main() {
  const { values: o, positionals: [cmd] } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' }, in: { type: 'string' }, rpc: { type: 'string' }, cache: { type: 'string' }, gateway: { type: 'string', multiple: true }, 'rules-minutes': { type: 'string' }, all: { type: 'boolean' }, help: { type: 'boolean' } },
  });
  if (o.help || !cmd) { process.stdout.write(HELP); return; }
  if (cmd === 'snapshot') {
    const minutes = o['rules-minutes'] === undefined ? Infinity : Number(o['rules-minutes']);
    if (!(minutes >= 0)) throw new Error('--rules-minutes must be a number of minutes');
    const file = o.cache && `${o.cache}/rules.json`;
    const cache = new Map(file ? Object.entries(JSON.parse(await readFile(file, 'utf8').catch(() => '{}'))) : []);
    // The first run reads about a thousand files from a rate-limited gateway, so keep progress on disk.
    const keep = async () => { if (file) await save(file, JSON.stringify(Object.fromEntries(cache))); };
    let saving = Promise.resolve();
    const timer = setInterval(() => { saving = saving.then(keep); }, 15_000);
    let snap;
    try {
      snap = await snapshot({ rpc: createRpc(o.rpc), gateways: o.gateway, cache, rulesBudgetMs: minutes * 60_000, log: (s) => console.error(s) });
    } finally {
      clearInterval(timer);
      await saving;
      await keep();
    }
    await save(o.out, JSON.stringify(snap) + '\n');
    console.error(JSON.stringify(snap.summary));
    return;
  }
  if (!['overdue', 'csv'].includes(cmd)) throw new Error(`unknown command: ${cmd}`);
  if (!o.in) throw new Error('--in is required');
  const { markets, takenAt } = JSON.parse(await readFile(o.in, 'utf8'));
  if (cmd === 'csv') { await save(o.out, toCsv(markets)); return; }
  const late = toRows(markets).filter((r) => r.status === 'overdue' && (o.all || r.public)).sort((x, y) => x.deadline - y.deadline);
  for (const r of late) {
    const days = Math.floor((Date.parse(takenAt) / 1000 - r.deadline) / 86400);
    const text = r.public ? [r.question, r.optionText].filter(Boolean).join(' / ') : '(private)';
    console.log(`${r.pool}  #${r.option ?? '-'}  ${String(days).padStart(4)}d late  ${r.funds} ${r.token ?? '?'}  ${r.resolverIsAI === null ? '?' : r.resolverIsAI ? 'AI' : 'manual'}  ${JSON.stringify(text)}`);
  }
  console.log(`${late.length} overdue at ${takenAt}`);
}

main().catch((err) => { console.error(`error: ${err.message}`); process.exitCode = 1; });
