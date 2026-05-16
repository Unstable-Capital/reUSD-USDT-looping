#!/usr/bin/env node
/**
 * Test script: Fluid DEX price and reserve queries via resolver contracts.
 *
 * Demonstrates:
 *   1. Mid-price equivalent via getDexPricesAndExchangePrices() -> centerPrice
 *   2. Historical price queries via --block parameter
 *   3. Reserve (TVL) queries via getDexCollateralReserves / getDexDebtReserves
 *   4. Historical reserve queries for TVL time series
 *
 * Pool:     reUSD/USDT  0xb96ceE75211700bc148B95B1C907D726791f4457
 * Resolver: FluidDexResolver  0x11D80CfF056Cef4F9E6d23da8672fE9873e5cC07
 * ReservesResolver: 0x05Bd8269A20C472b148246De20E6852091BF16Ff
 *
 * Usage:
 *   node scripts/test-fluid-dex-prices.js
 *   node scripts/test-fluid-dex-prices.js --block 24650000
 */

require('dotenv').configDotenv({ path: require('path').join(__dirname, '..', '.env') });
const { execSync } = require('child_process');

const RPC_URL = process.env.RPC_URL_MAINNET;
const POOL = '0xb96ceE75211700bc148B95B1C907D726791f4457';
const RESOLVER = '0x11D80CfF056Cef4F9E6d23da8672fE9873e5cC07';
const RESERVES_RESOLVER = '0x05Bd8269A20C472b148246De20E6852091BF16Ff';

const T0_DECIMALS = 18; // reUSD
const T1_DECIMALS = 6;  // USDT

// Prices in Fluid DEX are scaled to 1e27
const PRICE_SCALE = 1e27;

function cast(to, sig, args = [], blockNum = null) {
  const blockArg = blockNum ? `--block ${blockNum}` : '';
  const argsStr = args.join(' ');
  const cmd = `cast call ${to} "${sig}" ${argsStr} --rpc-url ${RPC_URL} ${blockArg} 2>&1`;
  try {
    return execSync(cmd, { encoding: 'utf8', timeout: 30000 }).trim();
  } catch (err) {
    return `ERROR: ${err.message.split('\n')[0]}`;
  }
}

function parseTupleOutput(raw) {
  // cast outputs tuples like: (val1, val2, ...) with optional annotations like [1e12]
  // Strip annotations and parse
  const cleaned = raw.replace(/\s*\[.*?\]/g, '');
  const match = cleaned.match(/\((.*)\)/s);
  if (!match) return [cleaned];
  return match[1].split(',').map(s => s.trim());
}

function formatPrice(rawStr) {
  try {
    const n = BigInt(rawStr);
    const price = Number(n) / PRICE_SCALE;
    return price.toFixed(8);
  } catch {
    return rawStr;
  }
}

function formatToken0(rawStr) {
  try {
    const n = BigInt(rawStr);
    return (Number(n) / 1e18).toFixed(4);
  } catch {
    return rawStr;
  }
}

function formatToken1(rawStr) {
  try {
    const n = BigInt(rawStr);
    return (Number(n) / 1e6).toFixed(4);
  } catch {
    return rawStr;
  }
}

async function getBlockTimestamp(blockNum) {
  const resp = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber',
      params: ['0x' + blockNum.toString(16), false] }),
  });
  const json = await resp.json();
  return json.result ? Number(json.result.timestamp) : null;
}

async function queryPrices(blockNum = null) {
  const label = blockNum ? `block ${blockNum}` : 'latest';

  // PricesAndExchangePrice struct:
  //   lastStoredPrice, centerPrice, upperRange, lowerRange, geometricMean,
  //   supplyToken0ExPrice, borrowToken0ExPrice, supplyToken1ExPrice, borrowToken1ExPrice
  const raw = cast(
    RESOLVER,
    'getDexPricesAndExchangePrices(address)((uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256))',
    [POOL],
    blockNum
  );

  if (raw.startsWith('ERROR')) return { error: raw, block: label };

  const vals = parseTupleOutput(raw);
  return {
    block: label,
    lastStoredPrice: formatPrice(vals[0]),
    centerPrice: formatPrice(vals[1]),
    upperRange: formatPrice(vals[2]),
    lowerRange: formatPrice(vals[3]),
    geometricMean: formatPrice(vals[4]),
    supplyToken0ExPrice: vals[5],
    borrowToken0ExPrice: vals[6],
    supplyToken1ExPrice: vals[7],
    borrowToken1ExPrice: vals[8],
    raw: vals,
  };
}

async function queryCollateralReserves(blockNum = null) {
  const label = blockNum ? `block ${blockNum}` : 'latest';

  // CollateralReserves struct:
  //   token0RealReserves, token1RealReserves, token0ImaginaryReserves, token1ImaginaryReserves
  const raw = cast(
    RESOLVER,
    'getDexCollateralReserves(address)((uint256,uint256,uint256,uint256))',
    [POOL],
    blockNum
  );

  if (raw.startsWith('ERROR')) return { error: raw, block: label };

  const vals = parseTupleOutput(raw);
  return {
    block: label,
    token0RealReserves: formatToken0(vals[0]),
    token1RealReserves: formatToken1(vals[1]),
    token0ImaginaryReserves: formatToken0(vals[2]),
    token1ImaginaryReserves: formatToken1(vals[3]),
    raw: vals,
  };
}

async function queryDebtReserves(blockNum = null) {
  const label = blockNum ? `block ${blockNum}` : 'latest';

  // DebtReserves struct:
  //   token0Debt, token1Debt, token0RealReserves, token1RealReserves,
  //   token0ImaginaryReserves, token1ImaginaryReserves
  const raw = cast(
    RESOLVER,
    'getDexDebtReserves(address)((uint256,uint256,uint256,uint256,uint256,uint256))',
    [POOL],
    blockNum
  );

  if (raw.startsWith('ERROR')) return { error: raw, block: label };

  const vals = parseTupleOutput(raw);
  return {
    block: label,
    token0Debt: formatToken0(vals[0]),
    token1Debt: formatToken1(vals[1]),
    token0RealReserves: formatToken0(vals[2]),
    token1RealReserves: formatToken1(vals[3]),
    token0ImaginaryReserves: formatToken0(vals[4]),
    token1ImaginaryReserves: formatToken1(vals[5]),
    raw: vals,
  };
}

async function queryDexState(blockNum = null) {
  const label = blockNum ? `block ${blockNum}` : 'latest';

  // DexState struct (first few key fields):
  //   lastToLastStoredPrice, lastStoredPrice, centerPrice, lastUpdateTimestamp, ...
  // We'll read raw and decode the first 3 uint256 values + timestamp
  const raw = cast(RESOLVER, 'getDexState(address)', [POOL], blockNum);

  if (raw.startsWith('ERROR')) return { error: raw, block: label };

  // Raw hex - decode manually (each uint256 = 32 bytes = 64 hex chars)
  const hex = raw.replace('0x', '');
  const slot = (i) => BigInt('0x' + hex.slice(i * 64, (i + 1) * 64));

  return {
    block: label,
    lastToLastStoredPrice: formatPrice(slot(0).toString()),
    lastStoredPrice: formatPrice(slot(1).toString()),
    centerPrice: formatPrice(slot(2).toString()),
    lastUpdateTimestamp: Number(slot(3)),
    lastUpdateDate: new Date(Number(slot(3)) * 1000).toISOString(),
    lastPricesTimeDiff: Number(slot(4)),
    totalSupplyShares: slot(7).toString(),
    totalBorrowShares: slot(8).toString(),
    isSwapAndArbitragePaused: slot(9) !== 0n,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const blockIdx = args.indexOf('--block');
  const specificBlock = blockIdx !== -1 ? Number(args[blockIdx + 1]) : null;

  console.log('==========================================================');
  console.log('  Fluid DEX Price & Reserve Query Test');
  console.log('  Pool: reUSD/USDT (0xb96ceE75211700bc148B95B1C907D726791f4457)');
  console.log('==========================================================\n');

  // ── QUESTION 1: Mid-price equivalent ──
  console.log('── QUESTION 1: Does Fluid DEX have a mid-price equivalent? ──\n');

  console.log('1a. getDexPricesAndExchangePrices() — the primary price query:\n');
  const prices = await queryPrices(specificBlock);
  if (prices.error) {
    console.log(`  ERROR: ${prices.error}\n`);
  } else {
    console.log(`  Block: ${prices.block}`);
    console.log(`  lastStoredPrice: ${prices.lastStoredPrice}  (most recent swap price)`);
    console.log(`  centerPrice:     ${prices.centerPrice}  (** THIS IS THE MID-PRICE EQUIVALENT **)`);
    console.log(`  upperRange:      ${prices.upperRange}  (upper bound of liquidity range)`);
    console.log(`  lowerRange:      ${prices.lowerRange}  (lower bound of liquidity range)`);
    console.log(`  geometricMean:   ${prices.geometricMean}  (geometric mean of range bounds)`);
    console.log(`  supplyToken0ExPrice: ${prices.supplyToken0ExPrice}  (reUSD exchange price, 1e12 scale)`);
    console.log(`  borrowToken0ExPrice: ${prices.borrowToken0ExPrice}  (reUSD borrow exchange price)`);
    console.log(`  supplyToken1ExPrice: ${prices.supplyToken1ExPrice}  (USDT supply exchange price)`);
    console.log(`  borrowToken1ExPrice: ${prices.borrowToken1ExPrice}  (USDT borrow exchange price)`);
    console.log(`\n  NOTE: Prices are in 1e27 scale. Divide by 1e27 to get token1/token0 ratio.`);
    console.log(`  centerPrice ${prices.centerPrice} means 1 reUSD = ${prices.centerPrice} USDT`);
    console.log(`  (accounting for decimal difference: reUSD has 18 decimals, USDT has 6 decimals,`);
    console.log(`   so the price is already adjusted for the 1e12 decimal difference)\n`);
  }

  console.log('1b. getDexState() — additional state including stored prices:\n');
  const state = await queryDexState(specificBlock);
  if (state.error) {
    console.log(`  ERROR: ${state.error}\n`);
  } else {
    console.log(`  Block: ${state.block}`);
    console.log(`  lastToLastStoredPrice: ${state.lastToLastStoredPrice}`);
    console.log(`  lastStoredPrice:       ${state.lastStoredPrice}`);
    console.log(`  centerPrice:           ${state.centerPrice}`);
    console.log(`  lastUpdateTimestamp:   ${state.lastUpdateTimestamp} (${state.lastUpdateDate})`);
    console.log(`  lastPricesTimeDiff:    ${state.lastPricesTimeDiff}s`);
    console.log(`  totalSupplyShares:     ${state.totalSupplyShares}`);
    console.log(`  totalBorrowShares:     ${state.totalBorrowShares}`);
    console.log(`  isSwapAndArbitragePaused: ${state.isSwapAndArbitragePaused}\n`);
  }

  // ── QUESTION 2: Reserve (TVL) queries ──
  console.log('── QUESTION 2: Can we get DEX TVL / reserves from resolver? ──\n');

  console.log('2a. getDexCollateralReserves() — current collateral reserves:\n');
  const colReserves = await queryCollateralReserves(specificBlock);
  if (colReserves.error) {
    console.log(`  ERROR: ${colReserves.error}\n`);
  } else {
    console.log(`  Block: ${colReserves.block}`);
    console.log(`  token0RealReserves (reUSD):     ${colReserves.token0RealReserves}`);
    console.log(`  token1RealReserves (USDT):      ${colReserves.token1RealReserves}`);
    console.log(`  token0ImaginaryReserves (reUSD): ${colReserves.token0ImaginaryReserves}`);
    console.log(`  token1ImaginaryReserves (USDT):  ${colReserves.token1ImaginaryReserves}`);
    console.log(`\n  REAL reserves = actual tokens in the pool (TVL)`);
    console.log(`  IMAGINARY reserves = virtual reserves for AMM curve math\n`);
  }

  console.log('2b. getDexDebtReserves() — debt reserves:\n');
  const debtReserves = await queryDebtReserves(specificBlock);
  if (debtReserves.error) {
    console.log(`  ERROR: ${debtReserves.error}\n`);
  } else {
    console.log(`  Block: ${debtReserves.block}`);
    console.log(`  token0Debt (reUSD):              ${debtReserves.token0Debt}`);
    console.log(`  token1Debt (USDT):               ${debtReserves.token1Debt}`);
    console.log(`  token0RealReserves (reUSD):      ${debtReserves.token0RealReserves}`);
    console.log(`  token1RealReserves (USDT):       ${debtReserves.token1RealReserves}`);
    console.log(`  token0ImaginaryReserves (reUSD): ${debtReserves.token0ImaginaryReserves}`);
    console.log(`  token1ImaginaryReserves (USDT):  ${debtReserves.token1ImaginaryReserves}\n`);
  }

  // ── Historical test ──
  if (!specificBlock) {
    console.log('── Historical Block Test ──\n');
    const testBlocks = [24636449, 24650000, 24660000];
    for (const block of testBlocks) {
      const ts = await getBlockTimestamp(block);
      const p = await queryPrices(block);
      const r = await queryCollateralReserves(block);
      const dateStr = ts ? new Date(ts * 1000).toISOString() : 'unknown';

      if (p.error || r.error) {
        console.log(`  Block ${block} (${dateStr}): ERROR`);
        continue;
      }

      const t0Real = parseFloat(r.token0RealReserves);
      const t1Real = parseFloat(r.token1RealReserves);
      const tvl = t0Real * parseFloat(p.centerPrice) + t1Real;

      console.log(`  Block ${block} (${dateStr}):`);
      console.log(`    centerPrice: ${p.centerPrice}`);
      console.log(`    reUSD real: ${r.token0RealReserves}, USDT real: ${r.token1RealReserves}`);
      console.log(`    ~TVL: $${tvl.toFixed(2)}`);
    }
  }

  // ── Summary ──
  console.log('\n==========================================================');
  console.log('  SUMMARY');
  console.log('==========================================================');
  console.log(`
  QUESTION 1 — Mid-price equivalent:
    YES. Fluid DEX has a mid-price equivalent.

    The Swap event does NOT include post-swap price state.
    BUT the resolver contract provides:

    - getDexPricesAndExchangePrices(pool) -> centerPrice
      This is the pool's CENTER PRICE, equivalent to Uniswap's mid-price.
      It represents the pool's internal price independent of swap direction.

    - getDexState(pool) -> centerPrice, lastStoredPrice, lastToLastStoredPrice
      Also provides historical price points stored on-chain.

    - The pool contract itself has getPricesAndExchangePrices() but it uses
      a revert-with-data pattern (FluidDexPricesAndExchangeRates error).
      The resolver catches this revert and decodes it.

    Key functions:
      Resolver: 0x11D80CfF056Cef4F9E6d23da8672fE9873e5cC07
        getDexPricesAndExchangePrices(address) -> PricesAndExchangePrice
        getDexState(address) -> DexState
        getDexOraclePrice(address, uint256[]) -> Oracle[], currentPrice

    Price scale: 1e27 (divide raw value by 1e27 for token1-per-token0 price)

    These are callable at ANY historical block (with --block flag) as long as
    the resolver (deployed ~block 23850000) and pool (deployed block 24583529)
    both exist.

  QUESTION 2 — DEX TVL / reserve time series:
    YES. We can get reserves at any historical block.

    Functions:
      getDexCollateralReserves(pool) -> (token0Real, token1Real, token0Imaginary, token1Imaginary)
      getDexDebtReserves(pool) -> (token0Debt, token1Debt, token0Real, token1Real, token0Imaginary, token1Imaginary)

    - REAL reserves = actual tokens in the pool = TVL
    - IMAGINARY reserves = virtual reserves for AMM curve calculations
    - Both are callable at historical blocks with --block flag

    For TVL time series: query getDexCollateralReserves at each block of interest,
    multiply token0RealReserves by centerPrice, add token1RealReserves.

    No reserve-tracking events exist — the pool ONLY emits Swap events.
    But eth_call at historical blocks is the reliable approach.

    Limitations:
    - Pool deployed at block 24583529 (~recent)
    - Resolver deployed around block 23850000
    - Before pool deployment, queries return zeros
    - Alchemy free tier may rate-limit high-frequency historical queries
`);
}

main().catch(err => {
  console.error('FATAL:', err.message);
  process.exit(1);
});
