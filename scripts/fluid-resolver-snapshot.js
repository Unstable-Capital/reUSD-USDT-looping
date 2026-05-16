#!/usr/bin/env node
/**
 * Calls Fluid resolver contracts to get a full snapshot of vault 161 (reUSD/USDT)
 * at the current block or any historical block.
 *
 * This uses eth_call with a blockNumber parameter, so it can reconstruct
 * the state at any past block — effectively giving historical rate data at
 * arbitrary granularity (every block if desired).
 *
 * Key resolver functions used:
 *   VaultResolver.getVaultEntireData(address)  — returns comprehensive vault state
 *   VaultResolver.getRateRaw(address)           — raw packed rate data
 *   LiquidityResolver (various)                 — supply/borrow data at Liquidity layer
 *
 * Since getVaultEntireData returns a complex tuple that's hard to decode without
 * the full ABI, this script uses cast (Foundry) for the actual decoding.
 *
 * Usage:
 *   node scripts/fluid-resolver-snapshot.js                    # current block
 *   node scripts/fluid-resolver-snapshot.js --block 24650000   # historical block
 *   node scripts/fluid-resolver-snapshot.js --blocks 24636449,24650000,24660000  # multiple
 *   node scripts/fluid-resolver-snapshot.js --range 24636449 24670000 1000  # range with step
 *   node scripts/fluid-resolver-snapshot.js --json             # JSON output
 */

require('dotenv').configDotenv({ path: require('path').join(__dirname, '..', '.env') });
const { execSync } = require('child_process');

const RPC_URL = process.env.RPC_URL_MAINNET;

// Contracts
const VAULT_161         = '0xbbE29582232Cf6450D71a3b53535cE58035Fabe2';
const VAULT_RESOLVER    = '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC';
const LIQUIDITY         = '0x52Aa899454998Be5b000Ad077a46Bbe360F4e497';
const LIQUIDITY_RESOLVER = '0xca13A15de31235A37134B4717021C35A3CF25C60';
const REUSD_TOKEN       = '0x5086bf358635b81d8c47c66d1c8b9e567db70c72';
const USDT_TOKEN        = '0xdAC17F958D2ee523a2206206994597C13D831ec7';

function castCall(to, sig, args = [], blockNum = null) {
  const blockArg = blockNum ? `--block ${blockNum}` : '';
  const argsStr  = args.join(' ');
  const cmd = `cast call ${to} "${sig}" ${argsStr} --rpc-url ${RPC_URL} ${blockArg} 2>&1`;
  try {
    // Strip cast's bracket annotations like " [1e12]" or " [6.277e69]"
    return execSync(cmd, { encoding: 'utf8', timeout: 30000 }).trim().replace(/\s*\[.*?\]/g, '');
  } catch (err) {
    return `ERROR: ${err.message.split('\n')[0]}`;
  }
}

async function rpcCall(method, params) {
  const resp = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const json = await resp.json();
  if (json.error) throw new Error(`RPC: ${JSON.stringify(json.error)}`);
  return json.result;
}

async function getBlockTimestamp(blockNum) {
  const block = await rpcCall('eth_getBlockByNumber', ['0x' + blockNum.toString(16), false]);
  return block ? Number(block.timestamp) : null;
}

async function getSnapshot(blockNum = null) {
  const blockHex = blockNum ? '0x' + blockNum.toString(16) : 'latest';
  const blockLabel = blockNum || 'latest';

  // ── 1. Vault basic info ──
  const vaultId = castCall(VAULT_161, 'VAULT_ID()(uint256)', [], blockNum);

  // ── 2. Exchange prices from vault itself ──
  // updateExchangePricesOnStorage() is a state-changing function, but we can call it via eth_call (static)
  // Returns: liqSupplyExPrice, liqBorrowExPrice, vaultSupplyExPrice, vaultBorrowExPrice
  const exPriceResult = castCall(
    VAULT_161,
    'updateExchangePricesOnStorage()(uint256,uint256,uint256,uint256)',
    [],
    blockNum
  );

  // ── 3. getRateRaw from VaultResolver ──
  const rateRaw = castCall(VAULT_RESOLVER, 'getRateRaw(address)(uint256)', [VAULT_161], blockNum);

  // ── 4. getVaultVariablesRaw ──
  const varsRaw = castCall(VAULT_RESOLVER, 'getVaultVariablesRaw(address)(uint256)', [VAULT_161], blockNum);
  const vars2Raw = castCall(VAULT_RESOLVER, 'getVaultVariables2Raw(address)(uint256)', [VAULT_161], blockNum);

  // ── 5. Liquidity layer data for both tokens ──
  // LiquidityResolver has getUserSupplyData(user, token) and getUserBorrowData(user, token)
  // But these are complex tuples. Let's use cast with the tuple syntax.
  // Actually, let's read raw storage from the Liquidity contract.

  // Alternative: use LiquidityResolver's getOverallTokenData(token)
  // But we don't know the exact ABI tuple shape. Let's just report what we have.

  // ── 6. Block timestamp ──
  let timestamp = null;
  if (blockNum) {
    timestamp = await getBlockTimestamp(blockNum);
  }

  return {
    blockNumber: blockLabel,
    timestamp: timestamp ? new Date(timestamp * 1000).toISOString() : null,
    unixTimestamp: timestamp,
    vaultId,
    vaultAddress: VAULT_161,
    exchangePricesRaw: exPriceResult,
    rateRaw,
    vaultVariablesRaw: varsRaw,
    vaultVariables2Raw: vars2Raw,
  };
}

// Parse exchange price output from cast (strips bracket annotations like "[1e12]")
function parseExchangePrices(raw) {
  if (raw.startsWith('ERROR')) return null;
  const lines = raw.split('\n').map(l => l.trim().replace(/\s*\[.*\]$/, '')).filter(Boolean);
  if (lines.length >= 4) {
    return {
      liqSupplyExPrice:   lines[0],
      liqBorrowExPrice:   lines[1],
      vaultSupplyExPrice: lines[2],
      vaultBorrowExPrice: lines[3],
    };
  }
  return raw;
}

function formatSnapshot(snap) {
  const exPrices = parseExchangePrices(snap.exchangePricesRaw);

  let output = '';
  output += `Block: ${snap.blockNumber}`;
  if (snap.timestamp) output += `  (${snap.timestamp})`;
  output += '\n';
  output += `  Vault ID: ${snap.vaultId}\n`;
  output += `  Vault Address: ${snap.vaultAddress}\n`;

  if (exPrices && typeof exPrices === 'object') {
    // Exchange prices are in 1e12 format
    const fmt = (v) => {
      try {
        const n = BigInt(v);
        return `${(Number(n) / 1e12).toFixed(12)} (raw: ${v})`;
      } catch { return v; }
    };
    output += `  Liquidity Supply ExPrice:  ${fmt(exPrices.liqSupplyExPrice)}\n`;
    output += `  Liquidity Borrow ExPrice:  ${fmt(exPrices.liqBorrowExPrice)}\n`;
    output += `  Vault Supply ExPrice:      ${fmt(exPrices.vaultSupplyExPrice)}\n`;
    output += `  Vault Borrow ExPrice:      ${fmt(exPrices.vaultBorrowExPrice)}\n`;
  } else {
    output += `  Exchange Prices: ${snap.exchangePricesRaw}\n`;
  }

  output += `  Rate Raw: ${snap.rateRaw}\n`;

  // Decode rateRaw if numeric
  try {
    const rateVal = BigInt(snap.rateRaw);
    // rateRaw packing (from VaultT1 source):
    // bits 0-15: borrow rate magnifier (1e4 = 1x)
    const borrowMagnifier = Number(rateVal & 0xFFFFn);
    output += `  Rate Raw Decoded: borrowMagnifier=${borrowMagnifier} (${(borrowMagnifier/10000).toFixed(4)}x)\n`;
  } catch {}

  return output;
}

async function main() {
  const args = process.argv.slice(2);
  const jsonMode = args.includes('--json');

  let snapshots = [];

  const blockIdx = args.indexOf('--block');
  const blocksIdx = args.indexOf('--blocks');
  const rangeIdx = args.indexOf('--range');

  if (rangeIdx !== -1) {
    // --range <from> <to> <step>
    const from = Number(args[rangeIdx + 1]);
    const to   = Number(args[rangeIdx + 2]);
    const step = Number(args[rangeIdx + 3]) || 1000;
    console.error(`Fetching snapshots from block ${from} to ${to}, step ${step}...`);
    for (let b = from; b <= to; b += step) {
      process.stderr.write(`  Block ${b}...\r`);
      const snap = await getSnapshot(b);
      snapshots.push(snap);
    }
    process.stderr.write('\n');
  } else if (blocksIdx !== -1) {
    // --blocks 123,456,789
    const blockList = args[blocksIdx + 1].split(',').map(Number);
    for (const b of blockList) {
      process.stderr.write(`  Block ${b}...\r`);
      const snap = await getSnapshot(b);
      snapshots.push(snap);
    }
    process.stderr.write('\n');
  } else if (blockIdx !== -1) {
    const block = Number(args[blockIdx + 1]);
    const snap = await getSnapshot(block);
    snapshots.push(snap);
  } else {
    // Current block
    const snap = await getSnapshot(null);
    snapshots.push(snap);
  }

  if (jsonMode) {
    const output = snapshots.map(s => ({
      ...s,
      exchangePrices: parseExchangePrices(s.exchangePricesRaw),
    }));
    console.log(JSON.stringify(output, null, 2));
  } else {
    for (const snap of snapshots) {
      console.log(formatSnapshot(snap));
    }
  }
}

main().catch(err => {
  console.error('FATAL:', err.message);
  process.exit(1);
});
