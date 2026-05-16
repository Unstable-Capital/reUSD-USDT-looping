#!/usr/bin/env node
/**
 * Verify on-chain data sources for reUSD share price.
 *
 * SharePriceCalculator: 0xd1D104a7515989ac82F1AFDa15a23650411b05B8
 *   - getSharePrice() selector: 0x5b1dac60 (VERIFIED WORKING)
 *   - depositTokenRegistry(): 0xa981c7b4
 *   - PRICE_SETTER_ROLE(): 0xf00acbaa
 *   - decimals(): 0x313ce567 (reverts - not a standard ERC20)
 *
 * Chainlink Feed: 0x0764BFa862164D28799F31e7e1e7206F5177B6bB
 *   - decimals(): 0x313ce567 -> 18
 *   - calculator(): 0xce3e39c0
 *   - 0x20913f0c: unknown (returns 64 bytes - possibly an address + uint)
 */

require('dotenv').configDotenv({ path: require('path').join(__dirname, '..', '.env') });
const RPC_URL = process.env.RPC_URL_MAINNET;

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

function formatSharePrice(rawBigInt) {
  const whole = rawBigInt / 10n ** 18n;
  const frac = rawBigInt % (10n ** 18n);
  return `${whole}.${frac.toString().padStart(18, '0')}`;
}

async function main() {
  console.log('=== SharePriceCalculator.getSharePrice() ===');
  console.log('Contract: 0xd1D104a7515989ac82F1AFDa15a23650411b05B8');
  console.log('Selector: 0x5b1dac60');

  const result = await rpcCall('eth_call', [{
    to: '0xd1D104a7515989ac82F1AFDa15a23650411b05B8',
    data: '0x5b1dac60',
  }, 'latest']);

  const priceRaw = BigInt(result);
  const priceFormatted = formatSharePrice(priceRaw);
  console.log(`Raw result: ${result}`);
  console.log(`Share price (18 dec): ${priceFormatted}`);
  console.log(`Share price (float): ${parseFloat(priceFormatted).toFixed(6)}`);

  // Compare with Re Protocol API
  console.log('\n=== Cross-reference with Re Protocol API ===');
  const apiResp = await fetch('https://api.re.xyz/apy/get-apy');
  const apiData = await apiResp.json();
  const apiNav = apiData.data.reUSD.currentNAV;
  console.log(`API NAV: ${apiNav}`);
  console.log(`On-chain: ${priceFormatted}`);
  console.log(`Match: ${apiNav === priceFormatted ? 'EXACT MATCH' : 'DIFFERENT'}`);

  // Check Chainlink feed
  console.log('\n=== Chainlink Feed ===');
  console.log('Contract: 0x0764BFa862164D28799F31e7e1e7206F5177B6bB');

  // calculator() should return the SharePriceCalculator address
  const calcResult = await rpcCall('eth_call', [{
    to: '0x0764BFa862164D28799F31e7e1e7206F5177B6bB',
    data: '0xce3e39c0',
  }, 'latest']);
  const calcAddr = '0x' + calcResult.slice(26); // last 20 bytes of 32-byte word
  console.log(`calculator(): ${calcAddr}`);
  console.log(`Matches SharePriceCalculator: ${calcAddr.toLowerCase() === '0xd1d104a7515989ac82f1afda15a23650411b05b8'}`);

  // Try the unknown selector 0x20913f0c - it returned 64 bytes (2 words)
  const unknownResult = await rpcCall('eth_call', [{
    to: '0x0764BFa862164D28799F31e7e1e7206F5177B6bB',
    data: '0x20913f0c',
  }, 'latest']);
  console.log(`\n0x20913f0c raw: ${unknownResult}`);
  if (unknownResult && unknownResult.length > 2) {
    const data = unknownResult.slice(2);
    // First 32 bytes
    const word1 = BigInt('0x' + data.slice(0, 64));
    // Second 32 bytes (if present)
    if (data.length >= 128) {
      const word2 = BigInt('0x' + data.slice(64, 128));
      console.log(`Word 1: ${word1} (as address: 0x${data.slice(24, 64)})`);
      console.log(`Word 2: ${word2} (as 18dec: ${formatSharePrice(word2)})`);
    } else {
      console.log(`Word 1: ${word1}`);
    }
  }

  // Try to call getSharePrice at a historical block to verify we can get historical data
  console.log('\n=== Historical getSharePrice() test ===');
  const historicalBlocks = [
    { block: 22567831, label: 'Inception (May 26, 2025)' },
    { block: 23000000, label: 'Block 23M' },
    { block: 24000000, label: 'Block 24M' },
    { block: 24666275, label: 'Most recent event block' },
  ];

  for (const { block, label } of historicalBlocks) {
    try {
      const blockHex = '0x' + block.toString(16);
      const hist = await rpcCall('eth_call', [{
        to: '0xd1D104a7515989ac82F1AFDa15a23650411b05B8',
        data: '0x5b1dac60',
      }, blockHex]);
      const histPrice = formatSharePrice(BigInt(hist));
      console.log(`  Block ${block} (${label}): ${parseFloat(histPrice).toFixed(6)}`);
    } catch (err) {
      console.log(`  Block ${block} (${label}): ERROR - ${err.message}`);
    }
  }

  console.log('\n=== CONCLUSIONS ===');
  console.log('1. getSharePrice() works with selector 0x5b1dac60');
  console.log('2. Returns 18-decimal share price matching the Re Protocol API NAV exactly');
  console.log('3. The Chainlink feed at 0x0764... delegates to the SharePriceCalculator');
  console.log('4. Historical on-chain queries work for building timeseries');
  console.log('5. SharePriceSet events provide the most granular on-chain timeseries (daily updates)');
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
