# CLAUDE.md — reUSD/USDT Looping Strategy Research

## What This Repo Is

Research and analysis for a leveraged looping strategy on Fluid Protocol: deposit reUSD as collateral, borrow USDT, swap to reUSD, repeat. The spread between reUSD yield (~6% APY) and USDT borrow cost (~3.7%) creates the opportunity.

This is a research/data repo, not an execution system. Scripts fetch on-chain data, compute analytics, and generate charts.

## Key Files

- `README.md` — Full analysis with 6 sections: spread history, redemption, DEX-NAV deviation, liquidity, mechanisms, scripts reference
- `temp.md` — Original research notes migrated from the executor repo (less reliable than README where they conflict)
- `scripts/` — Node.js and Python scripts for data fetching and analysis
- `data/` — NDJSON and JSON output files from scripts
- `charts/` — Generated chart images

## Running the Update Pipeline

```bash
node scripts/fetch-share-price-events.js
node scripts/fetch-fluid-dex-swaps.js --days 30
node scripts/fluid-onchain-rates.js --from 24636449 --json > data/liquidity-log-operate.json
node scripts/fetch-vault-log-operate.js
node scripts/analyze-dex-nav-spread.js
node scripts/time-weighted-spread-stats.js
python3 scripts/chart-rates-tvl.py
```

## Key Contracts (Ethereum Mainnet)

| Contract | Address |
|----------|---------|
| reUSD Token | `0x5086bf358635b81d8c47c66d1c8b9e567db70c72` |
| SharePriceCalculator | `0xd1D104a7515989ac82F1AFDa15a23650411b05B8` |
| Fluid Vault 161 (reUSD/USDT) | `0xbbE29582232Cf6450D71a3b53535cE58035Fabe2` |
| Fluid Liquidity Layer | `0x52Aa899454998Be5b000Ad077a46Bbe360F4e497` |
| Fluid DEX Pool | `0xb96ceE75211700bc148B95B1C907D726791f4457` |
| Fluid DEX Resolver | `0x11D80CfF056Cef4F9E6d23da8672fE9873e5cC07` |

## Event Topics

| Event | Topic0 | Contract |
|-------|--------|----------|
| SharePriceSet | `0x4a1ac874d2c95dbf06e8751911760755154ef5c49e9ecfd9b5e71a11664a239c` | SharePriceCalculator |
| Swap | `0xdc004dbca4ef9c966218431ee5d9133d337ad018dd5b5c5493722803f75c64f7` | Fluid DEX Pool |
| LogOperate | `0x4d93b232a24e82b284ced7461bf4deacffe66759d5c24513e6f29e571ad78d15` | Liquidity Layer |

## RPC

Uses Alchemy mainnet RPC via `RPC_URL_MAINNET` env var loaded from `.env` (see `.env.sample`). All scripts use `require('dotenv').config()` to load it.

## Gotchas

- **Two different reUSD tokens exist.** Re Protocol's (`0x5086bf...`) is ours. Resupply's (`0x57aB1E...`) is unrelated.
- **Fluid DEX pool is only ~4 days old** (created March 12, 2026). Historical DEX data is very limited.
- **NAV updates once per day** at ~23:47 UTC. Between updates, the NAV is stale by up to 24 hours.
- **The DEX fee is 0.02%** (2 bps), not 2%. The raw `fee` field from discovery uses a 4-decimal format (200 = 0.02%).
- **No subgraph** exists for Fluid protocol. All data comes from eth_getLogs or historical eth_call.
- **LogOperate bit-packing**: borrow rate is bits 0-15 (1e2 format), utilization is bits 30-43 (1e2 format), exchange prices are 64-bit fields at bits 91-154 and 155-218 (1e12 base).
- **Fluid DEX mid-price**: The `lastStoredPrice` from resolver's `getDexPricesAndExchangePrices()` is the true pool mid-price (1e27 scale). The swap-derived price (amountOut/amountIn) is execution price and includes slippage.

## Related Repos

- `~/leveraged-stablecoin-arbitrarge-execution-v2/` — The execution system. The `simulation/collectRaw/fluid.js` adapter was the reference for the swap fetcher in this repo. The `discovery/` pipeline has the Fluid DEX adapter that discovered this pool.
