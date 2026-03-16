#!/usr/bin/env node
/**
 * chart-rates-tvl.js
 *
 * Ensures lending rate data exists, then delegates to the Python chart script.
 *
 * Steps:
 *   1. If data/liquidity-log-operate.json is missing, fetches LogOperate events
 *      from vault 161's activation block using fluid-onchain-rates.js.
 *   2. Runs scripts/chart-rates-tvl.py to produce
 *      charts/rates-tvl-utilization.png (3-panel: TVL, rates, utilization).
 *
 * Usage:
 *   node scripts/chart-rates-tvl.js            # use cached data if present
 *   node scripts/chart-rates-tvl.js --refresh   # re-fetch data before charting
 */

const { execSync } = require('child_process');
const fs   = require('fs');
const path = require('path');

const ROOT      = path.resolve(__dirname, '..');
const DATA_FILE = path.join(ROOT, 'data', 'liquidity-log-operate.json');
const CHART_PY  = path.join(ROOT, 'scripts', 'chart-rates-tvl.py');
const ACTIVATION_BLOCK = 24_636_449;

const refresh = process.argv.includes('--refresh');

// ── Step 1: ensure data exists ──
if (refresh || !fs.existsSync(DATA_FILE)) {
  console.log(refresh ? 'Refreshing data...' : 'Data file not found. Fetching LogOperate events...');
  const cmd = `node "${path.join(ROOT, 'scripts', 'fluid-onchain-rates.js')}" --from ${ACTIVATION_BLOCK} --json`;
  console.log(`  $ ${cmd}`);
  const out = execSync(cmd, { cwd: ROOT, maxBuffer: 50 * 1024 * 1024 });
  fs.writeFileSync(DATA_FILE, out);
  console.log(`  Saved ${(out.length / 1024).toFixed(0)} KB to ${DATA_FILE}`);
} else {
  console.log(`Using cached data: ${DATA_FILE}`);
}

// ── Step 2: run Python chart script ──
console.log('Generating chart...');
execSync(`python3 "${CHART_PY}"`, { cwd: ROOT, stdio: 'inherit' });
console.log('Done.');
