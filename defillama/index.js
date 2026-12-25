// Proposed replacement for projects/rain-one/index.js in DefiLlama/DefiLlama-Adapters.
// Based on their file; the original code remains theirs and is not covered by this repository's MIT license.
// It adds the third factory. Everything about the first two is unchanged.
const { sumTokens2 } = require('../helper/unwrapLPs')
const { getLogs } = require('../helper/cache/getLogs')
const ADDRESSES = require('../helper/coreAssets.json')

const FACTORIES = [
  { target: "0xccCB3C03D9355B01883779EF15C1Be09cf3623F1", fromBlock: 307025521 }, // v1
  { target: "0xA8640B62D755e42C9ed6A86d0fc65CE09e31F264", fromBlock: 446257605 }, // v2, deployed 2026-03-27
]
// v3 has no allPools/totalPools, and every option of a market is finalized on its own
const FACTORY_V3 = { target: "0x38B3Ba1ee001E6785224E31b3031ae96CA06C677", fromBlock: 469966852 } // first market
const POOL_CREATED_V3 = 'event PoolCreated(address indexed poolAddress, address indexed poolCreator, string uri, uint8 tradingModel)'
const RAIN_RISK_MARKET_RESERVOIR = "0x3783c98C39c48750D92A7086D3EacBD231EF26b5"
const RAIN = "0x25118290e6A5f4139381D072181157035864099d"

async function getOpenPoolsV3(api, block) {
  if (block < FACTORY_V3.fromBlock) return []
  const logs = await getLogs({ api, ...FACTORY_V3, eventAbi: POOL_CREATED_V3, onlyArgs: true })
  const pools = logs.map(i => i.poolAddress)
  const counts = await api.multiCall({ abi: 'uint256:numberOfOptions', calls: pools })
  const calls = pools.flatMap((target, i) => Array.from({ length: Number(counts[i]) }, (_, j) => ({ target, params: [j + 1] })))
  const finalized = await api.multiCall({ abi: 'function optionFinalized(uint256) view returns (bool)', calls })
  return [...new Set(calls.filter((_, i) => !finalized[i]).map(i => i.target))]
}

// tvl and staking run side by side on the same block and need the same list, so read it once.
// Reading it twice doubles the log requests and public nodes answer 429.
const openPoolTokens = {}
async function getOpenPoolTokens(api) {
  const block = await api.getBlock()
  return openPoolTokens[block] ??= readOpenPoolTokens(api, block)
}

// [baseToken, pool] for every market that has not been finalized yet
async function readOpenPoolTokens(api, block) {
  const pools = []
  for (const { target, fromBlock } of FACTORIES) {
    if (block < fromBlock) continue
    pools.push(...await api.fetchList({ target, itemAbi: 'allPools', lengthAbi: 'totalPools' }))
  }
  const finalized = await api.multiCall({ abi: 'bool:poolFinalized', calls: pools })
  const openPools = pools.filter((_, i) => !finalized[i])
  openPools.push(...await getOpenPoolsV3(api, block))
  const tokens = await api.multiCall({ abi: 'address:baseToken', calls: openPools })
  return tokens.map((token, i) => [token, openPools[i]])
}

const isRain = ([token]) => token.toLowerCase() === RAIN.toLowerCase()

async function tvl(api) {
  const tokensAndOwners = (await getOpenPoolTokens(api)).filter(i => !isRain(i))
  tokensAndOwners.push([ADDRESSES.arbitrum.USDT, RAIN_RISK_MARKET_RESERVOIR])
  return sumTokens2({ api, tokensAndOwners, resolveLP: true })
}

async function staking(api) {
  const tokensAndOwners = (await getOpenPoolTokens(api)).filter(isRain)
  return sumTokens2({ api, tokensAndOwners })
}

module.exports = {
  methodology: "TVL is the base token held by markets that have not been finalized yet, plus the USDT in the risk market reservoir. A market from the newest factory counts until all of its options are finalized. Funds left unclaimed in finalized markets are not counted. RAIN held by open RAIN markets is counted as staking.",
  arbitrum: { tvl, staking },
}
