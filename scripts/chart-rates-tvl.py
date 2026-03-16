#!/usr/bin/env python3
"""
3-panel chart for Fluid Vault 161 (reUSD/USDT):
  Panel 1: Vault TVL — reUSD collateral and USDT debt from Vault.LogOperate
  Panel 2: USDT lending pool supply rate and borrow rate
  Panel 3: USDT lending pool utilization rate

Reads:
  data/liquidity-log-operate.json   (Liquidity layer events — rates/utilization)
  data/vault-log-operate.json       (Vault 161 events — collateral/debt deltas)
Writes:
  charts/rates-tvl-utilization.png
"""

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import matplotlib.dates as mdates

ROOT = Path(__file__).resolve().parent.parent
DATA_FILE = ROOT / 'data' / 'liquidity-log-operate.json'
VAULT_DATA_FILE = ROOT / 'data' / 'vault-log-operate.json'
OUT_FILE  = ROOT / 'charts' / 'rates-tvl-utilization.png'

# ── Load data ──────────────────────────────────────────────────────────────
if not DATA_FILE.exists():
    print(f"ERROR: {DATA_FILE} not found. Run:\n  node scripts/fluid-onchain-rates.js --from 24636449 --json",
          file=sys.stderr)
    sys.exit(1)

with open(DATA_FILE) as f:
    events = json.load(f)

# ── Separate by token ─────────────────────────────────────────────────────
usdt_events  = [e for e in events if e['token'] == 'USDT']

# ── Panel 1 data: vault TVL from Vault.LogOperate ────────────────────────
# Vault.LogOperate gives per-operation colAmt_ and debtAmt_ (signed deltas).
# Accumulate to get total collateral (reUSD) and debt (USDT) over time.

# Build a block→timestamp map from Liquidity events (they share the same blocks)
block_to_ts = {}
for e in events:
    block_to_ts[e['block']] = e['lastUpdateTimestamp']

# Load NAV price history for USD conversion of reUSD collateral
NAV_FILE = ROOT / 'data' / 'share-price-events-with-timestamps.ndjson'
nav_timeline = []
if NAV_FILE.exists():
    with open(NAV_FILE) as f:
        for line in f:
            rec = json.loads(line)
            nav_timeline.append((rec['blockNumber'], float(rec['newSharePrice'])))
    nav_timeline.sort(key=lambda x: x[0])

def get_nav_at_block(block):
    """Return the most recent NAV at or before the given block."""
    best = 1.0  # fallback
    for bn, nav in nav_timeline:
        if bn <= block:
            best = nav
        else:
            break
    return best

reusd_supply_series = []
usdt_borrow_series = []

if VAULT_DATA_FILE.exists():
    with open(VAULT_DATA_FILE) as f:
        vault_events = json.load(f)
    vault_events.sort(key=lambda x: (x['block'], x.get('logIndex', 0)))

    cum_col = 0.0
    cum_debt = 0.0
    for ve in vault_events:
        cum_col += ve['colAmt'] / 1e18     # reUSD 18 decimals
        cum_debt += ve['debtAmt'] / 1e6     # USDT 6 decimals
        ts_val = ve.get('timestamp') or block_to_ts.get(ve['block'])
        if ts_val:
            ts = datetime.fromtimestamp(ts_val, tz=timezone.utc)
            nav = get_nav_at_block(ve['block'])
            reusd_supply_series.append((ts, cum_col * nav))  # USD value
            usdt_borrow_series.append((ts, cum_debt))
else:
    print(f"WARNING: {VAULT_DATA_FILE} not found. Panel 1 (TVL) will be empty.", file=sys.stderr)
    print(f"  Run: node scripts/fetch-vault-log-operate.js", file=sys.stderr)

# ── Panel 2 & 3 data: rates and utilization from USDT events ─────────────
rate_times  = []
borrow_rates = []
supply_rates = []
utilizations = []

for e in sorted(usdt_events, key=lambda x: x['block']):
    ts = datetime.fromtimestamp(e['lastUpdateTimestamp'], tz=timezone.utc)
    rate_times.append(ts)
    borrow_rates.append(e['borrowRatePercent'])
    supply_rates.append(e['supplyRatePercent'])
    utilizations.append(e['utilizationPercent'])

# ── Chart ─────────────────────────────────────────────────────────────────
fig, axes = plt.subplots(3, 1, figsize=(14, 11), sharex=True)
fig.suptitle('Fluid Vault 161  —  reUSD / USDT Lending Metrics\n(March 11–16, 2026)',
             fontsize=14, fontweight='bold', y=0.98)

# Colors
COL_REUSD = '#4A90D9'   # blue
COL_USDT  = '#E8A838'   # orange / gold
COL_BORROW = '#D94A4A'  # red
COL_SUPPLY = '#4AD97A'  # green
COL_UTIL   = '#9B59B6'  # purple

# ── Panel 1: TVL ──────────────────────────────────────────────────────────
ax1 = axes[0]
if reusd_supply_series:
    ts1, vals1 = zip(*reusd_supply_series)
    # Convert to millions for readability
    vals1_m = [v / 1e6 for v in vals1]
    ax1.step(ts1, vals1_m, where='post', color=COL_REUSD, linewidth=1.5, label='reUSD supplied (USD value)')
    ax1.fill_between(ts1, vals1_m, step='post', alpha=0.15, color=COL_REUSD)

if usdt_borrow_series:
    ts2, vals2 = zip(*usdt_borrow_series)
    vals2_m = [v / 1e6 for v in vals2]
    ax1.step(ts2, vals2_m, where='post', color=COL_USDT, linewidth=1.5, label='USDT borrowed (debt)')
    ax1.fill_between(ts2, vals2_m, step='post', alpha=0.15, color=COL_USDT)

ax1.set_ylabel('Amount (millions)', fontsize=11)
ax1.set_title('Vault 161 TVL', fontsize=12)
ax1.legend(loc='upper left', fontsize=9)
ax1.grid(True, alpha=0.3)
ax1.yaxis.set_major_formatter(plt.FuncFormatter(lambda x, _: f'{x:.1f}M'))

# ── Panel 2: Rates ───────────────────────────────────────────────────────
ax2 = axes[1]
ax2.step(rate_times, borrow_rates, where='post', color=COL_BORROW, linewidth=1.5, label='Borrow rate')
ax2.step(rate_times, supply_rates, where='post', color=COL_SUPPLY, linewidth=1.5, label='Supply rate')
ax2.set_ylabel('Rate (%)', fontsize=11)
ax2.set_title('USDT Lending Pool Rates', fontsize=12)
ax2.legend(loc='upper left', fontsize=9)
ax2.grid(True, alpha=0.3)

# ── Panel 3: Utilization ─────────────────────────────────────────────────
ax3 = axes[2]
ax3.step(rate_times, utilizations, where='post', color=COL_UTIL, linewidth=1.5, label='Utilization')
ax3.fill_between(rate_times, utilizations, step='post', alpha=0.15, color=COL_UTIL)
ax3.set_ylabel('Utilization (%)', fontsize=11)
ax3.set_title('USDT Lending Pool Utilization', fontsize=12)
ax3.set_ylim(0, 105)
ax3.legend(loc='upper left', fontsize=9)
ax3.grid(True, alpha=0.3)

# ── Date formatting ──────────────────────────────────────────────────────
ax3.xaxis.set_major_formatter(mdates.DateFormatter('%b %d\n%H:%M', tz=timezone.utc))
ax3.xaxis.set_major_locator(mdates.HourLocator(interval=12))
fig.autofmt_xdate(rotation=0, ha='center')

plt.tight_layout(rect=[0, 0, 1, 0.95])

# ── Save ──────────────────────────────────────────────────────────────────
OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
fig.savefig(OUT_FILE, dpi=150, bbox_inches='tight')
print(f"Chart saved to {OUT_FILE}")
plt.close(fig)
