# rain-ledger

Read every market on [Rain](https://rain.one), its published rules and its resolution state straight from Arbitrum and IPFS. No API key, no subgraph, no dependencies. Read-only: it never touches a wallet.

Page: https://chenyiheng162-byte.github.io/rain-ledger/

## Why

I found no public list of the Rain markets that are still waiting for a result. Two things also make its data easy to miss:

- The live app creates markets from factory `0x38B3Ba1ee001E6785224E31b3031ae96CA06C677`, whose contracts differ from the older ones: each option of a market gets its own Yes/No result. The newer [`rain-sdk-v2`](https://www.npmjs.com/package/rain-sdk-v2) package uses this factory. The older `@buidlrrr/rain-sdk` 2.0.0 still uses `0xA8640B62D755e42C9ed6A86d0fc65CE09e31F264`, is not marked deprecated on npm, and is still linked from the [SDK guide in rain1-labs/docs](https://github.com/rain1-labs/docs/blob/main/For-Developers/Rain-Builders.mdx) (checked 25 December 2026). If you are building on Rain, check which one you installed.
- DefiLlama's `rain-one` adapter does not list the newer factory either. [defillama/index.js](defillama/index.js) is a proposed fix.

rain-ledger reads all three factories.

## What it found on 24 December 2026

Read between blocks 536,192,530 and 536,193,396.

| | First factory | Second | Third (live app) | Total |
|---|---|---|---|---|
| Markets | 2,471 | 381 | 638 | 3,490 |
| Public markets | 1,320 | 199 | 613 | 2,132 |
| Questions with their own result | 2,471 | 381 | 2,288 | 5,140 |
| Public questions past the result deadline with no winner | 83 | 35 | 101 | 219 |
| USD₮0 held by markets with an open question | 8,506 | 668 | 148,653 | 157,827 |

The overdue questions are mostly old and small: 210 of the 219 are more than 30 days late, and together they record about 7,667 USD₮0 and 11,124 RAIN. Checked against Rain's public API on 25 December: 30 of the 101 third-factory ones are in 8 markets it still lists (28 questions in 6 markets shown as `Live`, 2 questions in 2 markets as `Pending_Finalization`); the other 71, and everything on the first two factories, are in markets it does not list.

Two checks against other sources:

- **DefiLlama** showed a TVL of $9,164 the same day. The first two factories hold 9,174 USD₮0 here, so the difference to the total is the third factory.
- **DefiLlama's adapter test**, run on 25 December in this repository's `defillama` workflow, gave a TVL of 9.17 thousand USD with their current file and 157.72 thousand with [defillama/index.js](defillama/index.js).
- **Rain's own API** listed 474 public markets, all from the third factory. All were found on chain, and the result matched for every option (1,627 of 1,627, of which 1,463 have a winner and the rest have none yet).

## Use

Node 20 or newer.

```sh
node src/cli.js snapshot --cache .cache --out docs/snapshot.json
node src/cli.js overdue --in docs/snapshot.json
node src/cli.js csv --in docs/snapshot.json --out rain.csv
```

The first run fetches about 2,100 rules files from public IPFS gateways, which limit the rate, so allow half an hour or more. `--rules-minutes 10` stops fetching after ten minutes; the files left over are marked `not-fetched-yet` and the next run with the same cache continues, open markets first. `--rpc` and `--gateway` choose other endpoints.

```js
import { createRpc, snapshot } from './src/index.js';
const { markets } = await snapshot({ rpc: createRpc() });
```

## How it decides

- **Overdue**: the end time plus the market's `oracleEndTime` window has passed and the contract has no winner. Some questions name a later date than the contract's end time, so a missing result is not always a mistake.
- **Rules**: a file is used only if its bytes hash to the CID stored on chain. Otherwise the reason is recorded, for example `hash-mismatch`.
- **Flags**: `option-count-differs`, `end-time-differs` (open questions only, because closing a question moves its end time) and `almost-no-rules-text` (under 40 characters).
- **Private markets**: counted, but their rules are neither fetched nor linked.

## Limits

- 475 early pools of the first factory do not say whether an AI resolves them. That field is `null` there.
- `funds` is what the contract records for a question. `balance` is the market's real token balance.
- The third factory's ABI was taken from the live app's public JavaScript. `rain-sdk-v2` publishes one too.
- Public RPC nodes drop old state quickly, so each factory is read at its own recent block.

Independent project, not affiliated with Rain. Written with AI assistance. MIT license, except `defillama/index.js`: it is a modified copy of the adapter in [DefiLlama/DefiLlama-Adapters](https://github.com/DefiLlama/DefiLlama-Adapters), and the original code in it remains theirs.
