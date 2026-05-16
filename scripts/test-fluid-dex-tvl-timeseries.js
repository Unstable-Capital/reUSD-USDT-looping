#!/usr/bin/env node
/**
 * Test script: Build a TVL + price time series for the Fluid DEX reUSD/USDT pool
 * by querying the resolver at historical blocks.
 *
 * This proves that we can construct a full TVL time series from on-chain data
 * without relying on events (since the pool only emits Swap events with no
 * reserve/price state).
 *
 * Usage:
 *   node scripts/test-fluid-dex-tvl-timeseries.js
 *   node scripts/test-fluid-dex-tvl-timeseries.js --step 1000    # every 1000 blocks
 *   node scripts/test-fluid-dex-tvl-timeseries.js --json          # output as JSON
 */

require('dotenv').configDotenv({ path: require('path').join(__dirname, '..', '.env') });
const { execSync } = require('child_process');

const RPC_URL = process.env.RPC_URL_MAINNET;
const POOL = '0xb96ceE75211700bc148B95B1C907D726791f4457';
const RESOLVER = '0x11D80CfF056Cef4F9E6d23da8672fE9873e5cC07';

const POOL_DEPLOY_BLOCK = 24583529;
const PRICE_SCALE = 1e27;

function cast(to, sig, args = [], blockNum = null) {
  const blockArg = blockNum ? `--block ${blockNum}` : '';
  const argsStr = args.join(' ');
  const cmd = `cast call ${to} "${sig}" ${argsStr} --rpc-url ${RPC_URL} ${blockArg} 2>&1`;
  try {
    return execSync(cmd, { encoding: 'utf8', timeout: 30000 }).trim();
  } catch (err) {
    return null;
  }
}

function parseTuple(raw) {
  if (!raw) return null;
  const cleaned = raw.replace(/\s*\[.*?\]/g, '');
  const match = cleaned.match(/\((.*)\)/s);
  if (!match) return null;
  return match[1].split(',').map(s => s.trim());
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

async function getLatestBlock() {
  const resp = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
  });
  const json = await resp.json();
  return parseInt(json.result, 16);
}

async function querySnapshot(block) {
  // Get prices
  const priceRaw = cast(
    RESOLVER,
    'getDexPricesAndExchangePrices(address)((uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256))',
    [POOL],
    block
  );
  const priceVals = parseTuple(priceRaw);
  if (!priceVals || priceVals[1] === '0') return null; // No data or empty pool

  // Get collateral reserves
  const colRaw = cast(
    RESOLVER,
    'getDexCollateralReserves(address)((uint256,uint256,uint256,uint256))',
    [POOL],
    block
  );
  const colVals = parseTuple(colRaw);
  if (!colVals) return null;

  const centerPrice = Number(BigInt(priceVals[1])) / PRICE_SCALE;
  const lastStoredPrice = Number(BigInt(priceVals[0])) / PRICE_SCALE;
  const token0Real = Number(BigInt(colVals[0])) / 1e18; // reUSD (18 dec)
  const token1Real = Number(BigInt(colVals[1])) / 1e6;  // USDT (6 dec)
  const tvl = token0Real * centerPrice + token1Real;

  const ts = await getBlockTimestamp(block);

  return {
    block,
    timestamp: ts,
    date: ts ? new Date(ts * 1000).toISOString() : null,
    centerPrice: parseFloat(centerPrice.toFixed(8)),
    lastStoredPrice: parseFloat(lastStoredPrice.toFixed(8)),
    token0RealReserves: parseFloat(token0Real.toFixed(4)),
    token1RealReserves: parseFloat(token1Real.toFixed(4)),
    tvlUsd: parseFloat(tvl.toFixed(2)),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const jsonMode = args.includes('--json');
  const stepIdx = args.indexOf('--step');
  const step = stepIdx !== -1 ? Number(args[stepIdx + 1]) : 5000;

  const latestBlock = await getLatestBlock();
  // Start from first block where pool has meaningful data (a few blocks after deploy)
  const startBlock = POOL_DEPLOY_BLOCK + 50000; // Skip initial empty period
  const endBlock = latestBlock;

  console.error(`Building TVL time series for Fluid DEX reUSD/USDT pool`);
  console.error(`  Pool deployed: block ${POOL_DEPLOY_BLOCK}`);
  console.error(`  Range: ${startBlock} -> ${endBlock} (step ${step})`);
  console.error(`  Expected queries: ~${Math.ceil((endBlock - startBlock) / step)}`);

  const snapshots = [];
  for (let block = startBlock; block <= endBlock; block += step) {
    process.stderr.write(`  Querying block ${block}...  \r`);
    const snap = await querySnapshot(block);
    if (snap && snap.tvlUsd > 0) {
      snapshots.push(snap);
    }
  }
  // Always include latest
  const lastSnap = await querySnapshot(latestBlock);
  if (lastSnap && lastSnap.tvlUsd > 0) {
    snapshots.push(lastSnap);
  }

  process.stderr.write(`\n  Done: ${snapshots.length} snapshots with data\n\n`);

  if (jsonMode) {
    console.log(JSON.stringify(snapshots, null, 2));
  } else {
    console.log(`${'Block'.padStart(10)} | ${'Date'.padEnd(20)} | ${'CenterPrice'.padStart(12)} | ${'reUSD Reserves'.padStart(16)} | ${'USDT Reserves'.padStart(16)} | ${'TVL ($)'.padStart(16)}`);
    console.log('-'.repeat(105));
    for (const s of snapshots) {
      const dateStr = s.date ? s.date.slice(0, 19) : 'N/A';
      console.log(`${String(s.block).padStart(10)} | ${dateStr.padEnd(20)} | ${s.centerPrice.toFixed(6).padStart(12)} | ${s.token0RealReserves.toFixed(2).padStart(16)} | ${s.token1RealReserves.toFixed(2).padStart(16)} | ${s.tvlUsd.toFixed(2).padStart(16)}`);
    }

    if (snapshots.length > 1) {
      console.log(`\nPrice range: ${Math.min(...snapshots.map(s => s.centerPrice)).toFixed(6)} - ${Math.max(...snapshots.map(s => s.centerPrice)).toFixed(6)}`);
      console.log(`TVL range: $${Math.min(...snapshots.map(s => s.tvlUsd)).toFixed(2)} - $${Math.max(...snapshots.map(s => s.tvlUsd)).toFixed(2)}`);
    }
  }
}

main().catch(err => {
  console.error('FATAL:', err.message);
  process.exit(1);
});
