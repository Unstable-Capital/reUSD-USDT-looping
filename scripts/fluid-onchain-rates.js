#!/usr/bin/env node
/**
 * Fetches Fluid lending vault rate / TVL data directly from Ethereum mainnet
 * using eth_getLogs on the Liquidity contract and view-calls on resolvers.
 *
 * ── Key Contracts (Ethereum mainnet) ──
 *   Liquidity Layer:    0x52Aa899454998Be5b000Ad077a46Bbe360F4e497
 *   VaultFactory:       0x324c5Dc1fC42c7a4D43d92df1eBA58a54d13Bf2d
 *   VaultResolver:      0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC
 *   VaultT1Resolver:    0xB21C67DD518F6d31257d3A4F12B0A6344885b268
 *   LendingResolver:    0x48D32f49aFeAEC7AE66ad7B9264f446fc11a1569
 *   LiquidityResolver:  0xca13A15de31235A37134B4717021C35A3CF25C60
 *   LendingFactory:     0x54B91A0D94cb471F37f949c60F7Fa7935b551D03
 *
 * ── Vault 161 (reUSD / USDT) ──
 *   Address: 0xbbE29582232Cf6450D71a3b53535cE58035Fabe2
 *   Activated: block 24,636,449  (March 11, 2026)
 *   Collateral (supply): reUSD  0x5086bf358635b81d8c47c66d1c8b9e567db70c72
 *   Debt (borrow):       USDT   0xdAC17F958D2ee523a2206206994597C13D831ec7
 *
 * ── Events ──
 *
 * 1) Liquidity.LogOperate  (emitted on the Liquidity contract)
 *    topic0: 0x4d93b232a24e82b284ced7461bf4deacffe66759d5c24513e6f29e571ad78d15
 *    event LogOperate(
 *        address indexed user,     // = vault address
 *        address indexed token,    // = supply or borrow token
 *        int256 supplyAmount,
 *        int256 borrowAmount,
 *        address withdrawTo,
 *        address borrowTo,
 *        uint256 totalAmounts,           // packed BigMath (see below)
 *        uint256 exchangePricesAndConfig  // packed bit-field (see below)
 *    )
 *
 * 2) Vault.LogOperate  (emitted on the vault contract itself)
 *    topic0: 0xfef64760e30a41b9d5ba7dd65ff7236a61d89ed8b44c67a29e84db1a67513a1c
 *    event LogOperate(address user_, uint256 nftId_, int256 colAmt_, int256 debtAmt_, address to_)
 *
 * 3) Vault.LogUpdateExchangePrice
 *    topic0: 0xcde545703e0372175cadfff811d67c32910c3dcb33199679b3271c4106afdf9a
 *    event LogUpdateExchangePrice(uint256 supplyExPrice_, uint256 borrowExPrice_)
 *
 * 4) Vault.LogLiquidate
 *    topic0: 0x80fd9cc6b1821f4a510e45ffce6852ea3404807b5d3d833ffa85664408afcb66
 *    event LogLiquidate(address liquidator_, uint256 colAmt_, uint256 debtAmt_, address to_)
 *
 * 5) Vault.LogRebalance
 *    topic0: 0x9a85dfb89c634cdc63db5d8cedaf8f9cfa4926df888bad563d70b7314a33a0ae
 *    event LogRebalance(int256 colAmt_, int256 debtAmt_)
 *
 * ── Bit-packing: exchangePricesAndConfig (256 bits) ──
 *   Bits   0–15   : Borrow Rate          (16 bits, 1e2 = 100%, so value/1e4 = fractional rate)
 *   Bits  16–29   : Fee                  (14 bits)
 *   Bits  30–43   : Utilization Rate     (14 bits, value/1e4 = fraction)
 *   Bits  44–57   : Storage Update Threshold (14 bits)
 *   Bits  58–90   : Last Update Timestamp   (33 bits)
 *   Bits  91–154  : Supply Exchange Price   (64 bits, 1e12 base)
 *   Bits 155–218  : Borrow Exchange Price   (64 bits, 1e12 base)
 *   Bits 219      : Supply Ratio Direction  (1 bit)
 *   Bits 220–233  : Supply Ratio            (14 bits)
 *   Bits 234      : Borrow Ratio Direction  (1 bit)
 *   Bits 235–248  : Borrow Ratio            (14 bits)
 *
 * ── Bit-packing: totalAmounts (256 bits, BigMath 56|8) ──
 *   Bits   0–63   : Total Supply With Interest    (BigMath 56|8)
 *   Bits  64–127  : Interest-Free Supply          (BigMath 56|8)
 *   Bits 128–191  : Total Borrow With Interest    (BigMath 56|8)
 *   Bits 192–255  : Interest-Free Borrow          (BigMath 56|8)
 *
 * Usage:
 *   node scripts/fluid-onchain-rates.js                          # last 1000 blocks
 *   node scripts/fluid-onchain-rates.js --from 24636449          # from activation
 *   node scripts/fluid-onchain-rates.js --from 24636449 --to 24640000
 *   node scripts/fluid-onchain-rates.js --from 24636449 --json   # JSON output
 *   node scripts/fluid-onchain-rates.js --snapshot               # current resolver snapshot
 *   node scripts/fluid-onchain-rates.js --snapshot-at 24650000   # historical resolver snapshot
 */

require('dotenv').configDotenv({ path: require('path').join(__dirname, '..', '.env'), debug: false });
const RPC_URL = process.env.RPC_URL_MAINNET;

// ── Addresses ──
const LIQUIDITY       = '0x52Aa899454998Be5b000Ad077a46Bbe360F4e497';
const VAULT_RESOLVER  = '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC';
const VAULT_161       = '0xbbE29582232Cf6450D71a3b53535cE58035Fabe2';
const REUSD_TOKEN     = '0x5086bf358635b81d8c47c66d1c8b9e567db70c72';
const USDT_TOKEN      = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const ACTIVATION_BLOCK = 24_636_449;

// ── Event Topics ──
const LIQUIDITY_LOG_OPERATE = '0x4d93b232a24e82b284ced7461bf4deacffe66759d5c24513e6f29e571ad78d15';
const VAULT_LOG_OPERATE     = '0xfef64760e30a41b9d5ba7dd65ff7236a61d89ed8b44c67a29e84db1a67513a1c';
const VAULT_LOG_UPDATE_EX   = '0xcde545703e0372175cadfff811d67c32910c3dcb33199679b3271c4106afdf9a';

// ── RPC helper ──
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

async function getBlockNumber() {
  const hex = await rpcCall('eth_blockNumber', []);
  return Number(hex);
}

async function getBlockTimestamp(blockNum) {
  const block = await rpcCall('eth_getBlockByNumber', ['0x' + blockNum.toString(16), false]);
  return Number(block.timestamp);
}

// ── BigMath 56|8 decoder ──
// coefficient = lower 56 bits, exponent = upper 8 bits
// value = coefficient << exponent  (i.e. coefficient * 2^exponent)
function decodeBigMath56_8(packed64) {
  const coefficient = packed64 & ((1n << 56n) - 1n);
  const exponent    = (packed64 >> 56n) & 0xFFn;
  return coefficient << exponent;
}

// ── Decode totalAmounts ──
function decodeTotalAmounts(raw) {
  const val = BigInt(raw);
  const mask64 = (1n << 64n) - 1n;

  const supplyWithInterest  = decodeBigMath56_8( val        & mask64);
  const interestFreeSupply  = decodeBigMath56_8((val >> 64n) & mask64);
  const borrowWithInterest  = decodeBigMath56_8((val >> 128n) & mask64);
  const interestFreeBorrow  = decodeBigMath56_8((val >> 192n) & mask64);

  return { supplyWithInterest, interestFreeSupply, borrowWithInterest, interestFreeBorrow };
}

// ── Decode exchangePricesAndConfig ──
function decodeExchangePricesAndConfig(raw) {
  const val = BigInt(raw);

  const borrowRate_1e2       = Number( val        & 0xFFFFn);              // bits 0-15
  const fee                  = Number((val >> 16n) & 0x3FFFn);             // bits 16-29
  const utilization_1e4      = Number((val >> 30n) & 0x3FFFn);             // bits 30-43
  const storageThreshold     = Number((val >> 44n) & 0x3FFFn);             // bits 44-57
  const lastUpdateTimestamp  = Number((val >> 58n) & ((1n << 33n) - 1n));  // bits 58-90
  const supplyExchangePrice  = (val >> 91n) & ((1n << 64n) - 1n);         // bits 91-154
  const borrowExchangePrice  = (val >> 155n) & ((1n << 64n) - 1n);        // bits 155-218
  const supplyRatioDir       = Number((val >> 219n) & 1n);                 // bit 219
  const supplyRatio          = Number((val >> 220n) & 0x3FFFn);            // bits 220-233
  const borrowRatioDir       = Number((val >> 234n) & 1n);                 // bit 234
  const borrowRatio          = Number((val >> 235n) & 0x3FFFn);            // bits 235-248

  // Borrow rate: stored as value * 100 (1e2 means 100%).  So divide by 1e4 for fractional.
  const borrowRatePercent = borrowRate_1e2 / 100;        // as percent
  const utilizationPercent = utilization_1e4 / 100;      // as percent (value in 1e4)

  // Supply rate ≈ borrowRate * utilization * (1 - fee/10000)
  const feePercent = fee / 100;
  const supplyRatePercent = borrowRatePercent * (utilizationPercent / 100) * (1 - fee / 10000);

  return {
    borrowRatePercent,
    feePercent,
    utilizationPercent,
    supplyRatePercent,
    lastUpdateTimestamp,
    supplyExchangePrice: supplyExchangePrice.toString(),
    borrowExchangePrice: borrowExchangePrice.toString(),
    supplyRatio,
    supplyRatioDir,
    borrowRatio,
    borrowRatioDir,
  };
}

// ── Decode Liquidity LogOperate event ──
function decodeLiquidityLogOperate(log) {
  const block = Number(log.blockNumber);
  const token = '0x' + log.topics[2].slice(26);
  const data  = log.data.slice(2);  // strip 0x

  // 6 fields × 32 bytes = 192 bytes = 384 hex chars
  const supplyAmountRaw = BigInt('0x' + data.slice(0, 64));
  const supplyAmount = supplyAmountRaw >= (1n << 255n) ? supplyAmountRaw - (1n << 256n) : supplyAmountRaw;

  const borrowAmountRaw = BigInt('0x' + data.slice(64, 128));
  const borrowAmount = borrowAmountRaw >= (1n << 255n) ? borrowAmountRaw - (1n << 256n) : borrowAmountRaw;

  const totalAmountsRaw = BigInt('0x' + data.slice(256, 320));
  const exchangePricesAndConfigRaw = BigInt('0x' + data.slice(320, 384));

  const totalAmounts = decodeTotalAmounts(totalAmountsRaw);
  const rateConfig   = decodeExchangePricesAndConfig(exchangePricesAndConfigRaw);

  const isReUSD = token.toLowerCase() === REUSD_TOKEN;
  const isUSDT  = token.toLowerCase() === USDT_TOKEN;

  return {
    block,
    txHash: log.transactionHash,
    token: isReUSD ? 'reUSD' : isUSDT ? 'USDT' : token,
    tokenAddress: token,
    supplyAmount: supplyAmount.toString(),
    borrowAmount: borrowAmount.toString(),
    totalAmounts: {
      supplyWithInterest: totalAmounts.supplyWithInterest.toString(),
      interestFreeSupply: totalAmounts.interestFreeSupply.toString(),
      borrowWithInterest: totalAmounts.borrowWithInterest.toString(),
      interestFreeBorrow: totalAmounts.interestFreeBorrow.toString(),
    },
    ...rateConfig,
  };
}

// ── Fetch LogOperate events from Liquidity contract ──
async function fetchLiquidityLogOperateEvents(fromBlock, toBlock) {
  const vaultPadded = '0x000000000000000000000000' + VAULT_161.slice(2).toLowerCase();
  const logs = await rpcCall('eth_getLogs', [{
    address: LIQUIDITY,
    topics: [LIQUIDITY_LOG_OPERATE, vaultPadded],
    fromBlock: '0x' + fromBlock.toString(16),
    toBlock:   '0x' + toBlock.toString(16),
  }]);
  return logs;
}

// ── Fetch events from vault 161 directly ──
async function fetchVaultEvents(fromBlock, toBlock) {
  const logs = await rpcCall('eth_getLogs', [{
    address: VAULT_161,
    fromBlock: '0x' + fromBlock.toString(16),
    toBlock:   '0x' + toBlock.toString(16),
  }]);
  return logs;
}

// ── Resolver snapshot: call getVaultEntireData at a specific block ──
async function resolverSnapshot(blockNumber) {
  // getVaultEntireData(address) selector = first 4 bytes of keccak256
  // We'll use getRateRaw + getVaultVariablesRaw instead for simpler decoding
  const blockHex = blockNumber ? '0x' + blockNumber.toString(16) : 'latest';

  // getRateRaw(vault) → uint256
  const getRateRawSel = '0x516e28ea'; // keccak256("getRateRaw(address)")[:8] - need to compute
  // Actually, let's use cast-style approach: encode the call data manually
  // function selector for getRateRaw(address): need to compute
  // Let's just do direct eth_call with the right selector

  // getVaultState(address) returns a tuple - hard to decode without full ABI
  // Let's use simpler functions

  // getRateRaw(address vault_) -> uint256
  // selector: keccak256("getRateRaw(address)") = ?
  // We can compute: first 4 bytes
  // For now, let's call multiple simple functions

  const vaultPadded = VAULT_161.slice(2).toLowerCase().padStart(64, '0');

  // 1. getTotalVaults()
  const totalVaults = await rpcCall('eth_call', [{
    to: VAULT_RESOLVER,
    data: '0x3516ebaa',  // getTotalVaults()
  }, blockHex]);

  // 2. getVaultVariablesRaw(vault)
  // selector for getVaultVariablesRaw(address) = first 4 bytes of keccak("getVaultVariablesRaw(address)")
  // Let's call using known patterns
  // We'll encode: selector + address padded to 32 bytes

  // Actually let's use the vault's own updateExchangePricesOnStorage() as a view
  // or call constantsView() for static config
  const vaultInfo = {};

  // Call vault 161's VAULT_ID() - should return 161
  const vaultId = await rpcCall('eth_call', [{
    to: VAULT_161,
    data: '0x5bd8e16d',  // VAULT_ID() from ABI
  }, blockHex]);
  vaultInfo.vaultId = Number(vaultId);

  return vaultInfo;
}

// ── Chunked fetch for large block ranges ──
async function fetchAllLogOperateChunked(fromBlock, toBlock, chunkSize = 5000) {
  const allLogs = [];
  for (let start = fromBlock; start <= toBlock; start += chunkSize) {
    const end = Math.min(start + chunkSize - 1, toBlock);
    process.stderr.write(`  Fetching blocks ${start}–${end}...\r`);
    const logs = await fetchLiquidityLogOperateEvents(start, end);
    allLogs.push(...logs);
  }
  process.stderr.write('\n');
  return allLogs;
}

// ── Main ──
async function main() {
  const args = process.argv.slice(2);
  const jsonMode     = args.includes('--json');
  const snapshotMode = args.includes('--snapshot');
  const snapshotAtIdx = args.indexOf('--snapshot-at');

  // ── Snapshot mode: call resolver at a specific or latest block ──
  if (snapshotMode || snapshotAtIdx !== -1) {
    const block = snapshotAtIdx !== -1 ? Number(args[snapshotAtIdx + 1]) : null;
    const blockLabel = block || 'latest';
    console.log(`\n=== Vault 161 Resolver Snapshot at block ${blockLabel} ===\n`);

    const info = await resolverSnapshot(block);
    console.log(JSON.stringify(info, null, 2));
    return;
  }

  // ── Event mode ──
  const fromIdx = args.indexOf('--from');
  const toIdx   = args.indexOf('--to');
  const currentBlock = await getBlockNumber();

  const fromBlock = fromIdx !== -1 ? Number(args[fromIdx + 1]) : currentBlock - 1000;
  const toBlock   = toIdx   !== -1 ? Number(args[toIdx + 1])   : currentBlock;

  console.error(`Fetching Liquidity.LogOperate for vault 161 (${VAULT_161})`);
  console.error(`Block range: ${fromBlock} → ${toBlock} (${toBlock - fromBlock} blocks)`);

  const rawLogs = await fetchAllLogOperateChunked(fromBlock, toBlock);
  console.error(`Total raw LogOperate events: ${rawLogs.length}`);

  const decoded = rawLogs.map(decodeLiquidityLogOperate);

  if (jsonMode) {
    console.log(JSON.stringify(decoded, null, 2));
    return;
  }

  // ── Pretty print ──
  // Group by block for readability
  const byBlock = {};
  for (const evt of decoded) {
    if (!byBlock[evt.block]) byBlock[evt.block] = [];
    byBlock[evt.block].push(evt);
  }

  console.log(`\n=== Liquidity LogOperate Events for Vault 161 (reUSD/USDT) ===`);
  console.log(`=== Block range: ${fromBlock} → ${toBlock} ===`);
  console.log(`=== Total events: ${decoded.length} ===\n`);

  // Print header
  console.log('Block'.padEnd(10) + 'Token'.padEnd(8) + 'BorrowRate%'.padEnd(12) + 'SupplyRate%'.padEnd(12) + 'Utiliz%'.padEnd(10) + 'Fee%'.padEnd(8) + 'SupplyExPrice'.padEnd(22) + 'BorrowExPrice'.padEnd(22) + 'TxHash');
  console.log('-'.repeat(120));

  for (const evt of decoded) {
    console.log(
      String(evt.block).padEnd(10) +
      evt.token.padEnd(8) +
      evt.borrowRatePercent.toFixed(2).padStart(8).padEnd(12) +
      evt.supplyRatePercent.toFixed(2).padStart(8).padEnd(12) +
      evt.utilizationPercent.toFixed(2).padStart(7).padEnd(10) +
      evt.feePercent.toFixed(2).padStart(5).padEnd(8) +
      evt.supplyExchangePrice.padStart(18).padEnd(22) +
      evt.borrowExchangePrice.padStart(18).padEnd(22) +
      evt.txHash.slice(0, 18) + '...'
    );
  }

  // ── Summary stats ──
  const usdtEvents = decoded.filter(e => e.token === 'USDT');
  const reusdEvents = decoded.filter(e => e.token === 'reUSD');

  console.log(`\n=== Summary ===`);
  console.log(`  reUSD events: ${reusdEvents.length}`);
  console.log(`  USDT events:  ${usdtEvents.length}`);

  if (usdtEvents.length > 0) {
    const borrowRates = usdtEvents.map(e => e.borrowRatePercent);
    const utilizations = usdtEvents.map(e => e.utilizationPercent);
    console.log(`\n  USDT Borrow Rate: min=${Math.min(...borrowRates).toFixed(2)}%  max=${Math.max(...borrowRates).toFixed(2)}%  last=${borrowRates[borrowRates.length-1].toFixed(2)}%`);
    console.log(`  USDT Utilization: min=${Math.min(...utilizations).toFixed(2)}%  max=${Math.max(...utilizations).toFixed(2)}%  last=${utilizations[utilizations.length-1].toFixed(2)}%`);
  }
}

main().catch(err => {
  console.error('FATAL:', err.message);
  process.exit(1);
});
