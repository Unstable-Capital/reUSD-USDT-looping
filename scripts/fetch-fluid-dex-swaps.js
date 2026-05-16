/**
 * Fetch all Swap events from the Fluid DEX reUSD/USDT pool.
 *
 * Usage: node scripts/fetch-fluid-dex-swaps.js [--days 30]
 *
 * Outputs NDJSON to data/fluid-dex-swaps.ndjson
 */

require('dotenv').configDotenv({ path: require('path').join(__dirname, '..', '.env') });
const { ethers } = require('ethers');
const fs = require('fs');
const path = require('path');

// ── Config ──────────────────────────────────────────────────────────────────
const RPC_URL = process.env.RPC_URL_MAINNET;
const POOL = '0xb96ceE75211700bc148B95B1C907D726791f4457';
const SWAP_TOPIC = '0xdc004dbca4ef9c966218431ee5d9133d337ad018dd5b5c5493722803f75c64f7';
const SWAP_ABI_TYPES = ['bool', 'uint256', 'uint256', 'address'];

const T0_DECIMALS = 18; // reUSD
const T1_DECIMALS = 6;  // USDT

const MAX_LOGS_CHUNK = 100_000;
const RETRY_OPTS = { retries: 5, delayMs: 500, factor: 2 };
const AVG_BLOCK_TIME = 12; // seconds

// ── Helpers ─────────────────────────────────────────────────────────────────

async function retry(fn, opts) {
  let lastErr;
  for (let i = 0; i <= opts.retries; i++) {
    try { return await fn(); }
    catch (e) {
      lastErr = e;
      if (i < opts.retries) {
        const delay = opts.delayMs * Math.pow(opts.factor, i);
        console.warn(`  retry ${i + 1}/${opts.retries} in ${delay}ms: ${e.message}`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }
  throw lastErr;
}

async function getBlockTimestamps(provider, blockNumbers) {
  const cache = {};
  // Batch in groups of 20 to avoid overwhelming RPC
  const unique = [...new Set(blockNumbers)].sort((a, b) => a - b);
  const batchSize = 20;
  for (let i = 0; i < unique.length; i += batchSize) {
    const batch = unique.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map(bn => retry(
        () => provider.getBlock(bn).then(b => ({ bn, ts: b.timestamp })),
        { retries: 3, delayMs: 300, factor: 2 }
      ))
    );
    for (const { bn, ts } of results) {
      cache[bn] = Number(ts);
    }
    if (i + batchSize < unique.length) {
      process.stdout.write(`  timestamps: ${Math.min(i + batchSize, unique.length)}/${unique.length}\r`);
    }
  }
  console.log(`  timestamps: ${unique.length}/${unique.length} resolved`);
  return cache;
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const daysArg = process.argv.includes('--days')
    ? parseInt(process.argv[process.argv.indexOf('--days') + 1])
    : 30;

  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const latestBlock = await provider.getBlockNumber();
  const blocksBack = Math.ceil((daysArg * 86400) / AVG_BLOCK_TIME);
  const fromBlock = Math.max(latestBlock - blocksBack, 0);

  console.log(`Fetching Fluid DEX swaps for reUSD/USDT pool`);
  console.log(`  pool:  ${POOL}`);
  console.log(`  range: ${fromBlock} → ${latestBlock} (${daysArg} days, ${latestBlock - fromBlock} blocks)`);

  // Fetch logs in chunks
  const allLogs = [];
  for (let start = fromBlock; start <= latestBlock; start += MAX_LOGS_CHUNK) {
    const end = Math.min(start + MAX_LOGS_CHUNK - 1, latestBlock);
    process.stdout.write(`  fetching logs ${start}-${end}...\r`);
    const logs = await retry(
      () => provider.getLogs({
        address: POOL.toLowerCase(),
        topics: [SWAP_TOPIC],
        fromBlock: start,
        toBlock: end,
      }),
      { ...RETRY_OPTS, label: `getLogs ${start}-${end}` }
    );
    allLogs.push(...logs);
  }
  console.log(`  fetched ${allLogs.length} raw swap logs                    `);

  if (allLogs.length === 0) {
    console.log('No swap events found in the specified range.');
    console.log('The Fluid DEX pool may have been deployed more recently.');
    // Try to find the earliest block with activity
    console.log('\nSearching for earliest swap event...');
    const searchLogs = await retry(
      () => provider.getLogs({
        address: POOL.toLowerCase(),
        topics: [SWAP_TOPIC],
        fromBlock: 0,
        toBlock: latestBlock,
      }),
      RETRY_OPTS
    );
    if (searchLogs.length > 0) {
      console.log(`  Found ${searchLogs.length} total swaps. Earliest at block ${searchLogs[0].blockNumber}`);
      allLogs.push(...searchLogs);
    } else {
      console.log('  No swap events exist for this pool at all.');
      return;
    }
  }

  // Resolve timestamps
  console.log('Resolving block timestamps...');
  const blockNumbers = allLogs.map(l => l.blockNumber);
  const tsCache = await getBlockTimestamps(provider, blockNumbers);

  // Decode events
  const decoder = ethers.AbiCoder.defaultAbiCoder();
  const swaps = [];

  for (const log of allLogs) {
    const decoded = decoder.decode(SWAP_ABI_TYPES, log.data);
    const swap0to1 = decoded[0];
    const amountIn = decoded[1];
    const amountOut = decoded[2];

    const inDecimals = swap0to1 ? T0_DECIMALS : T1_DECIMALS;
    const outDecimals = swap0to1 ? T1_DECIMALS : T0_DECIMALS;
    const amountInFloat = parseFloat(ethers.formatUnits(amountIn, inDecimals));
    const amountOutFloat = parseFloat(ethers.formatUnits(amountOut, outDecimals));

    if (amountInFloat === 0 || amountOutFloat === 0) continue;

    // Signed amounts (negative = sold by user)
    let token0Amount, token1Amount;
    if (swap0to1) {
      token0Amount = -amountInFloat;
      token1Amount = amountOutFloat;
    } else {
      token0Amount = amountOutFloat;
      token1Amount = -amountInFloat;
    }

    // midPrice in USDT/reUSD terms (token1/token0)
    const midPrice = swap0to1
      ? amountOutFloat / amountInFloat
      : amountInFloat / amountOutFloat;

    const timestamp = tsCache[log.blockNumber] || 0;

    swaps.push({
      id: `${log.transactionHash}-${log.index}`,
      blockNumber: log.blockNumber,
      logIndex: log.index,
      timestamp,
      date: timestamp ? new Date(timestamp * 1000).toISOString() : null,
      swap0to1,
      token0Amount: token0Amount.toString(),
      token1Amount: token1Amount.toString(),
      midPrice: midPrice.toString(),
      amountInUsd: swap0to1
        ? (amountInFloat * midPrice).toFixed(2)  // reUSD amount * USDT price
        : amountInFloat.toFixed(2),               // USDT amount directly
      dex: 'fluid-dex',
      poolAddress: POOL.toLowerCase(),
    });
  }

  // Sort by block, then logIndex
  swaps.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);

  // Write output
  const outDir = path.join(__dirname, '..', 'data');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'fluid-dex-swaps.ndjson');
  const lines = swaps.map(s => JSON.stringify(s)).join('\n') + '\n';
  fs.writeFileSync(outFile, lines);

  console.log(`\nResults:`);
  console.log(`  ${swaps.length} swaps written to ${outFile}`);
  if (swaps.length > 0) {
    const first = swaps[0];
    const last = swaps[swaps.length - 1];
    console.log(`  date range: ${first.date} → ${last.date}`);
    console.log(`  block range: ${first.blockNumber} → ${last.blockNumber}`);

    // Price stats
    const prices = swaps.map(s => parseFloat(s.midPrice));
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    const avgP = prices.reduce((a, b) => a + b, 0) / prices.length;
    console.log(`  midPrice range: ${minP.toFixed(6)} - ${maxP.toFixed(6)} (avg ${avgP.toFixed(6)})`);

    // Volume
    const totalVolUsd = swaps.reduce((sum, s) => sum + parseFloat(s.amountInUsd), 0);
    console.log(`  total volume: $${(totalVolUsd / 1e6).toFixed(2)}M`);

    // Show a few samples
    console.log(`\n  Sample swaps (first 5):`);
    for (const s of swaps.slice(0, 5)) {
      const dir = s.swap0to1 ? 'reUSD→USDT' : 'USDT→reUSD';
      console.log(`    ${s.date} | ${dir} | midPrice=${parseFloat(s.midPrice).toFixed(6)} | $${s.amountInUsd}`);
    }
    console.log(`  ...`);
    console.log(`  Sample swaps (last 5):`);
    for (const s of swaps.slice(-5)) {
      const dir = s.swap0to1 ? 'reUSD→USDT' : 'USDT→reUSD';
      console.log(`    ${s.date} | ${dir} | midPrice=${parseFloat(s.midPrice).toFixed(6)} | $${s.amountInUsd}`);
    }
  }
}

main().catch(e => { console.error(e); process.exit(1); });
