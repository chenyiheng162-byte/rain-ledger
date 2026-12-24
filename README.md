# rain-ledger

Read every market on [Rain](https://rain.one), its published rules and its resolution state straight from Arbitrum and IPFS. No API key, no subgraph, no dependencies. Read-only: it never touches a wallet.

Page: https://chenyiheng162-byte.github.io/rain-ledger/

## Why

I found no public list of the Rain markets that are still waiting for a result. Two things also make its data easy to miss:

- `@buidlrrr/rain-sdk` 2.0.0, the latest on npm, points to factory `0xA8640B62D755e42C9ed6A86d0fc65CE09e31F264`. The live app creates markets from `0x38B3Ba1ee001E6785224E31b3031ae96CA06C677`, whose contracts have a different ABI: each option of a market gets its own Yes/No result.
- DefiLlama's `rain-one` adapter does not list the newer factory either.

rain-ledger reads both factories.

## What it found on 24 December 2026

Blocks 536,184,419 and 536,184,451, one per factory.

| | |
|---|---|
| Markets | 1,019 (381 on the older factory, 638 on the newer) |
| Questions with their own result | 2,669 |
| Past the result deadline with no winner | 208, of which 136 are public |
| Trading | 147 |
| Went to dispute or appeal | 36 |
| USD₮0 held by newer-factory markets with an open question | 148,652.73 |

DefiLlama showed a TVL of $9,165 for Rain the same day.

Check against Rain's own API: all 474 public markets it listed were found on chain, and the winner matched for every option (1,627 of 1,627, counting "no winner yet" as a value).

## Use

Node 20 or newer.

```sh
node src/cli.js snapshot --cache .cache --out docs/snapshot.json
node src/cli.js overdue --in docs/snapshot.json
node src/cli.js csv --in docs/snapshot.json --out rain.csv
```

The first run fetches about 1,000 rules files from public IPFS gateways, which limit the rate, so allow ten minutes or more. Later runs reuse the cache. `--rpc` and `--gateway` choose other endpoints.

```js
import { createRpc, snapshot } from './src/index.js';
const { markets } = await snapshot({ rpc: createRpc() });
```

## How it decides

- **Overdue**: the end time plus the market's `oracleEndTime` window has passed and the contract has no winner. Some questions name a later date than the contract's end time, so a missing result is not always a mistake.
- **Rules**: a file is used only if its bytes hash to the CID stored on chain. Otherwise the reason is recorded, for example `hash-mismatch`.
- **Flags**: `option-count-differs`, `end-time-differs` (open questions only, because closing a question moves its end time) and `almost-no-rules-text` (under 40 characters).
- **Private markets**: counted, but their question text is left out of the output.

## Limits

- The first Rain factory (`0xccCB3C03D9355B01883779EF15C1Be09cf3623F1`) is not read.
- `funds` is what the contract records for a question. `balance` is the market's real token balance.
- The newer ABI was taken from the live app's public JavaScript because it is not in the npm package.
- Public RPC nodes drop old state quickly, so each factory is read at its own recent block.

Independent project, not affiliated with Rain. Written with AI assistance. MIT license.
