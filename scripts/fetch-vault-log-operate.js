#!/usr/bin/env node
/**
 * Fetches Vault.LogOperate events from Fluid Vault 161 (reUSD/USDT).
 *
 * These events give per-operation collateral (reUSD) and debt (USDT) deltas,
 * which we accumulate to build a true vault-level TVL time series.
 *
 * Event: LogOperate(address user_, uint256 nftId_, int256 colAmt_, int256 debtAmt_, address to_)
 * Topic0: 0xfef64760e30a41b9d5ba7dd65ff7236a61d89ed8b44c67a29e84db1a67513a1c
 *
 * Usage:
 *   node scripts/fetch-vault-log-operate.js
 *   node scripts/fetch-vault-log-operate.js --from 24636449
 *
 * Output: data/vault-log-operate.json
 */

require('dotenv').configDotenv({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');

const RPC_URL = process.env.RPC_URL_MAINNET;
const VAULT_161 = '0xbbE29582232Cf6450D71a3b53535cE58035Fabe2';
const VAULT_LOG_OPERATE = '0xfef64760e30a41b9d5ba7dd65ff7236a61d89ed8b44c67a29e84db1a67513a1c';
const ACTIVATION_BLOCK = 24_636_449;

async function rpcCall(method, params) {
  const resp = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const json = await resp.json();
  if (json.error) throw new Error(`RPC error: ${JSON.stringify(json.error)}`);
  return json.result;
}

function decodeInt256(hex) {
  const val = BigInt('0x' + hex);
  return val >= (1n << 255n) ? val - (1n << 256n) : val;
}

async function main() {
  const args = process.argv.slice(2);
  const fromIdx = args.indexOf('--from');
  const fromBlock = fromIdx !== -1 ? Number(args[fromIdx + 1]) : ACTIVATION_BLOCK;

  const latestHex = await rpcCall('eth_blockNumber', []);
  const toBlock = Number(latestHex);

  console.error(`Fetching Vault.LogOperate for vault 161 (${VAULT_161})`);
  console.error(`Block range: ${fromBlock} → ${toBlock}`);

  // Fetch in chunks
  const allLogs = [];
  const chunkSize = 10_000;
  for (let start = fromBlock; start <= toBlock; start += chunkSize) {
    const end = Math.min(start + chunkSize - 1, toBlock);
    process.stderr.write(`  blocks ${start}-${end}...\r`);
    const logs = await rpcCall('eth_getLogs', [{
      address: VAULT_161,
      topics: [VAULT_LOG_OPERATE],
      fromBlock: '0x' + start.toString(16),
      toBlock: '0x' + end.toString(16),
    }]);
    allLogs.push(...logs);
  }
  console.error(`\nFetched ${allLogs.length} Vault.LogOperate events`);

  // Resolve timestamps for unique blocks
  const uniqueBlocks = [...new Set(allLogs.map(l => Number(l.blockNumber)))];
  const tsMap = {};
  const batchSize = 20;
  for (let i = 0; i < uniqueBlocks.length; i += batchSize) {
    const batch = uniqueBlocks.slice(i, i + batchSize);
    const results = await Promise.all(batch.map(async bn => {
      const block = await rpcCall('eth_getBlockByNumber', ['0x' + bn.toString(16), false]);
      return { bn, ts: Number(block.timestamp) };
    }));
    for (const { bn, ts } of results) tsMap[bn] = ts;
    process.stderr.write(`  timestamps: ${Math.min(i + batchSize, uniqueBlocks.length)}/${uniqueBlocks.length}\r`);
  }
  console.error(`\nTimestamps resolved for ${uniqueBlocks.length} blocks`);

  // Decode events
  // LogOperate(address user_, uint256 nftId_, int256 colAmt_, int256 debtAmt_, address to_)
  // No indexed params — all in data:
  // data: user_(32) | nftId_(32) | colAmt_(32) | debtAmt_(32) | to_(32)
  const decoded = allLogs.map(log => {
    const bn = Number(log.blockNumber);
    const data = log.data.slice(2); // strip 0x
    const user = '0x' + data.slice(24, 64);  // word 0, last 20 bytes
    const nftId = Number(BigInt('0x' + data.slice(64, 128)));
    const colAmt = Number(decodeInt256(data.slice(128, 192)));
    const debtAmt = Number(decodeInt256(data.slice(192, 256)));
    const to = '0x' + data.slice(256 + 24, 320);

    return {
      block: bn,
      logIndex: Number(log.logIndex),
      txHash: log.transactionHash,
      user,
      nftId,
      colAmt,   // raw wei (reUSD 18 decimals)
      debtAmt,  // raw wei (USDT 6 decimals)
      to,
      timestamp: tsMap[bn] || 0,
      date: tsMap[bn] ? new Date(tsMap[bn] * 1000).toISOString() : null,
    };
  });

  decoded.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);

  // Compute cumulative TVL
  let cumCol = 0, cumDebt = 0;
  console.error('\nVault 161 position changes:');
  console.error('Date                     | Col (reUSD)     | Debt (USDT)     | CumCol          | CumDebt');
  console.error('-'.repeat(100));
  for (const e of decoded) {
    cumCol += e.colAmt / 1e18;
    cumDebt += e.debtAmt / 1e6;
    console.error(
      `${(e.date || '').padEnd(25)}| ${(e.colAmt / 1e18).toFixed(2).padStart(14)} | ${(e.debtAmt / 1e6).toFixed(2).padStart(14)} | ${cumCol.toFixed(2).padStart(14)} | ${cumDebt.toFixed(2).padStart(14)}`
    );
  }

  // Save
  const outFile = path.join(__dirname, '..', 'data', 'vault-log-operate.json');
  fs.writeFileSync(outFile, JSON.stringify(decoded, null, 2));
  console.error(`\nSaved ${decoded.length} events to ${outFile}`);
}

main().catch(e => { console.error(e); process.exit(1); });
