# Re Protocol reUSD — Research Findings & Open Questions

## 1. Token Identity

**CRITICAL**: There are two different tokens both called "reUSD" on Ethereum mainnet:

| | Re Protocol reUSD | Resupply reUSD |
|---|---|---|
| Address | `0x5086bf358635b81d8c47c66d1c8b9e567db70c72` | `0x57aB1E0003F623289CD798B1824Be09a793e4Bec` |
| Protocol | Re Protocol (re.xyz) — decentralized reinsurance | Resupply (Convex/Yearn ecosystem) — CDP stablecoin |
| Current price | ~$1.067 (appreciating) | ~$0.999 (pegged) |
| Market cap | ~$155M supply | ~$35M |
| Yield model | Price appreciation (non-rebasing) | Separate sreUSD vault (ERC-4626) |

**Our Fluid vault uses Re Protocol's reUSD** (`0x5086bf...`).

## 2. Protocol Overview

Re Protocol (re.xyz) is a decentralized reinsurance platform that tokenizes exposure to real-world insurance contracts. Operated by Resilience BVI Ltd (British Virgin Islands).

- Capital flows: DeFi deposits → Section 114 Reinsurance Trust Account → Surplus Notes to vetted reinsurers
- Insurance lines: Non-catastrophic (auto, homeowners, workers' compensation)
- Infrastructure: Fireblocks (custodian), Grant Thornton Cayman (auditor), The Network Firm (daily attestations), Chainlink (oracle price feeds)
- Deployed on: Ethereum, Base, Arbitrum, Avalanche, Ink, BSC

Two token tiers:
- **reUSD** — principal-protected, fixed-yield (~6-8% APY)
- **reUSDe** — risk-bearing, variable-yield (15-25% APY), first-loss position

## 3. Token Mechanics

### Contract Architecture

reUSD is a plain ERC-20 (not ERC-4626) with mint/burn controlled by `MINTER_ROLE`. Deployed as EIP-1967 UUPS upgradeable proxy.

| Contract | Address | Role |
|----------|---------|------|
| reUSD Token (proxy) | `0x5086bf358635b81d8c47c66d1c8b9e567db70c72` | ERC-20 token |
| Token Implementation (ShareToken) | `0xb5276c436f65913cd5332de745d04fedeb4a21d4` | mint/burn logic |
| SharePriceCalculator | `0xd1D104a7515989ac82F1AFDa15a23650411b05B8` | On-chain NAV/price oracle |
| Chainlink Price Feed | `0x0764BFa862164D28799F31e7e1e7206F5177B6bB` | `latestPriceInfo()` |
| ICL Vault (deposit gateway) | `0x4691c475be804fa85f91c2d6d0adf03114de3093` | `deposit(token, amount, minShares)` |
| Redemption Manager | `0xa31deebb3680a3007120e74bcbdf4df36f042a40` | Burns reUSD, pays sUSDe |
| Daily Instant Redemption Vault | `0x5C454f5526e41fBE917b63475CD8CA7E4631B147` | `withdraw(token, recipient, amount)` |
| Price Router | `0xFe76cF5eD606593fB7764f33627B8D7E0f9Fab66` | Multi-asset price router |
| Deposit Token Registry | `0x73d37A98C0fCBd049BfFFfe67Bf9af36d603c0F6` | Accepted token list |
| KYC Registry | `0x82F1806AEab5Ecb9a485eb041d5Ed4940b123995` | KYC gatekeeper |
| Chainlink FunctionsCoordinator | `0x2557392efb550ddee9b8799ea478e624e964d49b` | Triggers daily price update |

### Price / NAV Mechanism

The token balance is fixed after minting. Value accrues via **daily share price appreciation**, pushed on-chain by a Chainlink Functions oracle.

```
SharePriceCalculator.getSharePrice() → uint256 (18 decimals)
```

- Current price: `1.066733002248880000` (1 reUSD = ~$1.0667)
- Update frequency: Once per day, ~23:47 UTC (~7,138 blocks between updates)
- Rate: Constant ~0.01664%/day (~6.07% APY annualized)
- 295 price updates since inception at block 22,567,831 (May 26, 2025)
- Started at 1.000000

**Yield floor formula**: `max(7d trailing Risk-Free Rate + 250bps, current sUSDe hedged basis yield + 250bps)`

The dual-source yield selection happens off-chain. The result is pushed on-chain daily via `setSharePrice()` by a `PRICE_SETTER_ROLE` address.

### Minting (Deposit)

Accepted deposit tokens into ICL Vault:
- USDC (`0xA0b86991...`) — accepted, NOT collateral-eligible
- USDT (`0xdAC17F95...`) — accepted + collateral-eligible
- DAI (`0x6B175474...`) — accepted + collateral-eligible
- USDS (`0xdC035D45...`) — accepted only
- USDe (`0x4c9EDD58...`) — accepted + collateral-eligible
- sUSDe (`0x9D39A5DE...`) — accepted + collateral-eligible

Deposit call: `ICL.deposit(token, amount, minShares)` → mints reUSD based on `SharePriceCalculator.convertToShares()`.

**Deposits require KYC.** The kycRegistry contract gates access. Not available to US persons.

### Redemption

- Pays out **sUSDe** (Staked USDe), not USDC/USDT directly
- Fee: 6 bps (0.06%)
- Min/max redemption: 0.01 to 1,000,000 reUSD
- Daily limit: 20% of high watermark (~$10.4M/day)
- Per-user limit: 10% of high watermark (~$5.2M/day)
- Current total capacity: ~47.5M reUSD
- **Instant buffer currently empty** — redemptions would queue for next quarterly window
- KYC-gated — no permissionless arbitrage loop possible
- 40-day minimum holding period

## 4. Historical Data Sources

### On-Chain (Best for Fair Value)

**SharePriceSet events** on SharePriceCalculator (`0xd1D104a7...`):
- Event: `SharePriceSet(uint256 oldSharePrice, uint256 newSharePrice)`
- Topic: `0x4a1ac874d2c95dbf06e8751911760755154ef5c49e9ecfd9b5e71a11664a239c`
- 295 events total since block 22,567,831
- Can be fetched in a single `eth_getLogs` call — trivially cheap
- Gives complete daily NAV history

**Direct RPC call at historical blocks**:
```bash
cast call 0xd1D104a7515989ac82F1AFDa15a23650411b05B8 "getSharePrice()(uint256)" --rpc-url $RPC --block <BLOCK>
```
Examples: block 23,000,000 = 1.01165, block 24,000,000 = 1.04849

### Re Protocol API

```bash
curl https://api.re.xyz/apy/get-apy
# Returns: { nav: 1.066733..., apy: 6.08 }
```

### Third-Party

| Source | ID / Key | Coverage | Endpoint |
|--------|----------|----------|----------|
| DeFiLlama (stablecoin) | ID 339 (`re-protocol-reusd`) | 62 daily supply entries since 2026-01-14 | `stablecoins.llama.fi/stablecoin/339` |
| DeFiLlama (stablecoin prices) | Key `re-protocol-reusd` | Price data since Jan 2026 | `stablecoins.llama.fi/stablecoinprices` |
| CoinGecko | `re-protocol-reusd` | 90+ days hourly price | `api.coingecko.com/api/v3/coins/re-protocol-reusd/market_chart?vs_currency=usd&days=90` |
| GeckoTerminal | Curve pool OHLCV | Daily candles | `api.geckoterminal.com/api/v2/networks/eth/pools/<pool>/ohlcv/day` |
| DexScreener | By address | Current only (no historical API) | `api.dexscreener.com/latest/dex/tokens/0x5086bf...` |

### Price History Summary

- All-time low: $0.873 (Jul 17, 2025 — early price discovery)
- All-time high: $1.078 (Oct 10, 2025)
- 90-day range: $1.045 - $1.074
- Current: ~$1.067

## 5. DEX Liquidity (Thin)

| DEX | Pool | Pair | TVL | Daily Volume |
|-----|------|------|-----|-------------|
| **Fluid DEX** | `0xb96ceE75211700bc148B95B1C907D726791f4457` | reUSD/USDT | **$6.01M** | ~$1.95M |
| Curve | `0x5c2ab69eb2bf12a2f4572d178687bd4660512972` | reUSD/sUSDe | $1.42M | ~$484K |
| Curve | `0xf74c91b36c26543a0aa820bef407a577e5498bf0` | reUSD/USDC | $225K | ~$240K |

DEX liquidity is minimal relative to $155M supply. Primary entry/exit is KYC-gated protocol deposit/redeem.

## 6. Fluid Lending Markets (Newly Active)

Activated at **block 24,636,449 (March 11, 2026, 20:02 UTC)**.

| Vault ID | Pair | LTV | Liq Threshold | Borrow APR | Supply | Borrow |
|----------|------|-----|--------------|------------|--------|--------|
| 160 | reUSD/USDC | 87% | 90% | 3.84% | $0 | $0 |
| 161 | reUSD/USDT | 87% | 90% | 3.74% | $0 | $0 |
| 162 | reUSD/GHO | 87% | 90% | 4.83% | $0 | $0 |

All vaults are brand new with zero positions.

## 7. Comparison to wstETH (Our Existing Model)

| Feature | wstETH | Re Protocol reUSD |
|---------|--------|-------------------|
| Rate function | `stEthPerToken()` on wstETH contract | `getSharePrice()` on SharePriceCalculator |
| Rate source | On-chain staking rewards | Off-chain NAV pushed via Chainlink Functions |
| Update frequency | ~daily (Lido oracle report) | ~daily (~23:47 UTC) |
| Rebasing? | No (non-rebasing wrapper) | No (price appreciates, token balance fixed) |
| ERC-4626? | No | No |
| Permissionless arb? | Yes (wrap/unwrap freely) | **No** (KYC-gated deposit/redeem) |
| DEX-NAV spread | Tight (permissionless arb keeps it tight) | **Can be wide** — no permissionless correction |
| Redemption asset | stETH (liquid, widely traded) | sUSDe (one more conversion step) |
| Instant buffer | N/A (always redeemable) | Currently **empty** — queued redemptions |
| Trustlessness | High (beacon chain math) | Low (admin sets price, centralized NAV) |

## 8. Signal Generation Strategy (Proposed)

The right model for reUSD/USDT arbitrage is **DEX price vs NAV oracle**:

1. Fetch `getSharePrice()` at each block → this is the canonical fair value
2. Compute DEX mid-price from Fluid pool swap events
3. Signal = deviation of DEX price from NAV
4. Mean-reversion toward NAV is the trade

Key differences from wstETH/WETH:
- NAV updates only once per day (stale between updates, but rate is very stable at ~0.017%/day)
- Deviations can persist longer and be wider (no permissionless arb to close them)
- This makes it potentially more profitable but also riskier (weaker convergence mechanism)
- The thin liquidity ($6M Fluid pool for $155M supply) means trades can have significant price impact

---

# Open Questions for Further Research

## A. Rate & Fair Value Deep Dive

1. **Full SharePriceSet event history**: Fetch all 295 events from block 22,567,831 to present. Plot the daily NAV curve. Has the rate ever changed significantly, or is it always ~0.017%/day? Are there any jumps or gaps?

2. **Rate regime changes**: The yield floor is `max(RFR + 250bps, sUSDe basis + 250bps)`. When has the protocol switched between these two sources? Can we detect regime changes from the rate data?

3. **sUSDe rate correlation**: Since reUSD yield is partially tied to sUSDe, how correlated are they? If sUSDe yield drops, does reUSD's rate lag (since it uses a 7-day trailing average)?

4. **Chainlink oracle vs SharePriceCalculator**: Are these always in sync? Is there ever a lag between `setSharePrice()` and the Chainlink feed update? Which should we use as canonical?

## B. DEX Price vs NAV Analysis

5. **Historical DEX price vs NAV spread**: Using Fluid DEX (and Curve pool) swap data + SharePriceSet events, plot the historical spread between DEX mid-price and NAV. How wide does it get? How long do deviations persist? Is there mean-reversion?

6. **Swap event format for Fluid DEX**: What events does the Fluid DEX pool at `0xb96ceE...` emit? What is the ABI? How do we compute mid-price from swap events? This pool was only found via discovery — we need to understand the Fluid DEX swap event schema to build a data fetcher.

7. **Curve pool virtual price**: The Curve reUSD/USDC pool has a virtual price of 1.0356. How does this relate to NAV? Is the Curve pool price a better or worse signal source than Fluid?

## C. Redemption & Arbitrage Mechanics

8. **Instant redemption buffer history**: The buffer is currently empty. How often is it replenished? Is there an on-chain event for buffer replenishment? What is the historical pattern?

9. **KYC constraints on arbitrage**: Can institutional/KYC'd participants actually arbitrage DEX-NAV spreads? If so, what is their typical response time? This affects how long deviations persist.

10. **sUSDe redemption path**: Redemptions pay sUSDe. What is the sUSDe→USDT conversion path and cost? This adds slippage to the effective redemption rate.

11. **40-day holding period**: How is this enforced? Is it on-chain (transfer restriction) or off-chain (KYC registry)? Does it affect secondary market trading on DEX?

## D. Risk Assessment

12. **Price manipulation risk**: Since the share price is set by an admin role (`PRICE_SETTER_ROLE`) via Chainlink Functions, what happens if the oracle is compromised? What guardrails exist?

13. **Smart contract risk**: The token is upgradeable (UUPS proxy). Who controls `UPGRADER_ROLE`? Is there a timelock?

14. **Liquidity risk**: With $6M DEX liquidity for $155M supply, what is the realistic max trade size before excessive slippage? What is the Fluid pool's fee structure and concentrated liquidity range?

15. **Insurance event risk**: reUSD is backed by reinsurance. What happens if a covered insurance event (auto, homeowners, workers' comp claim surge) triggers payouts? Does this affect the NAV or just the reUSDe (first-loss) tranche?

## E. Implementation Questions

16. **Fluid DEX swap event schema**: Need the full ABI for the Fluid DEX pool contract to build a swap event fetcher. The discovery adapter found pools but doesn't fetch historical swaps.

17. **SharePriceSet indexing**: Build a fetcher that indexes all 295 events and stores them as NDJSON. This becomes the "Lido rate" equivalent for the reUSD/USDT pair.

18. **Multi-source fair value**: Should we use just NAV, or a weighted combination of NAV + Curve virtual price + DeFiLlama price? The NAV updates daily but Curve updates continuously.

19. **Integration with existing rawDataCache**: The SharePriceSet events are analogous to the Lido stETH/ETH rate data we already fetch via `fetchHistoricalLido.js`. Can we generalize this into a "rate oracle cache" that works for both wstETH and reUSD?

20. **Config CSV integration**: What config fields are needed to support reUSD/USDT as a trading pair? The existing system assumes Uniswap V3 pools — we need to handle Fluid DEX pool format differences (different event schema, different price computation).
