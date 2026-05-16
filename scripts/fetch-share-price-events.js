#!/usr/bin/env node
/**
 * Fetches all SharePriceSet events from the SharePriceCalculator contract.
 *
 * Contract: 0xd1D104a7515989ac82F1AFDa15a23650411b05B8
 * Event: SharePriceSet(uint256 oldSharePrice, uint256 newSharePrice)
 * Topic: 0x4a1ac874d2c95dbf06e8751911760755154ef5c49e9ecfd9b5e71a11664a239c
 * Start block: 22,567,831 (May 26, 2025)
 *
 * Outputs NDJSON to data/share-price-events.ndjson
 */

require('dotenv').configDotenv({ path: require('path').join(__dirname, '..', '.env') });
const RPC_URL = process.env.RPC_URL_MAINNET;
const CONTRACT = '0xd1D104a7515989ac82F1AFDa15a23650411b05B8';
const TOPIC = '0x4a1ac874d2c95dbf06e8751911760755154ef5c49e9ecfd9b5e71a11664a239c';
const START_BLOCK = 22567831;
const CHUNK_SIZE = 50000; // Alchemy allows up to 100k but safer with 50k
const OUTPUT_FILE = require('path').join(__dirname, '..', 'data', 'share-price-events.ndjson');

const fs = require('fs');
const path = require('path');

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

function hexToBigInt(hex) {
  return BigInt(hex);
}

function formatSharePrice(raw) {
  // Share prices are 18-decimal fixed point (1e18 = 1.0)
  const bi = BigInt(raw);
  const whole = bi / 10n ** 18n;
  const frac = bi % (10n ** 18n);
  return `${whole}.${frac.toString().padStart(18, '0')}`;
}

async function main() {
  console.log('Fetching current block number...');
  const latestBlockHex = await rpcCall('eth_blockNumber', []);
  const latestBlock = Number(hexToBigInt(latestBlockHex));
  console.log(`Latest block: ${latestBlock}`);
  console.log(`Scanning from block ${START_BLOCK} to ${latestBlock} (${latestBlock - START_BLOCK} blocks)`);

  const allEvents = [];
  let fromBlock = START_BLOCK;

  while (fromBlock <= latestBlock) {
    const toBlock = Math.min(fromBlock + CHUNK_SIZE - 1, latestBlock);
    const fromHex = '0x' + fromBlock.toString(16);
    const toHex = '0x' + toBlock.toString(16);

    process.stdout.write(`  Fetching ${fromBlock}-${toBlock}...`);

    const logs = await rpcCall('eth_getLogs', [{
      address: CONTRACT,
      topics: [TOPIC],
      fromBlock: fromHex,
      toBlock: toHex,
    }]);

    console.log(` ${logs.length} events`);
    allEvents.push(...logs);

    fromBlock = toBlock + 1;
  }

  console.log(`\nTotal events fetched: ${allEvents.length}`);

  // Parse and write NDJSON
  const ws = fs.createWriteStream(OUTPUT_FILE);
  const parsed = [];

  for (const log of allEvents) {
    const blockNumber = Number(hexToBigInt(log.blockNumber));
    const txHash = log.transactionHash;
    const logIndex = Number(hexToBigInt(log.logIndex));

    // Data field contains two uint256 values (old and new share price), each 32 bytes
    const data = log.data.slice(2); // remove 0x
    const oldSharePriceRaw = '0x' + data.slice(0, 64);
    const newSharePriceRaw = '0x' + data.slice(64, 128);

    const oldSharePrice = formatSharePrice(oldSharePriceRaw);
    const newSharePrice = formatSharePrice(newSharePriceRaw);
    const oldSharePriceWei = hexToBigInt(oldSharePriceRaw).toString();
    const newSharePriceWei = hexToBigInt(newSharePriceRaw).toString();

    const record = {
      blockNumber,
      txHash,
      logIndex,
      oldSharePrice,
      newSharePrice,
      oldSharePriceWei,
      newSharePriceWei,
    };

    parsed.push(record);
    ws.write(JSON.stringify(record) + '\n');
  }

  ws.end();

  console.log(`\nWritten ${parsed.length} records to ${OUTPUT_FILE}`);

  // Now enrich with timestamps by fetching block data for each unique block
  console.log('\nFetching block timestamps...');
  const uniqueBlocks = [...new Set(parsed.map(r => r.blockNumber))];
  console.log(`${uniqueBlocks.length} unique blocks to fetch timestamps for`);

  const blockTimestamps = {};
  // Batch in groups of 20 to avoid rate limiting
  for (let i = 0; i < uniqueBlocks.length; i += 20) {
    const batch = uniqueBlocks.slice(i, i + 20);
    const promises = batch.map(async (bn) => {
      const blockHex = '0x' + bn.toString(16);
      const block = await rpcCall('eth_getBlockByNumber', [blockHex, false]);
      return { blockNumber: bn, timestamp: Number(hexToBigInt(block.timestamp)) };
    });
    const results = await Promise.all(promises);
    for (const r of results) {
      blockTimestamps[r.blockNumber] = r.timestamp;
    }
    process.stdout.write(`  Fetched timestamps for ${Math.min(i + 20, uniqueBlocks.length)}/${uniqueBlocks.length} blocks\r`);
  }
  console.log('');

  // Write enriched NDJSON with timestamps
  const enrichedFile = require('path').join(__dirname, '..', 'data', 'share-price-events-with-timestamps.ndjson');
  const ws2 = fs.createWriteStream(enrichedFile);

  for (const record of parsed) {
    const ts = blockTimestamps[record.blockNumber];
    const enriched = {
      ...record,
      timestamp: ts,
      date: new Date(ts * 1000).toISOString(),
    };
    ws2.write(JSON.stringify(enriched) + '\n');
  }

  ws2.end();
  console.log(`Written enriched data to ${enrichedFile}`);

  // Print summary
  console.log('\n=== SUMMARY ===');
  console.log(`Total events: ${parsed.length}`);

  if (parsed.length > 0) {
    console.log(`\nFirst 5 events:`);
    for (const r of parsed.slice(0, 5)) {
      const ts = blockTimestamps[r.blockNumber];
      const date = new Date(ts * 1000).toISOString();
      console.log(`  Block ${r.blockNumber} (${date}): ${r.oldSharePrice} -> ${r.newSharePrice}`);
    }

    console.log(`\nLast 5 events:`);
    for (const r of parsed.slice(-5)) {
      const ts = blockTimestamps[r.blockNumber];
      const date = new Date(ts * 1000).toISOString();
      console.log(`  Block ${r.blockNumber} (${date}): ${r.oldSharePrice} -> ${r.newSharePrice}`);
    }

    // Calculate price change
    const firstPrice = parseFloat(parsed[0].newSharePrice);
    const lastPrice = parseFloat(parsed[parsed.length - 1].newSharePrice);
    const pctChange = ((lastPrice - firstPrice) / firstPrice * 100).toFixed(4);
    console.log(`\nPrice progression: ${firstPrice.toFixed(6)} -> ${lastPrice.toFixed(6)} (${pctChange}%)`);

    // Time span
    const firstTs = blockTimestamps[parsed[0].blockNumber];
    const lastTs = blockTimestamps[parsed[parsed.length - 1].blockNumber];
    const daysDiff = ((lastTs - firstTs) / 86400).toFixed(1);
    console.log(`Time span: ${daysDiff} days`);

    // Average update frequency
    if (parsed.length > 1) {
      const avgFreqHours = ((lastTs - firstTs) / (parsed.length - 1) / 3600).toFixed(2);
      console.log(`Average update frequency: every ${avgFreqHours} hours`);
    }
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
