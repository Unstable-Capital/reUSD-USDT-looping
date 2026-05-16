#!/usr/bin/env node
/**
 * Tests third-party APIs for reUSD fair value data:
 * 1. Re Protocol API (nav + apy)
 * 2. DeFiLlama stablecoin data
 * 3. CoinGecko market chart
 * 4. SharePriceCalculator.getSharePrice() on-chain call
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

function formatSharePrice(hex) {
  const bi = BigInt(hex);
  const whole = bi / 10n ** 18n;
  const frac = bi % (10n ** 18n);
  return `${whole}.${frac.toString().padStart(18, '0')}`;
}

async function testReProtocolAPI() {
  console.log('=== 1. Re Protocol API ===');
  console.log('URL: https://api.re.xyz/apy/get-apy');
  try {
    const resp = await fetch('https://api.re.xyz/apy/get-apy');
    const status = resp.status;
    console.log(`Status: ${status}`);
    const text = await resp.text();
    try {
      const data = JSON.parse(text);
      console.log('Response:', JSON.stringify(data, null, 2));
      if (data.nav) console.log(`NAV: ${data.nav}`);
      if (data.apy) console.log(`APY: ${data.apy}%`);
      return { success: true, data };
    } catch {
      console.log('Raw response (not JSON):', text.slice(0, 500));
      return { success: true, raw: text.slice(0, 500) };
    }
  } catch (err) {
    console.log(`Error: ${err.message}`);
    return { success: false, error: err.message };
  }
}

async function testDeFiLlama() {
  console.log('\n=== 2. DeFiLlama Stablecoin API ===');
  console.log('URL: https://stablecoins.llama.fi/stablecoin/339');
  try {
    const resp = await fetch('https://stablecoins.llama.fi/stablecoin/339');
    const status = resp.status;
    console.log(`Status: ${status}`);
    const data = await resp.json();

    // Show top-level keys
    console.log('Top-level keys:', Object.keys(data));

    if (data.name) console.log(`Name: ${data.name}`);
    if (data.symbol) console.log(`Symbol: ${data.symbol}`);
    if (data.pegType) console.log(`Peg type: ${data.pegType}`);
    if (data.pegMechanism) console.log(`Peg mechanism: ${data.pegMechanism}`);
    if (data.price) console.log(`Current price: ${data.price}`);

    // Check for historical data
    if (data.chainBalances) {
      const chains = Object.keys(data.chainBalances);
      console.log(`Chains: ${chains.join(', ')}`);
      for (const chain of chains) {
        const tokens = data.chainBalances[chain]?.tokens;
        if (tokens && tokens.length > 0) {
          console.log(`  ${chain}: ${tokens.length} data points`);
          console.log(`  First: ${JSON.stringify(tokens[0])}`);
          console.log(`  Last: ${JSON.stringify(tokens[tokens.length - 1])}`);
        }
      }
    }

    // Save full response
    const fs = require('fs');
    fs.writeFileSync(
      require('path').join(__dirname, '..', 'data', 'defillama-stablecoin-339.json'),
      JSON.stringify(data, null, 2)
    );
    console.log('Full response saved to data/defillama-stablecoin-339.json');

    return { success: true, data };
  } catch (err) {
    console.log(`Error: ${err.message}`);
    return { success: false, error: err.message };
  }
}

async function testDeFiLlamaPriceChart() {
  console.log('\n=== 2b. DeFiLlama Price Chart API ===');
  console.log('URL: https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=339');
  try {
    const resp = await fetch('https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=339');
    const status = resp.status;
    console.log(`Status: ${status}`);
    const data = await resp.json();

    if (Array.isArray(data)) {
      console.log(`Data points: ${data.length}`);
      if (data.length > 0) {
        console.log(`First: ${JSON.stringify(data[0])}`);
        console.log(`Last: ${JSON.stringify(data[data.length - 1])}`);
      }
    } else {
      console.log('Response keys:', Object.keys(data));
      console.log('Sample:', JSON.stringify(data).slice(0, 500));
    }

    return { success: true, data };
  } catch (err) {
    console.log(`Error: ${err.message}`);
    return { success: false, error: err.message };
  }
}

async function testDeFiLlamaPrice() {
  console.log('\n=== 2c. DeFiLlama Token Price API ===');
  const tokenAddr = '0x5086bf358635b81d8c47c66d1c8b9e567db70c72';
  const url = `https://coins.llama.fi/prices/current/ethereum:${tokenAddr}`;
  console.log(`URL: ${url}`);
  try {
    const resp = await fetch(url);
    const status = resp.status;
    console.log(`Status: ${status}`);
    const data = await resp.json();
    console.log('Response:', JSON.stringify(data, null, 2));
    return { success: true, data };
  } catch (err) {
    console.log(`Error: ${err.message}`);
    return { success: false, error: err.message };
  }
}

async function testDeFiLlamaHistoricalPrice() {
  console.log('\n=== 2d. DeFiLlama Historical Token Price (chart) ===');
  const tokenAddr = '0x5086bf358635b81d8c47c66d1c8b9e567db70c72';
  const url = `https://coins.llama.fi/chart/ethereum:${tokenAddr}`;
  console.log(`URL: ${url}`);
  try {
    const resp = await fetch(url);
    const status = resp.status;
    console.log(`Status: ${status}`);
    const data = await resp.json();
    if (data.coins) {
      const key = Object.keys(data.coins)[0];
      if (key && data.coins[key].prices) {
        const prices = data.coins[key].prices;
        console.log(`Data points: ${prices.length}`);
        if (prices.length > 0) {
          console.log(`First: ${JSON.stringify(prices[0])}`);
          console.log(`Last: ${JSON.stringify(prices[prices.length - 1])}`);
        }
        // Save
        const fs = require('fs');
        fs.writeFileSync(
          require('path').join(__dirname, '..', 'data', 'defillama-reusd-price-history.json'),
          JSON.stringify(data, null, 2)
        );
        console.log('Saved to data/defillama-reusd-price-history.json');
      } else {
        console.log('Response:', JSON.stringify(data).slice(0, 500));
      }
    } else {
      console.log('Response:', JSON.stringify(data).slice(0, 500));
    }
    return { success: true, data };
  } catch (err) {
    console.log(`Error: ${err.message}`);
    return { success: false, error: err.message };
  }
}

async function testCoinGecko() {
  console.log('\n=== 3. CoinGecko API ===');

  // First try the free API for basic price
  const basicUrl = 'https://api.coingecko.com/api/v3/simple/price?ids=re-protocol-reusd&vs_currencies=usd&include_24hr_change=true';
  console.log(`Basic price URL: ${basicUrl}`);
  try {
    const resp = await fetch(basicUrl, {
      headers: { 'Accept': 'application/json' }
    });
    const status = resp.status;
    console.log(`Status: ${status}`);
    if (status === 429) {
      console.log('Rate limited! Headers:', Object.fromEntries(resp.headers.entries()));
      return { success: false, error: 'rate_limited' };
    }
    const data = await resp.json();
    console.log('Basic price:', JSON.stringify(data, null, 2));
  } catch (err) {
    console.log(`Error: ${err.message}`);
  }

  // Try market chart (30 days)
  console.log('\nMarket chart (30 days):');
  const chartUrl = 'https://api.coingecko.com/api/v3/coins/re-protocol-reusd/market_chart?vs_currency=usd&days=30';
  console.log(`URL: ${chartUrl}`);
  try {
    // Small delay to avoid rate limiting
    await new Promise(r => setTimeout(r, 2000));
    const resp = await fetch(chartUrl, {
      headers: { 'Accept': 'application/json' }
    });
    const status = resp.status;
    console.log(`Status: ${status}`);
    if (status === 429) {
      console.log('Rate limited!');
      return { success: false, error: 'rate_limited' };
    }
    const data = await resp.json();

    if (data.prices) {
      console.log(`Price data points: ${data.prices.length}`);
      if (data.prices.length > 0) {
        console.log(`First: ${new Date(data.prices[0][0]).toISOString()} = $${data.prices[0][1]}`);
        console.log(`Last: ${new Date(data.prices[data.prices.length - 1][0]).toISOString()} = $${data.prices[data.prices.length - 1][1]}`);
      }

      const fs = require('fs');
      fs.writeFileSync(
        require('path').join(__dirname, '..', 'data', 'coingecko-reusd-30d.json'),
        JSON.stringify(data, null, 2)
      );
      console.log('Saved to data/coingecko-reusd-30d.json');
    } else {
      console.log('Response:', JSON.stringify(data).slice(0, 500));
    }

    return { success: true, data };
  } catch (err) {
    console.log(`Error: ${err.message}`);
    return { success: false, error: err.message };
  }
}

async function testOnChainSharePrice() {
  console.log('\n=== 4. On-chain getSharePrice() ===');
  const contractAddr = '0xd1D104a7515989ac82F1AFDa15a23650411b05B8';

  // getSharePrice() selector: keccak256("getSharePrice()") first 4 bytes
  // Let's compute it
  const { createHash } = require('crypto');
  // keccak256 is not in crypto, we'll just use the known selector
  // getSharePrice() = 0xe0c2ae66 (common, but let's try to find it)
  // Actually, we need to try common function signatures
  // From etherscan the function selector for getSharePrice() is typically 0xe0c2ae66
  // But let's also try sharePrice() = 0x4c4cce2b and getSharePrice()

  // Try multiple possible selectors
  const selectors = [
    { name: 'getSharePrice()', data: '0xe0c2ae66' },
    { name: 'sharePrice()', data: '0x4c4cce2b' },
    { name: 'currentSharePrice()', data: '0x' + 'a0' }, // unlikely, just try the first two
  ];

  for (const sel of selectors.slice(0, 2)) {
    console.log(`\nTrying ${sel.name} [${sel.data}]...`);
    try {
      const result = await rpcCall('eth_call', [{
        to: contractAddr,
        data: sel.data,
      }, 'latest']);

      if (result && result !== '0x') {
        const price = formatSharePrice(result);
        console.log(`Raw result: ${result}`);
        console.log(`Parsed share price: ${price}`);
        console.log(`As float: ${parseFloat(price).toFixed(6)}`);
        return { success: true, selector: sel.name, price };
      } else {
        console.log(`Result: ${result} (empty/revert)`);
      }
    } catch (err) {
      console.log(`Error: ${err.message}`);
    }
  }

  // Also try latestPriceInfo on the Chainlink feed
  console.log('\n--- Chainlink Price Feed latestPriceInfo() ---');
  const chainlinkAddr = '0x0764BFa862164D28799F31e7e1e7206F5177B6bB';
  // latestPriceInfo() - we need the selector
  // Try a few common ones
  const chainlinkSelectors = [
    { name: 'latestPriceInfo()', data: '0x4fbc05b1' },
    { name: 'latestAnswer()', data: '0x50d25bcd' },
    { name: 'latestRoundData()', data: '0xfeaf968c' },
  ];

  for (const sel of chainlinkSelectors) {
    console.log(`\nTrying ${sel.name} [${sel.data}]...`);
    try {
      const result = await rpcCall('eth_call', [{
        to: chainlinkAddr,
        data: sel.data,
      }, 'latest']);

      if (result && result !== '0x' && result.length > 10) {
        console.log(`Raw result: ${result}`);
        // Try to decode - for latestRoundData returns (roundId, answer, startedAt, updatedAt, answeredInRound)
        if (sel.name === 'latestRoundData()' && result.length >= 322) {
          const data = result.slice(2);
          const answer = BigInt('0x' + data.slice(64, 128));
          const updatedAt = Number(BigInt('0x' + data.slice(128, 192)));
          console.log(`Answer (raw): ${answer}`);
          // Try 8 decimals (standard Chainlink) and 18 decimals
          console.log(`Answer (8 dec): ${Number(answer) / 1e8}`);
          console.log(`Answer (18 dec): ${formatSharePrice('0x' + data.slice(64, 128))}`);
          console.log(`Updated at: ${new Date(updatedAt * 1000).toISOString()}`);
        } else if (sel.name === 'latestAnswer()') {
          const answer = BigInt(result);
          console.log(`Answer (raw): ${answer}`);
          console.log(`Answer (8 dec): ${Number(answer) / 1e8}`);
          console.log(`Answer (18 dec): ${formatSharePrice(result)}`);
        } else {
          // Generic decode - try to parse as share price
          console.log(`As 18-decimal: ${formatSharePrice(result)}`);
        }
      } else {
        console.log(`Result: ${result} (empty/revert)`);
      }
    } catch (err) {
      console.log(`Error: ${err.message}`);
    }
  }

  return { success: false };
}

async function main() {
  console.log('Testing all data sources for reUSD fair value / NAV\n');

  const results = {};
  results.reProtocol = await testReProtocolAPI();
  results.defillama = await testDeFiLlama();
  await testDeFiLlamaPriceChart();
  results.defillamaPrice = await testDeFiLlamaPrice();
  results.defillamaHistory = await testDeFiLlamaHistoricalPrice();
  results.coingecko = await testCoinGecko();
  results.onchain = await testOnChainSharePrice();

  console.log('\n\n========================================');
  console.log('=== DATA SOURCE SUMMARY ===');
  console.log('========================================');
  console.log(`Re Protocol API:     ${results.reProtocol.success ? 'WORKING' : 'FAILED'}`);
  console.log(`DeFiLlama Stablecoin:${results.defillama.success ? 'WORKING' : 'FAILED'}`);
  console.log(`DeFiLlama Price:     ${results.defillamaPrice.success ? 'WORKING' : 'FAILED'}`);
  console.log(`DeFiLlama History:   ${results.defillamaHistory.success ? 'WORKING' : 'FAILED'}`);
  console.log(`CoinGecko:           ${results.coingecko.success ? 'WORKING' : 'FAILED'}`);
  console.log(`On-chain call:       ${results.onchain.success ? 'WORKING' : 'FAILED'}`);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
