// Event topics and 4-byte selectors are keccak-256 hashes of the signatures in
// the comments. Generation 3 is the factory the live app at rain.trade uses.
// Generation 2 is the one @buidlrrr/rain-sdk 2.0.0 ships with. Generation 1 is the
// first factory. A trailing `true` marks a view that some of its early pools lack.
export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
// PoolTokenSet(address,address,uint256,string,string), same on both factories
export const POOL_TOKEN_SET = '0x6b7553f0ac45ab68fff6c896bb192b7c9c3f4686fd11688103a66c9f8e0e4089';

export const BALANCE_OF = '70a08231'; // balanceOf(address)

const COMMON = [
  ['numberOfOptions', '87ed3ecf', 'uint'],
  ['startTime', '78e97925', 'uint'],
  ['endTime', '3197cbb6', 'uint'],
  ['oracleEndTime', '4d2ee9f5', 'uint'],
  ['isPublic', 'dc9a1535', 'bool'],
  ['baseToken', 'c55dae63', 'address'],
  ['baseTokenDecimals', '82aa1c88', 'uint'],
  ['resolverIsAI', 'c29526ce', 'bool'],
];

// PoolCreated(address,address,string)
const POOL_CREATED = '0x497623963d38fe124cbfd29097a076d20afd5f5c879d864c597b14ed16a70e55';
const SINGLE_RESULT = [
  ['poolFinalized', '5c66edc8', 'bool'],
  ['winner', 'dfbf53ae', 'uint'],
  ['allFunds', 'd254baa6', 'uint'],
  ['resolver', '04f3bcec', 'address'],
];
const lacking = ['baseTokenDecimals', 'resolverIsAI'];

export const GENERATIONS = [
  {
    generation: 1,
    factory: '0xccCB3C03D9355B01883779EF15C1Be09cf3623F1',
    fromBlock: 307_025_521,
    created: POOL_CREATED,
    marketViews: [
      ...COMMON.map((v) => (lacking.includes(v[0]) ? [...v, true] : v)),
      ...SINGLE_RESULT,
      ['isDisputed', '0335729e', 'bool', true],
      ['isAppealed', '66b414a8', 'bool', true],
    ],
    questionViews: null, // the whole market has one result
  },
  {
    generation: 2,
    factory: '0xA8640B62D755e42C9ed6A86d0fc65CE09e31F264',
    fromBlock: 446_000_000,
    created: POOL_CREATED,
    marketViews: [
      ...COMMON,
      ...SINGLE_RESULT,
      ['isDisputed', '0335729e', 'bool'],
      ['isAppealed', '66b414a8', 'bool'],
    ],
    questionViews: null,
  },
  {
    generation: 3,
    factory: '0x38B3Ba1ee001E6785224E31b3031ae96CA06C677',
    fromBlock: 469_000_000,
    created: '0x47b274f6256d46ad05bc4e2c39226ef1b58961aa3843f313fd4fc7fce8f040e9', // PoolCreated(address,address,string,uint8)
    marketViews: COMMON,
    questionViews: [ // each takes the 1-based option number
      ['endTime', '77e7da84', 'uint'], // optionEndTime(uint256)
      ['finalized', 'd9234b3e', 'bool'], // optionFinalized(uint256)
      ['winner', 'f7dba04b', 'uint'], // optionWinner(uint256): 1 = Yes, 2 = No
      ['funds', '6cd93c9f', 'uint'], // optionTotalFunds(uint256)
      ['disputed', '27db2820', 'bool'], // isOptionDisputed(uint256)
      ['appealed', '80643946', 'bool'], // isOptionAppealed(uint256)
      ['resolver', '5b63f080', 'address'], // optionResolver(uint256)
    ],
  },
];

const pad = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const num = (n) => pad(BigInt(n).toString(16));

/** Calldata for a view that takes one uint256 or address. */
export const withUint = (selector, n) => selector + num(n);

/** Encode Multicall3.aggregate3((address,bool,bytes)[]) with failures allowed. */
export function encodeAggregate3(calls) {
  const tuples = calls.map(({ target, data }) => {
    const bytes = data.length / 2;
    return pad(target) + num(1) + num(96) + num(bytes) + data.padEnd(Math.ceil(bytes / 32) * 64, '0');
  });
  let offset = calls.length * 32;
  const heads = tuples.map((t) => { const h = num(offset); offset += t.length / 2; return h; });
  return '0x82ad56cb' + num(32) + num(calls.length) + heads.join('') + tuples.join('');
}

const word = (hex, byte) => {
  const w = hex.slice(byte * 2, byte * 2 + 64);
  if (w.length !== 64) throw new Error('truncated ABI data');
  return w;
};
const at = (hex, byte) => Number(BigInt('0x' + word(hex, byte)));

/** Decode (bool success, bytes returnData)[]; failed or empty calls become null. */
export function decodeAggregate3(data) {
  const hex = data.replace(/^0x/, '');
  const base = at(hex, 0);
  const n = at(hex, base);
  const out = [];
  for (let i = 0; i < n; i++) {
    const p = base + 32 + at(hex, base + 32 + i * 32);
    const ok = at(hex, p) === 1;
    const b = p + at(hex, p + 32);
    out.push(ok && at(hex, b) >= 32 ? word(hex, b + 32) : null);
  }
  return out;
}

export function decodeWord(w, type) {
  if (w === null) return null;
  if (type === 'address') return '0x' + w.slice(24);
  const v = BigInt('0x' + w);
  return type === 'bool' ? v === 1n : v;
}

/** Decode the dynamic string whose offset sits in the given head slot. */
export function decodeString(data, slot = 0) {
  const hex = data.replace(/^0x/, '');
  const p = at(hex, slot * 32);
  const len = at(hex, p);
  const body = hex.slice((p + 32) * 2, (p + 32 + len) * 2);
  if (body.length !== len * 2) throw new Error('truncated ABI string');
  return Buffer.from(body, 'hex').toString('utf8');
}
