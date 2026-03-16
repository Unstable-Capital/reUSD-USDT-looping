#!/usr/bin/env node
/**
 * Fetches Fluid lending rate data from DeFiLlama yields API.
 *
 * Pool IDs (discovered via yields.llama.fi/pools):
 *   - Fluid Lending USDT supply:  4e8cc592-c8d5-4824-8155-128ba521e903
 *   - Fluid Lending reUSD supply: 8aaed9ce-cf57-45fa-b6dc-c45e3499f989   (reUSD/USDC underlying)
 *   - Fluid Lending reUSD supply: b8324a02-07e1-44ff-bb55-9d55ca98160e   (reUSD/USDT underlying)
 *   - Fluid DEX reUSD-USDT LP:    6e521995-76b1-4f60-8c66-767fd01ca5ab
 *
 * DeFiLlama provides ~1 data point per day.  For sub-daily granularity
 * you must use on-chain events (see fluid-onchain-rates.js).
 *
 * Usage:  node scripts/fluid-defillama-rates.js [--pool <id>] [--json]
 */

const POOL_IDS = {
  'fluid-lending-usdt':       '4e8cc592-c8d5-4824-8155-128ba521e903',
  'fluid-lending-reusd-usdc': '8aaed9ce-cf57-45fa-b6dc-c45e3499f989',
  'fluid-lending-reusd-usdt': 'b8324a02-07e1-44ff-bb55-9d55ca98160e',
  'fluid-dex-reusd-usdt':     '6e521995-76b1-4f60-8c66-767fd01ca5ab',
};

async function fetchPoolChart(poolId) {
  const url = `https://yields.llama.fi/chart/${poolId}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
  const json = await resp.json();
  return json.data || [];
}

async function fetchAllPools() {
  const url = 'https://yields.llama.fi/pools';
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const json = await resp.json();
  return json.data || [];
}

async function main() {
  const args = process.argv.slice(2);
  const jsonMode = args.includes('--json');
  const poolIdx = args.indexOf('--pool');
  const selectedPool = poolIdx !== -1 ? args[poolIdx + 1] : null;

  // ── 1. Current snapshot of all Fluid reUSD + USDT pools ──
  if (!jsonMode) console.log('=== Current Fluid Pool Snapshots ===\n');

  const allPools = await fetchAllPools();
  const fluidPools = allPools.filter(p => {
    const proj = (p.project || '').toLowerCase();
    const sym  = (p.symbol || '').toUpperCase();
    return proj.includes('fluid') && (sym.includes('REUSD') || sym === 'USDT');
  });

  if (!jsonMode) {
    for (const p of fluidPools) {
      console.log(`  ${p.project.padEnd(20)} ${p.symbol.padEnd(20)} TVL: $${(p.tvlUsd || 0).toLocaleString().padStart(15)}  APY: ${(p.apy || 0).toFixed(2)}%  (base ${(p.apyBase || 0).toFixed(2)}% + reward ${(p.apyReward || 0).toFixed(2)}%)`);
    }
    console.log();
  }

  // ── 2. Historical chart for selected or all known pools ──
  const poolsToFetch = selectedPool
    ? { [selectedPool]: POOL_IDS[selectedPool] || selectedPool }
    : POOL_IDS;

  const results = {};

  for (const [name, id] of Object.entries(poolsToFetch)) {
    const chart = await fetchPoolChart(id);
    results[name] = chart;

    if (!jsonMode) {
      console.log(`=== Historical: ${name} (${id}) — ${chart.length} data points ===`);
      if (chart.length === 0) {
        console.log('  (no data yet)\n');
        continue;
      }
      console.log('  Timestamp                    TVL ($)          APY Base   APY Reward  APY Total');
      console.log('  ' + '-'.repeat(95));
      for (const pt of chart.slice(-30)) {  // last 30 days
        const ts   = pt.timestamp?.slice(0, 19) || '?';
        const tvl  = (pt.tvlUsd || 0).toLocaleString().padStart(15);
        const base = (pt.apyBase ?? '-').toString().padStart(10);
        const rew  = (pt.apyReward ?? '-').toString().padStart(10);
        const tot  = (pt.apy ?? '-').toString().padStart(10);
        console.log(`  ${ts}   ${tvl}   ${base}   ${rew}   ${tot}`);
      }
      console.log();
    }
  }

  if (jsonMode) {
    console.log(JSON.stringify({ snapshot: fluidPools, historical: results }, null, 2));
  }
}

main().catch(err => {
  console.error('ERROR:', err.message);
  process.exit(1);
});
