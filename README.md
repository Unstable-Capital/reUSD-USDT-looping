# reUSD/USDT Looping Strategy — Research & Analysis

Leveraged looping strategy: deposit reUSD as collateral on Fluid lending vault 161, borrow USDT, swap to reUSD on Fluid DEX, repeat. The spread between reUSD yield (~6% APY) and USDT borrow cost (~3.4-3.8%) creates the opportunity. At max LTV (87%, ~7.7x leverage), the theoretical levered spread is ~17-21%.

**Key risk**: exiting a Fluid lending position can take months via native redemption. DEX exit is the practical path but subject to liquidity and spread constraints.

---

## 1. Spread History

### Lending Spread (reUSD yield minus USDT borrow cost)

The reUSD NAV appreciates at ~0.017%/day (~6.08% APY). USDT borrow rates on Fluid vault 161 have ranged 3.42-3.78% since activation (March 11, 2026). The unlevered spread is approximately 2.3-2.7%.

| Metric | Value |
|--------|-------|
| reUSD yield (APY) | ~6.08% |
| USDT borrow rate (APR) | 3.42% - 3.78% |
| Unlevered spread | ~2.3% - 2.7% |
| Max LTV | 87% |
| Max theoretical leverage | ~7.7x |
| Levered spread (theoretical) | ~17% - 21% |

### Vault 161 TVL Growth

The vault grew from near-zero to ~12.7M reUSD supplied / ~11.5M USDT borrowed over 5 days, with a major scaling event on March 14.

### Charts

See [`charts/rates-tvl-utilization.png`](charts/rates-tvl-utilization.png) for a 3-panel chart showing:
- **Panel 1**: Vault 161 supply (reUSD collateral) and borrow (USDT debt) TVL
- **Panel 2**: USDT lending pool borrow rate (3.42-3.78%) and supply rate (1.99-2.50%)
- **Panel 3**: USDT lending pool utilization (64-72%)

Regenerate with:
```bash
python3 scripts/chart-rates-tvl.py
```

### On-Chain Data Sources

Lending rate data comes from `Liquidity.LogOperate` events on Fluid's Liquidity Layer (`0x52Aa899454998Be5b000Ad077a46Bbe360F4e497`), filtered by vault 161 address (`0xbbE29582232Cf6450D71a3b53535cE58035Fabe2`) and USDT token. 311 events since activation — roughly 60/day.

Each event's `exchangePricesAndConfig` packed uint256 contains borrow rate (bits 0-15), utilization (bits 30-43), and exchange prices (bits 91-218). The `totalAmounts` field contains supply/borrow TVL in BigMath 56|8 encoding.

---

## 2. Native Redemption Characteristics

Redeeming reUSD back to a liquid stablecoin is not as straightforward as unwrapping wstETH. There are two paths, both KYC-gated.

### Two Redemption Paths

**1. Instant Redemption Buffer**

The protocol maintains an on-chain instant redemption vault (`0x5C454f5526e41fBE917b63475CD8CA7E4631B147`) funded with sUSDe. When the buffer holds more than 1% of total reUSD supply, redemptions settle immediately (same-block). When it drops below 1%, the contract reverts to window-only mode. The target buffer size is approximately 10% of NAV.

As of March 16, 2026, the buffer holds ~9.77M sUSDe (~$12M), representing ~7.7% of total reUSD supply — instant redemptions are functioning.

**2. Quarterly Redemption Window**

When the instant buffer is depleted (below 1% of supply), redemptions queue for the next quarterly cycle. In the worst case this means up to a 3-month wait. Quarterly redemptions are allocated pro-rata across all queued requests and are not guaranteed to fill in full — if total redemption requests exceed available capacity, each redeemer receives a proportional share. Unfilled requests automatically roll to the subsequent quarter and continue to earn yield until settled.

### Redemption Rate

Redemptions settle at the current NAV (share price), not at a 1:1 dollar peg. The share price is updated once per day at approximately 00:00 UTC via an on-chain oracle feed (docs reference "Chainlink oracles" generically) calling `setSharePrice()` on the SharePriceCalculator contract (`0xd1D104a7515989ac82F1AFDa15a23650411b05B8`). The docs mention guardrails on maximum daily price-step size.

The NAV increases daily, currently tracking ~6.08% APY (variable, targeting 6-10% APY range per docs). There have been 295 daily price updates since inception on May 26, 2025 (block 22,567,831), starting from 1.000000 and currently at approximately 1.0667.

The yield floor that governs the daily rate is (per [Re Protocol docs](https://docs.re.xyz/protocol/how-the-re-protocol-works)):

```
max(7-day avg SOFR + 250 bps, Ethena sUSDe basis yield + 250 bps)
```

The resulting price is pushed on-chain daily. The yield is **not** directly from insurance premiums — reUSD holders receive a benchmark-linked return, while reUSDe holders absorb underwriting losses and capture surplus profits.

### Payout Asset

Redemptions pay out **sUSDe** (Staked USDe), not USDC or USDT directly — confirmed by 492 on-chain sUSDe transfers from the instant vault with zero non-sUSDe payouts ever. (Note: the Re Protocol docs claim "redemptions return the originally deposited stablecoin" but on-chain reality is always sUSDe.)

Converting sUSDe to USDT requires an additional step. The sUSDe cooldown is currently **0 seconds** (instant unstaking), so the path is: sUSDe → redeem via ERC-4626 to USDe (instant, ~1.224 USDe per sUSDe) → swap USDe for USDT on DEX. Alternatively, swap sUSDe directly for USDT on Uniswap V3 (~$12M TVL pool) or Curve. This adds friction and potential slippage to the effective exit rate.

### Limits and Constraints

| Parameter | Value |
|-----------|-------|
| Daily protocol-wide limit | 20% of high watermark (~$10.4M/day) — `dailyLimitBps()` = 2000 |
| Per-user daily limit | 10% of high watermark (~$5.2M/day) — `userLimitBps()` = 1000 |
| Total redeemable capacity | ~47.5M reUSD — `getTotalCapacity()` |
| High watermark | ~52.2M reUSD — `highWatermark()` |
| Min redemption | 0.01 reUSD |
| Max redemption | 1,000,000 reUSD |
| Minimum holding period | 40 days (documented for reUSDe; **unverified for reUSD** — not found on-chain or in docs) |
| KYC required | Yes (both deposit and redemption) — see below |
| Excluded jurisdictions | US, Canada, BVI, Switzerland, Afghanistan, Belarus, Cuba, Iran, Iraq, Lebanon, Libya, Myanmar, North Korea, Russia, Sudan, Syria, Venezuela, Zimbabwe, plus PEPs and sanctioned persons |

### KYC Process

KYC is **heavyweight identity verification**, not a simple IP/geofence block. Two-layer system:

1. **Sumsub** — government-issued ID scan (passport, national ID, or driver's license) + selfie/liveness biometric check
2. **Chainalysis** — on-chain wallet AML screening (sanctions lists, counterparty risk, ongoing transaction monitoring)

This is a regulatory requirement: protocol capital flows into a Cayman Islands-licensed reinsurer regulated by CIMA.

**On-chain mechanics:** The KYC Registry (`0x82F1806AEab5Ecb9a485eb041d5Ed4940b123995`) uses OpenZeppelin AccessControl with three roles (`DEFAULT_ADMIN_ROLE`, `KYC_ADMIN_ROLE`, `KYC_PROVIDER_ROLE`). A dedicated KYC Provider EOA (`0x97dd4581799796991e7479e178405506652f8db6`, ~3,662 txs) calls `approveKYC(address)` one address at a time after off-chain verification clears. `isKYCApproved(address)` is the on-chain gate checked by the ICL vault and Redemption Manager.

- **1,623 approved addresses** total since launch (~4 new approvals/day)
- Approval is a permanent on-chain flag — no recurring reverification observed
- DEX trading (Fluid, Curve) does **not** require KYC — only protocol mint/redeem is gated
- Timeline: minutes to hours for clean cases; up to a few business days for edge cases
- Cannot be bypassed with a VPN — requires a real non-US identity document and clean wallet

### Redemption Fee

The redemption fee is **admin-mutable**. On-chain history from the Redemption Manager (`0xa31deebb3680a3007120e74bcbdf4df36f042a40`):

| Date | Fee | Event |
|------|-----|-------|
| Before March 15, 2026 | 16 bps (0.16%) | Confirmed by past redemption transactions |
| March 15, 2026 (block 24,659,521) | **6 bps (0.06%)** | `FeeUpdated(uint16)` event |

The current fee is 6 bps. The `updateFee(uint16)` function (selector `0x2c6cda93`) exists on the contract, so the fee can change again. The Re Protocol docs do not publish fee amounts — they defer to the transparency dashboard at `app.re.xyz/transparency`.

### Implications for DEX Arbitrage

Because both deposit and redemption are KYC-gated, there is no permissionless arbitrage loop. If reUSD trades at a discount on a DEX, a non-KYC'd trader cannot buy cheap reUSD and redeem at NAV. reUSD is a standard ERC-20 and freely tradeable on DEXes without KYC — the gating applies only at the protocol mint/redeem boundary. This means DEX-NAV deviations can persist far longer and grow wider than they would for a token like wstETH, where permissionless wrap/unwrap keeps the spread tight.

A KYC'd institutional participant could in principle buy discounted reUSD on a DEX and redeem at NAV, but practical friction is substantial: the redemption pays sUSDe (not USDT), is subject to daily/per-user limits, and when the buffer is depleted, queues for a quarterly window with pro-rata allocation. This makes the "arbitrage" more of a slow, capital-intensive carry trade than a tight convergence mechanism.

---

## 3. DEX Price Deviation from Fair Value

### Fair Value Source

Fair value is the on-chain NAV from `SharePriceSet` events on the SharePriceCalculator (`0xd1D104a7515989ac82F1AFDa15a23650411b05B8`). 295 daily updates since block 22,567,831. Current NAV: ~1.0667.

### DEX Price Source

Fluid DEX swap events (`Swap(bool swap0to1, uint256 amountIn, uint256 amountOut, address to)`) on pool `0xb96ceE75211700bc148B95B1C907D726791f4457`. 543 swaps across 4 days (March 12-16, 2026).

**Note on mid-price**: The current `midPrice` in our data is computed from swap amounts (execution price = amountOut/amountIn), which is direction-aware and includes price impact. The Fluid DEX resolver provides a true pool mid-price via `getDexPricesAndExchangePrices(pool)` → `lastStoredPrice` (1e27 scale), which is the Uniswap sqrtPriceX96 equivalent — it reflects pool state independent of trade direction. The resolver also provides `centerPrice` (the AMM's slowly-shifting anchor). Both can be queried at any historical block via `eth_call`. For future analysis, enriching each swap with the pre-swap `lastStoredPrice` would give more accurate deviation measurements.

### Time-Weighted Spread (Block-Weighted)

Spread = DEX execution price − NAV. Positive = DEX premium, negative = DEX discount. Between observations, the last known spread is carried forward (each block counts equally).

| Statistic | Spread (bps) |
|-----------|-------------|
| Min | -15.31 |
| P10 | -15.31 |
| P25 | -15.31 |
| Median | -1.47 |
| P75 | 0.72 |
| P90 | 2.60 |
| Max | 5.16 |
| **Time-weighted avg** | **-4.50** |

The DEX typically trades at a slight discount to NAV. The heavily negative p10/p25 reflect an early period of persistent discount in the first ~24 hours of the pool's life, which had large block-weight because few swaps occurred during that window.

### Directional Analysis

| Direction | Swaps | Avg Spread |
|-----------|-------|-----------|
| Buy reUSD (USDT→reUSD) | 338 | +1.67 bps |
| Sell reUSD (reUSD→USDT) | 205 | -1.80 bps |

The ~3.5 bps round-trip spread between buy and sell directions reflects the effective DEX cost. Combined with the **0.02% (2 bps) pool fee**, a full round-trip (enter + exit via DEX) costs approximately **5.5 bps**.

### DEX TVL Time Series

The Fluid DEX pool emits only `Swap` events — no reserve/liquidity events. DEX TVL must be reconstructed by calling the resolver's `getDexCollateralReserves(pool)` at historical blocks. A test script (`scripts/test-fluid-dex-tvl-timeseries.js`) confirmed this works:

| Date | reUSD Reserves | USDT Reserves | TVL ($) |
|------|---------------|---------------|---------|
| Mar 11 | 9.00 | 9.59 | $19 |
| Mar 12 | 37.36 | 8.04 | $48 |
| Mar 14 | 3,149,314 | 2,943,442 | $6.3M |
| Mar 15 | 5,435,093 | 5,920,469 | $11.7M |
| Mar 16 | 5,069,710 | 6,310,830 | $11.7M |

The pool bootstrapped from near-zero to $11.7M in 4 days. Fluid's liquidity comes from its central Liquidity layer (lending deposits), not traditional LPs.

---

## 4. DEX Liquidity from Other Pairs

### Re Protocol reUSD Pools

| DEX | Pair | Pool Address | TVL | 24h Volume | Fee | Created |
|-----|------|-------------|-----|------------|-----|---------|
| Fluid DEX | reUSD/USDT | `0xb96ceE75211700bc148B95B1C907D726791f4457` | $11.78M | $2.07M | 0.02% | 2026-03-12 |
| Curve | reUSD/sUSDe | `0x5c2ab69eb2bf12a2f4572d178687bd4660512972` | $1.41M | $538K | - | 2025-08-19 |
| Curve | reUSD/USDC | `0xf74c91b36c26543a0aa820bef407a577e5498bf0` | $445K | $322K | - | 2025-05-27 |
| Curve | reUSD/frxUSD | `0x421194e547eb49304b3e99ffd26b164f9832d395` | $203 | $0 | - | - |
| Supernova CL | reUSD/USDC | `0xa6bb68ff426a57029ec06162cb1a9f7aadde5354` | $210 | $0 | 0.05% | - |

**Total DEX TVL: ~$13.6M** against a protocol TVL of ~$215M — only about 6.5% of total supply is represented in DEX liquidity.

### Fluid DEX Dominance

The Fluid DEX reUSD/USDT pool was created on March 12, 2026 — just 4 days before this writing — yet it already holds roughly 6x the combined liquidity of all prior pools. This is because Fluid's liquidity architecture differs from traditional AMMs: liquidity is drawn from Fluid's central Liquidity layer (lending deposits), not from conventional LP provisioning. This design can bootstrap deep liquidity quickly but also means the pool's depth depends on the broader Fluid lending market rather than dedicated LPs.

### Indexing and Discovery

reUSD is **not indexed by DexScreener**. It is listed on CoinGecko (ID: `re-protocol-reusd`) and appears on GeckoTerminal, which provides OHLCV data for the Curve pools. The Fluid DEX pool is too new to have extensive third-party coverage.

### Flash Loan Sources for USDT

| Source | Available USDT |
|--------|---------------|
| Morpho | ~$205M |
| Spark | ~$79M |
| Uniswap V4 | ~$43M |
| Balancer | ~$64K |

### Resupply reUSD (Different Token — For Reference Only)

There is a separate "reUSD" token from the Resupply protocol (Convex/Yearn ecosystem) at `0x57aB1E0003F623289CD798B1824Be09a793e4Bec`. Do not confuse with Re Protocol's reUSD.

| DEX | Pair | TVL |
|-----|------|-----|
| Curve | Resupply reUSD/scrvUSD | $8.70M |
| Curve | Resupply reUSD/sfrxUSD | $2.87M |
| Curve | Resupply reUSD/fxUSD | $465K |
| Curve | Resupply reUSD/sDOLA | $236K |

---

## 5. Other Mechanisms Worth Noting

### Token Model: Non-Rebasing, Price-Appreciating

reUSD follows the same value-accrual pattern as wstETH and sDAI: your token balance stays fixed after minting, and value accumulates through a rising share price. This is in contrast to rebasing tokens (like stETH or aTokens) where balances change. The share price is currently ~1.0667 and increases at roughly 0.017% per day.

### Upgradeable Proxy

reUSD is deployed as a UUPS upgradeable proxy (EIP-1967). The implementation contract (`0xb5276c436f65913cd5332de745d04fedeb4a21d4`, labeled "ShareToken") can be swapped by whichever address holds `UPGRADER_ROLE`. It is unclear from public documentation whether this role is held by a multisig, a timelock, or a single EOA. This is a meaningful centralization risk — an upgrade could alter mint/burn logic, transfer restrictions, or any other token behavior.

### Centralized Price Oracle

The daily share price is set by an address holding `PRICE_SETTER_ROLE`, which triggers `setSharePrice()` on the SharePriceCalculator contract. The computation happens off-chain via Chainlink Functions (FunctionsCoordinator at `0x2557392efb550ddee9b8799ea478e624e964d49b`), which provides infrastructure but does not independently verify the NAV. If the oracle were compromised or the PRICE_SETTER_ROLE misused, the on-chain price could diverge from reality.

### KYC Gating Prevents Permissionless Arbitrage

Both deposits and redemptions are gated by a KYC Registry contract (`0x82F1806AEab5Ecb9a485eb041d5Ed4940b123995`). This is the single most important structural difference from tokens like wstETH. No permissionless mint-at-NAV-and-sell or buy-and-redeem-at-NAV loop exists — DEX prices can deviate from NAV and persist until a KYC'd participant acts.

### Insurance Backing and Risk Tranching

Re Protocol channels capital into non-catastrophic insurance lines: auto, homeowners, and workers' compensation. Losses are absorbed first by **reUSDe** (the risk-bearing tranche, 15-25% APY). reUSD holders are principal-protected by this first-loss buffer.

| Token | Target APY | Risk Profile |
|-------|-----------|--------------|
| reUSD | 6-8% | Principal-protected; losses absorbed by reUSDe first |
| reUSDe | 15-25% | First-loss position; higher yield compensates for bearing downside risk |

### Infrastructure and Governance

| Component | Provider/Detail |
|-----------|----------------|
| Custodian | Fireblocks |
| Auditor | Grant Thornton Cayman |
| Daily attestations | The Network Firm |
| Operating entity | Resilience BVI Ltd (British Virgin Islands) |
| Chains deployed | Ethereum, Base, Arbitrum, Avalanche, Ink, BSC |

### Fluid Lending Vaults (Brand New)

Three Fluid lending vaults accepting reUSD as collateral were activated on March 11, 2026 (block 24,636,449):

| Vault ID | Pair | LTV | Liquidation Threshold |
|----------|------|-----|-----------------------|
| 160 | reUSD/USDC | 87% | 90% |
| 161 | reUSD/USDT | 87% | 90% |
| 162 | reUSD/GHO | 87% | 90% |

The 87% LTV with a 90% liquidation threshold allows high leverage (~7.7x theoretical) but leaves only a 3-percentage-point buffer between max borrow and liquidation. A leveraged position could be liquidated during an intraday DEX price dip even if the underlying NAV hasn't changed.

---

## 6. Scripts Reference

### Scripts to Run for Updating This Analysis

Run in this order:

```bash
# 1. Fetch latest NAV (fair value) events
node scripts/fetch-share-price-events.js

# 2. Fetch latest Fluid DEX swap events (30-day window)
node scripts/fetch-fluid-dex-swaps.js --days 30

# 3. Fetch on-chain lending rate data (Liquidity.LogOperate events)
node scripts/fluid-onchain-rates.js --from 24636449 --json > data/liquidity-log-operate.json

# 4. Fetch vault-level TVL data (Vault.LogOperate events)
node scripts/fetch-vault-log-operate.js

# 5. Compute DEX vs NAV spread
node scripts/analyze-dex-nav-spread.js

# 6. Compute time-weighted spread statistics
node scripts/time-weighted-spread-stats.js

# 7. Regenerate the 3-panel chart (TVL, rates, utilization)
python3 scripts/chart-rates-tvl.py
```

Output data lands in `data/`, charts in `charts/`.

### Exploratory / Investigation Scripts (Not Part of Update Pipeline)

These scripts were created during the initial research phase to probe contracts, test APIs, and verify data sources. They are not needed for routine updates but are preserved for reference.

| Script | Purpose | Why Not in Pipeline |
|--------|---------|-------------------|
| `verify-onchain.js` | Verified that `getSharePrice()` works on the SharePriceCalculator at current and historical blocks. Confirmed the correct function selector is `0x5b1dac60`. | One-time verification — the selector is now known and used by `fetch-share-price-events.js`. |
| `find-selectors.js` | Brute-forced keccak256 hashes of candidate function signatures against the SharePriceCalculator and Chainlink feed bytecode to discover working selectors. | One-time discovery — the correct selectors are now hardcoded in the fetcher scripts. |
| `test-apis.js` | Tested third-party APIs (Re Protocol `api.re.xyz/apy/get-apy`, DeFiLlama stablecoin endpoint, CoinGecko market chart). Saved sample responses to `data/`. | API validation — confirmed which endpoints work and what they return. On-chain events are the primary data source; APIs are supplementary. |
| `fluid-defillama-rates.js` | Fetched Fluid lending pool yield data from DeFiLlama's yields API. Found pool IDs for USDT supply, reUSD/USDT lending, and DEX LP. | Only 4 data points existed (daily, newly listed). On-chain LogOperate events provide far more granular data (~60 events/day). |
| `fluid-resolver-snapshot.js` | Called VaultResolver at specific blocks via `cast` to get point-in-time rate snapshots. Proved historical `eth_call` works for rate reconstruction. | Superseded by `fluid-onchain-rates.js` which fetches events in bulk rather than querying block-by-block. Still useful for spot-checking a specific block. |
| `fluid-vault-data.js` | Comprehensive vault data fetcher using `cast` calls to resolver contracts. Computes APY from exchange price growth between blocks. | Most complete single-block snapshot tool, but the event-based approach (`fluid-onchain-rates.js`) is more efficient for time series. Useful for deep-dive on a specific block. |
| `test-fluid-dex-prices.js` | Tested the Fluid DEX resolver's `getDexPricesAndExchangePrices()` to find the Uniswap-style mid-price equivalent (`lastStoredPrice`). Confirmed it changes per-swap while `centerPrice` stays stable. | Research finding — proved that a true mid-price exists and can be queried historically. Future work: enrich swap data with pre-swap `lastStoredPrice` for more accurate spread measurement. |
| `test-fluid-dex-tvl-timeseries.js` | Built a DEX TVL time series by calling `getDexCollateralReserves()` at historical blocks. Proved pool grew from $19 to $11.7M in 4 days. | Validated the approach. For production use, should be integrated into the chart pipeline with finer block granularity. |
| `chart-rates-tvl.js` | Node.js wrapper that auto-fetches rate data if missing, then invokes the Python chart script. | Convenience wrapper; the Python script `chart-rates-tvl.py` can be run directly. |

### Key Contracts

| Contract | Address | Purpose |
|----------|---------|---------|
| reUSD Token | `0x5086bf358635b81d8c47c66d1c8b9e567db70c72` | ERC-20 token (proxy) |
| SharePriceCalculator | `0xd1D104a7515989ac82F1AFDa15a23650411b05B8` | NAV oracle, `getSharePrice()` |
| Fluid Vault 161 | `0xbbE29582232Cf6450D71a3b53535cE58035Fabe2` | reUSD/USDT lending vault |
| Fluid Liquidity Layer | `0x52Aa899454998Be5b000Ad077a46Bbe360F4e497` | LogOperate events |
| Fluid DEX Pool | `0xb96ceE75211700bc148B95B1C907D726791f4457` | reUSD/USDT swaps |
| Fluid DEX Resolver | `0x11D80CfF056Cef4F9E6d23da8672fE9873e5cC07` | Price/reserve queries |
| VaultResolver | `0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC` | Vault state queries |
| Chainlink Price Feed | `0x0764BFa862164D28799F31e7e1e7206F5177B6bB` | NAV price feed |
| Redemption Manager | `0xa31deebb3680a3007120e74bcbdf4df36f042a40` | Burns reUSD, pays sUSDe |
| KYC Registry | `0x82F1806AEab5Ecb9a485eb041d5Ed4940b123995` | KYC gatekeeper |
