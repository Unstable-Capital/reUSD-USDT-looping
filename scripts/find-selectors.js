#!/usr/bin/env node
/**
 * Try to find the correct function selectors for SharePriceCalculator
 * and Chainlink Price Feed contracts by computing keccak256 hashes
 * of common function signatures and calling them.
 */

require('dotenv').configDotenv({ path: require('path').join(__dirname, '..', '.env') });
const { createHash } = require('crypto');

const RPC_URL = process.env.RPC_URL_MAINNET;

async function rpcCall(method, params) {
  const resp = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const json = await resp.json();
  if (json.error) return { error: json.error };
  return { result: json.result };
}

// We need keccak256 but node crypto doesn't have it natively.
// Let's use a pure JS implementation of keccak256
// Actually, let's just hardcode common selectors or use eth_getCode + heuristics

// Common function selectors (precomputed):
const SELECTORS = {
  // SharePriceCalculator candidates
  'getSharePrice()': null, // we'll compute
  'sharePrice()': null,
  'currentSharePrice()': null,
  'latestSharePrice()': null,
  'price()': null,
  'getPrice()': null,
  'calculateSharePrice()': null,
  'accountingOracle()': null,
  'getAccountingOracle()': null,
  'owner()': null,
  'getSharePriceInAsset(address)': null,
  'getSharePriceInAsset()': null,
  // ERC4626/vault style
  'convertToAssets(uint256)': null,
  'totalAssets()': null,
  'totalSupply()': null,
  'asset()': null,
  'decimals()': null,
  'name()': null,
  'symbol()': null,
  // Admin
  'paused()': null,
  'VERSION()': null,
  'version()': null,
};

// Keccak256 implementation using the fact that we can get it from eth node
// OR, let's just use a different approach: fetch the contract bytecode and
// extract the function selectors from it.

async function getContractSelectors(address) {
  console.log(`\nFetching bytecode for ${address}...`);
  const { result, error } = await rpcCall('eth_getCode', [address, 'latest']);
  if (error) {
    console.log(`Error: ${JSON.stringify(error)}`);
    return [];
  }

  const code = result.slice(2); // remove 0x
  console.log(`Bytecode length: ${code.length / 2} bytes`);

  // Extract 4-byte selectors from PUSH4 opcodes (0x63) followed by common patterns
  // In EVM, function dispatch typically uses: PUSH4 <selector> EQ
  const selectors = new Set();
  for (let i = 0; i < code.length - 8; i += 2) {
    const opcode = code.slice(i, i + 2);
    if (opcode === '63') { // PUSH4
      const selector = '0x' + code.slice(i + 2, i + 10);
      selectors.add(selector);
    }
  }

  console.log(`Found ${selectors.size} potential 4-byte selectors`);
  return [...selectors];
}

// Known selector database (a subset of common ones)
const KNOWN_SELECTORS = {
  '0x06fdde03': 'name()',
  '0x95d89b41': 'symbol()',
  '0x313ce567': 'decimals()',
  '0x18160ddd': 'totalSupply()',
  '0x70a08231': 'balanceOf(address)',
  '0x8da5cb5b': 'owner()',
  '0x5c975abb': 'paused()',
  '0x54fd4d50': 'version()',
  '0x01e1d114': 'totalAssets()',
  '0x38d52e0f': 'asset()',
  '0x07a2d13a': 'convertToAssets(uint256)',
  '0xb3d7f6b9': 'convertToShares(uint256)',
  '0xc6e6f592': 'previewDeposit(uint256)',
  '0x0a28a477': 'previewRedeem(uint256)',
  '0xef8b30f7': 'previewMint(uint256)',
  '0xb460af94': 'previewWithdraw(uint256)',
  '0xe0c2ae66': 'getSharePrice()',
  '0x4c4cce2b': 'sharePrice()',
  '0x50d25bcd': 'latestAnswer()',
  '0xfeaf968c': 'latestRoundData()',
  '0x8205bf6a': 'latestTimestamp()',
  '0x668a0f02': 'latestRound()',
  '0x9a6fc8f5': 'getRoundData(uint80)',
  '0xf2fde38b': 'transferOwnership(address)',
  '0x2e1a7d4d': 'withdraw(uint256)',
  '0xb6b55f25': 'deposit(uint256)',
  '0xa035b1fe': 'price()',
  '0x98d5fdca': 'getPrice()',
  '0x17d7de7c': 'getName()',
  '0x7284e416': 'getDescription()',
  '0x8b7b5326': 'getSharePriceInAsset(address)',
  '0xd4aae0c4': 'bulkSetSharePrice(address[],uint256[])',
  '0x3fa4f245': 'getPrice()',
  '0x10c11f35': 'calculateSharePrice()',
  '0x4fbc05b1': 'latestPriceInfo()',
};

async function tryCall(address, selector, name) {
  const { result, error } = await rpcCall('eth_call', [{
    to: address,
    data: selector,
  }, 'latest']);

  if (error) {
    return { selector, name, status: 'reverted', error: error.message };
  }
  if (!result || result === '0x') {
    return { selector, name, status: 'empty' };
  }
  return { selector, name, status: 'success', result };
}

function formatResult(hex) {
  if (!hex || hex === '0x') return 'empty';
  const data = hex.slice(2);

  // Try as uint256 (32 bytes = 64 hex chars)
  if (data.length === 64) {
    const val = BigInt('0x' + data);
    if (val < 1000n) return `uint: ${val}`;
    if (val > 10n ** 15n && val < 10n ** 21n) {
      // Likely 18-decimal fixed point
      const whole = val / 10n ** 18n;
      const frac = val % (10n ** 18n);
      return `18dec: ${whole}.${frac.toString().padStart(18, '0')} (raw: ${val})`;
    }
    if (val > 10n ** 6n && val < 10n ** 10n) {
      return `8dec: ${Number(val) / 1e8} (raw: ${val})`;
    }
    return `raw: ${val}`;
  }

  // Try as string (offset + length + data)
  if (data.length >= 128) {
    try {
      const offset = Number(BigInt('0x' + data.slice(0, 64)));
      if (offset === 32) {
        const len = Number(BigInt('0x' + data.slice(64, 128)));
        if (len > 0 && len < 100) {
          const strHex = data.slice(128, 128 + len * 2);
          const str = Buffer.from(strHex, 'hex').toString('utf8');
          return `string: "${str}"`;
        }
      }
    } catch {}
  }

  return `hex(${data.length / 2}b): 0x${data.slice(0, 40)}...`;
}

async function main() {
  // SharePriceCalculator
  const SPC = '0xd1D104a7515989ac82F1AFDa15a23650411b05B8';
  const CLF = '0x0764BFa862164D28799F31e7e1e7206F5177B6bB';

  for (const [label, address] of [['SharePriceCalculator', SPC], ['Chainlink Feed', CLF]]) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`${label}: ${address}`);
    console.log('='.repeat(60));

    const selectors = await getContractSelectors(address);

    // Match known selectors
    const matched = [];
    const unknown = [];
    for (const sel of selectors) {
      if (KNOWN_SELECTORS[sel]) {
        matched.push({ selector: sel, name: KNOWN_SELECTORS[sel] });
      } else {
        unknown.push(sel);
      }
    }

    console.log(`\nMatched selectors (${matched.length}):`);
    for (const m of matched) {
      console.log(`  ${m.selector} = ${m.name}`);
    }
    console.log(`Unknown selectors (${unknown.length}):`);
    for (const u of unknown) {
      console.log(`  ${u}`);
    }

    // Try calling all matched selectors (no-arg ones only)
    console.log(`\nCalling no-arg functions...`);
    const noArgFuncs = matched.filter(m => {
      const sig = m.name;
      // Check if function takes no arguments
      const argsMatch = sig.match(/\(([^)]*)\)/);
      return argsMatch && argsMatch[1] === '';
    });

    for (const f of noArgFuncs) {
      const res = await tryCall(address, f.selector, f.name);
      if (res.status === 'success') {
        console.log(`  ${f.name} [${f.selector}]: ${formatResult(res.result)}`);
      } else {
        console.log(`  ${f.name} [${f.selector}]: ${res.status}`);
      }
    }

    // Also try calling unknown selectors with no args
    console.log(`\nTrying unknown selectors (no args)...`);
    for (const sel of unknown.slice(0, 30)) { // limit to first 30
      const res = await tryCall(address, sel, 'unknown');
      if (res.status === 'success') {
        console.log(`  ${sel}: ${formatResult(res.result)}`);
      }
    }
  }

  // Also try convertToAssets(1e18) on SharePriceCalculator to see if it's ERC4626
  console.log('\n\n--- Trying convertToAssets(1e18) on SharePriceCalculator ---');
  const oneE18 = '0x' + (10n ** 18n).toString(16).padStart(64, '0');
  const calldata = '0x07a2d13a' + oneE18.slice(2);
  const res = await rpcCall('eth_call', [{ to: SPC, data: calldata }, 'latest']);
  if (res.result && res.result !== '0x') {
    console.log(`Result: ${formatResult(res.result)}`);
  } else {
    console.log(`Reverted or empty: ${JSON.stringify(res.error || res.result)}`);
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
