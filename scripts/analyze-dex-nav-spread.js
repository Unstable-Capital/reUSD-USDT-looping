/**
 * Cross-match Fluid DEX swap midPrices against SharePriceSet NAV events
 * to compute the DEX-vs-fair-value spread.
 *
 * Usage: node scripts/analyze-dex-nav-spread.js
 *
 * Reads:
 *   data/fluid-dex-swaps.ndjson     (from fetch-fluid-dex-swaps.js)
 *   data/share-price-events-with-timestamps.ndjson (from fetch-share-price-events.js)
 *
 * Outputs:
 *   data/dex-nav-spread.ndjson      (each swap enriched with NAV and spread)
 */

const fs = require('fs');
const path = require('path');

const dataDir = path.join(__dirname, '..', 'data');

function readNdjson(file) {
  const content = fs.readFileSync(path.join(dataDir, file), 'utf8').trim();
  return content.split('\n').map(line => JSON.parse(line));
}

function main() {
  // Load data
  const swaps = readNdjson('fluid-dex-swaps.ndjson');
  const navEvents = readNdjson('share-price-events-with-timestamps.ndjson');

  console.log(`Loaded ${swaps.length} DEX swaps, ${navEvents.length} NAV events`);

  // Build NAV timeline sorted by block
  const navTimeline = navEvents
    .map(e => ({
      blockNumber: e.blockNumber,
      timestamp: e.timestamp,
      nav: parseFloat(e.newSharePrice),
    }))
    .sort((a, b) => a.blockNumber - b.blockNumber);

  // For each swap, find the most recent NAV at or before that block
  function getNavAtBlock(blockNumber) {
    let best = null;
    for (const n of navTimeline) {
      if (n.blockNumber <= blockNumber) best = n;
      else break;
    }
    return best;
  }

  const enriched = [];
  const spreads = [];

  for (const swap of swaps) {
    const nav = getNavAtBlock(swap.blockNumber);
    if (!nav) continue;

    const dexPrice = parseFloat(swap.midPrice);
    const navPrice = nav.nav;

    // Spread: how much DEX deviates from NAV
    // Positive = DEX premium (DEX > NAV), negative = DEX discount
    const spreadAbs = dexPrice - navPrice;
    const spreadBps = ((dexPrice / navPrice) - 1) * 10000;

    const record = {
      blockNumber: swap.blockNumber,
      timestamp: swap.timestamp,
      date: swap.date,
      dexMidPrice: dexPrice,
      nav: navPrice,
      navBlock: nav.blockNumber,
      navAge: swap.blockNumber - nav.blockNumber,  // blocks since last NAV update
      spreadAbs: parseFloat(spreadAbs.toFixed(8)),
      spreadBps: parseFloat(spreadBps.toFixed(2)),
      swap0to1: swap.swap0to1,
      amountInUsd: swap.amountInUsd,
      txId: swap.id,
    };

    enriched.push(record);
    spreads.push(spreadBps);
  }

  // Write enriched data
  const outFile = path.join(dataDir, 'dex-nav-spread.ndjson');
  fs.writeFileSync(outFile, enriched.map(r => JSON.stringify(r)).join('\n') + '\n');
  console.log(`\nWrote ${enriched.length} enriched records to ${outFile}`);

  // ── Statistics ──────────────────────────────────────────────────────────
  if (spreads.length === 0) {
    console.log('No overlapping data between swaps and NAV events.');
    return;
  }

  spreads.sort((a, b) => a - b);
  const mean = spreads.reduce((a, b) => a + b, 0) / spreads.length;
  const median = spreads[Math.floor(spreads.length / 2)];
  const min = spreads[0];
  const max = spreads[spreads.length - 1];
  const std = Math.sqrt(spreads.reduce((sum, s) => sum + (s - mean) ** 2, 0) / spreads.length);
  const p5 = spreads[Math.floor(spreads.length * 0.05)];
  const p25 = spreads[Math.floor(spreads.length * 0.25)];
  const p75 = spreads[Math.floor(spreads.length * 0.75)];
  const p95 = spreads[Math.floor(spreads.length * 0.95)];

  console.log(`\n── DEX vs NAV Spread Analysis ──────────────────────────────`);
  console.log(`  Period: ${enriched[0].date} → ${enriched[enriched.length - 1].date}`);
  console.log(`  Swaps analyzed: ${enriched.length}`);
  console.log(``);
  console.log(`  Spread (bps):`);
  console.log(`    Mean:   ${mean.toFixed(2)} bps`);
  console.log(`    Median: ${median.toFixed(2)} bps`);
  console.log(`    Std:    ${std.toFixed(2)} bps`);
  console.log(`    Min:    ${min.toFixed(2)} bps`);
  console.log(`    Max:    ${max.toFixed(2)} bps`);
  console.log(`    P5:     ${p5.toFixed(2)} bps`);
  console.log(`    P25:    ${p25.toFixed(2)} bps`);
  console.log(`    P75:    ${p75.toFixed(2)} bps`);
  console.log(`    P95:    ${p95.toFixed(2)} bps`);

  // Distribution buckets
  const buckets = [
    { label: '< -20 bps (deep discount)', min: -Infinity, max: -20 },
    { label: '-20 to -10 bps',            min: -20,       max: -10 },
    { label: '-10 to -5 bps',             min: -10,       max: -5 },
    { label: '-5 to 0 bps',              min: -5,        max: 0 },
    { label: '0 to 5 bps',               min: 0,         max: 5 },
    { label: '5 to 10 bps',              min: 5,         max: 10 },
    { label: '10 to 20 bps',             min: 10,        max: 20 },
    { label: '> 20 bps (deep premium)',   min: 20,        max: Infinity },
  ];

  console.log(`\n  Spread distribution:`);
  for (const b of buckets) {
    const count = spreads.filter(s => s >= b.min && s < b.max).length;
    const pct = ((count / spreads.length) * 100).toFixed(1);
    const bar = '#'.repeat(Math.round(count / spreads.length * 50));
    console.log(`    ${b.label.padEnd(30)} ${String(count).padStart(5)} (${pct.padStart(5)}%) ${bar}`);
  }

  // Directional analysis (buy vs sell pressure)
  const buys = enriched.filter(e => !e.swap0to1);  // USDT→reUSD = buying reUSD
  const sells = enriched.filter(e => e.swap0to1);   // reUSD→USDT = selling reUSD
  const buySpread = buys.length ? buys.reduce((s, e) => s + e.spreadBps, 0) / buys.length : 0;
  const sellSpread = sells.length ? sells.reduce((s, e) => s + e.spreadBps, 0) / sells.length : 0;

  console.log(`\n  Directional analysis:`);
  console.log(`    Buy reUSD (USDT→reUSD):  ${buys.length} swaps, avg spread ${buySpread.toFixed(2)} bps`);
  console.log(`    Sell reUSD (reUSD→USDT): ${sells.length} swaps, avg spread ${sellSpread.toFixed(2)} bps`);

  // NAV staleness analysis
  const navAges = enriched.map(e => e.navAge);
  const avgAge = navAges.reduce((a, b) => a + b, 0) / navAges.length;
  const maxAge = Math.max(...navAges);
  console.log(`\n  NAV staleness (blocks since last update):`);
  console.log(`    Avg: ${avgAge.toFixed(0)} blocks (~${(avgAge * 12 / 3600).toFixed(1)} hours)`);
  console.log(`    Max: ${maxAge} blocks (~${(maxAge * 12 / 3600).toFixed(1)} hours)`);

  // Time series summary (hourly buckets)
  console.log(`\n  Hourly spread summary:`);
  const hourly = {};
  for (const e of enriched) {
    const hour = e.date.slice(0, 13); // YYYY-MM-DDTHH
    if (!hourly[hour]) hourly[hour] = { spreads: [], volume: 0, count: 0 };
    hourly[hour].spreads.push(e.spreadBps);
    hourly[hour].volume += parseFloat(e.amountInUsd);
    hourly[hour].count++;
  }

  const hours = Object.keys(hourly).sort();
  console.log(`    ${'Hour'.padEnd(16)} ${'Swaps'.padStart(6)} ${'Vol($K)'.padStart(10)} ${'AvgSpread'.padStart(12)} ${'MinSpread'.padStart(12)} ${'MaxSpread'.padStart(12)}`);
  for (const h of hours) {
    const d = hourly[h];
    const avg = d.spreads.reduce((a, b) => a + b, 0) / d.spreads.length;
    const mn = Math.min(...d.spreads);
    const mx = Math.max(...d.spreads);
    console.log(`    ${h.padEnd(16)} ${String(d.count).padStart(6)} ${(d.volume / 1000).toFixed(1).padStart(10)} ${avg.toFixed(2).padStart(12)} ${mn.toFixed(2).padStart(12)} ${mx.toFixed(2).padStart(12)}`);
  }
}

main();
