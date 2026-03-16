#!/usr/bin/env node
/**
 * Compute time-weighted spread statistics from dex-nav-spread.ndjson
 *
 * "Time-weighted" = block-weighted: between two consecutive swap observations,
 * the spread is carried forward.  Each observation's weight is the number of
 * blocks until the next observation.
 *
 * Output: min, p10, p25, median, p75, p90, max, time-weighted average
 * Saved to data/time-weighted-spread-stats.json and printed to stdout.
 */

const fs   = require('fs');
const path = require('path');

const DATA_DIR  = path.resolve(__dirname, '..', 'data');
const INPUT     = path.join(DATA_DIR, 'dex-nav-spread.ndjson');
const OUTPUT    = path.join(DATA_DIR, 'time-weighted-spread-stats.json');

// ── Load data ──
const lines = fs.readFileSync(INPUT, 'utf8').trim().split('\n');
const records = lines.map(l => JSON.parse(l));

// Sort by blockNumber (should already be sorted, but be safe)
records.sort((a, b) => a.blockNumber - b.blockNumber);

const n = records.length;
if (n < 2) {
  console.error('Need at least 2 observations');
  process.exit(1);
}

// ── Build weighted pairs ──
// Each pair (i, i+1): weight = block[i+1] - block[i], value = spreadBps[i]
// The last observation has no successor, so it gets weight 0 for the TWA,
// but we still include it for min/max.
const weights = [];
const values  = [];
let totalWeight = 0;

for (let i = 0; i < n - 1; i++) {
  const w = records[i + 1].blockNumber - records[i].blockNumber;
  weights.push(w);
  values.push(records[i].spreadBps);
  totalWeight += w;
}

// ── Time-weighted average ──
let twa = 0;
for (let i = 0; i < weights.length; i++) {
  twa += weights[i] * values[i];
}
twa /= totalWeight;

// ── Weighted percentile function ──
// Build sorted (value, weight) pairs, then walk cumulative weight
function weightedPercentile(vals, wts, p) {
  // Create index array and sort by value
  const idx = vals.map((_, i) => i);
  idx.sort((a, b) => vals[a] - vals[b]);

  const sortedVals = idx.map(i => vals[i]);
  const sortedWts  = idx.map(i => wts[i]);

  const totalW = sortedWts.reduce((s, w) => s + w, 0);
  const target = (p / 100) * totalW;

  let cumWeight = 0;
  for (let i = 0; i < sortedVals.length; i++) {
    cumWeight += sortedWts[i];
    if (cumWeight >= target) {
      return sortedVals[i];
    }
  }
  return sortedVals[sortedVals.length - 1];
}

// ── Also compute unweighted (observation-level) min/max using ALL records ──
const allSpreads = records.map(r => r.spreadBps);
const min = Math.min(...allSpreads);
const max = Math.max(...allSpreads);

// ── Percentiles (time-weighted) ──
const p10    = weightedPercentile(values, weights, 10);
const p25    = weightedPercentile(values, weights, 25);
const median = weightedPercentile(values, weights, 50);
const p75    = weightedPercentile(values, weights, 75);
const p90    = weightedPercentile(values, weights, 90);

// ── Additional context ──
const blockSpan    = records[n - 1].blockNumber - records[0].blockNumber;
const timeSpanHrs  = (records[n - 1].timestamp - records[0].timestamp) / 3600;

const result = {
  description: 'Time-weighted (block-weighted) spread statistics for reUSD/USDT DEX vs NAV',
  source: 'data/dex-nav-spread.ndjson',
  observations: n,
  blockRange: { from: records[0].blockNumber, to: records[n - 1].blockNumber, span: blockSpan },
  dateRange:  { from: records[0].date, to: records[n - 1].date, hours: +timeSpanHrs.toFixed(1) },
  spreadBpsStats: {
    min:                 +min.toFixed(2),
    p10:                 +p10.toFixed(2),
    p25:                 +p25.toFixed(2),
    median:              +median.toFixed(2),
    p75:                 +p75.toFixed(2),
    p90:                 +p90.toFixed(2),
    max:                 +max.toFixed(2),
    timeWeightedAverage: +twa.toFixed(2),
  },
  interpretation: {
    note: 'Positive spread means DEX price > NAV (premium). Negative means DEX < NAV (discount).',
    unit: 'basis points (1 bps = 0.01%)',
  },
};

// ── Output ──
const json = JSON.stringify(result, null, 2);
fs.writeFileSync(OUTPUT, json + '\n');
console.log(json);
console.log(`\nSaved to ${OUTPUT}`);
