#!/usr/bin/env python3
"""
4-panel chart for Fluid Vault 161 (reUSD/USDT):
  Panel 1: Vault TVL — reUSD collateral and USDT debt from Vault.LogOperate
  Panel 2: reUSD yield vs USDT borrow rate (+ spread)
  Panel 3: USDT lending pool supply rate and borrow rate
  Panel 4: USDT lending pool utilization rate

Reads:
  data/liquidity-log-operate.json   (Liquidity layer events — rates/utilization)
  data/vault-log-operate.json       (Vault 161 events — collateral/debt deltas)
  data/share-price-events-with-timestamps.ndjson  (NAV history for yield calc)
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
NAV_FILE = ROOT / 'data' / 'share-price-events-with-timestamps.ndjson'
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

# ── Load NAV price history ────────────────────────────────────────────────
nav_timeline = []
if NAV_FILE.exists():
    with open(NAV_FILE) as f:
        for line in f:
            rec = json.loads(line)
            nav_timeline.append({
                'blockNumber': rec['blockNumber'],
                'timestamp': rec['timestamp'],
                'newSharePrice': float(rec['newSharePrice']),
                'oldSharePrice': float(rec.get('oldSharePrice', rec['newSharePrice'])),
            })
    nav_timeline.sort(key=lambda x: x['blockNumber'])

def get_nav_at_block(block):
    """Return the most recent NAV at or before the given block."""
    best = 1.0
    for n in nav_timeline:
        if n['blockNumber'] <= block:
            best = n['newSharePrice']
        else:
            break
    return best

# ── Panel 1 data: vault TVL from Vault.LogOperate ────────────────────────
block_to_ts = {}
for e in events:
    block_to_ts[e['block']] = e['lastUpdateTimestamp']

reusd_supply_series = []
usdt_borrow_series = []

if VAULT_DATA_FILE.exists():
    with open(VAULT_DATA_FILE) as f:
        vault_events = json.load(f)
    vault_events.sort(key=lambda x: (x['block'], x.get('logIndex', 0)))

    cum_col = 0.0
    cum_debt = 0.0
    for ve in vault_events:
        cum_col += ve['colAmt'] / 1e18
        cum_debt += ve['debtAmt'] / 1e6
        ts_val = ve.get('timestamp') or block_to_ts.get(ve['block'])
        if ts_val:
            ts = datetime.fromtimestamp(ts_val, tz=timezone.utc)
            nav = get_nav_at_block(ve['block'])
            reusd_supply_series.append((ts, cum_col * nav))
            usdt_borrow_series.append((ts, cum_debt))
else:
    print(f"WARNING: {VAULT_DATA_FILE} not found. Panel 1 (TVL) will be empty.", file=sys.stderr)

# ── reUSD daily yield (APY) from consecutive SharePriceSet events ─────────
reusd_yield_times = []
reusd_yield_values = []

if len(nav_timeline) > 1:
    for i in range(1, len(nav_timeline)):
        cur = nav_timeline[i]
        prev = nav_timeline[i - 1]
        ts = datetime.fromtimestamp(cur['timestamp'], tz=timezone.utc)

        dt_seconds = cur['timestamp'] - prev['timestamp']
        if dt_seconds > 0 and prev['newSharePrice'] > 0:
            daily_growth = cur['newSharePrice'] / prev['newSharePrice']
            apy = (daily_growth ** (365.25 * 86400 / dt_seconds) - 1) * 100
            reusd_yield_times.append(ts)
            reusd_yield_values.append(apy)

# ── USDT rates and utilization ─────────────────────────────────────────────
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

# ── DEX-NAV spread from swap data (fee-adjusted to estimate true mid) ─────
DEX_SPREAD_FILE = ROOT / 'data' / 'dex-nav-spread.ndjson'
DEX_FEE_BPS = 2  # 0.02% pool fee; each side bears half
dex_spread_times = []
dex_spread_values = []

if DEX_SPREAD_FILE.exists():
    with open(DEX_SPREAD_FILE) as f:
        for line in f:
            rec = json.loads(line)
            if rec.get('date'):
                raw_bps = rec['spreadBps']
                # Adjust execution price toward mid by removing fee impact:
                # swap0to1 (sell reUSD): exec price is lower → add fee
                # swap1to0 (buy reUSD): exec price is higher → subtract fee
                if rec.get('swap0to1'):
                    adjusted = raw_bps + DEX_FEE_BPS
                else:
                    adjusted = raw_bps - DEX_FEE_BPS
                dex_spread_times.append(datetime.fromisoformat(rec['date'].replace('Z', '+00:00')))
                dex_spread_values.append(adjusted)

# ── Determine date range for title ────────────────────────────────────────
vault_activation = datetime(2026, 3, 11, tzinfo=timezone.utc)
chart_times = rate_times or reusd_yield_times
if chart_times:
    t_max = max(chart_times)
    date_range_str = f"{vault_activation.strftime('%b %d')}–{t_max.strftime('%b %d, %Y')}"
else:
    date_range_str = ""

# ── Chart (3 panels) ─────────────────────────────────────────────────────
fig, axes = plt.subplots(3, 1, figsize=(14, 11), sharex=True)
fig.suptitle(f'Fluid Vault 161  —  reUSD / USDT Lending Metrics\n({date_range_str})',
             fontsize=14, fontweight='bold', y=0.98)

# Colors
COL_REUSD  = '#4A90D9'   # blue
COL_USDT   = '#E8A838'   # orange / gold
COL_BORROW = '#D94A4A'   # red
COL_SUPPLY = '#4AD97A'   # green
COL_UTIL   = '#9B59B6'   # purple
COL_YIELD  = '#2ECC71'   # emerald green
COL_SPREAD = '#3498DB'   # bright blue

# ── Panel 1: TVL ──────────────────────────────────────────────────────────
ax1 = axes[0]
if reusd_supply_series:
    ts1, vals1 = zip(*reusd_supply_series)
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

# ── Panel 2: Rates + DEX-NAV deviation (dual y-axis) ─────────────────────
ax2 = axes[1]
ax2_dex = ax2.twinx()

# Left axis: reUSD yield, USDT borrow, USDT supply
if reusd_yield_times:
    ax2.step(reusd_yield_times, reusd_yield_values, where='post',
             color=COL_YIELD, linewidth=1.5, label='reUSD yield (daily APY)')
ax2.step(rate_times, borrow_rates, where='post',
         color=COL_BORROW, linewidth=1.5, label='USDT borrow rate')
ax2.step(rate_times, supply_rates, where='post',
         color=COL_SUPPLY, linewidth=1, alpha=0.7, label='USDT supply rate')

# Right axis: DEX-NAV spread in bps
if dex_spread_times:
    ax2_dex.scatter(dex_spread_times, dex_spread_values,
                    s=3, alpha=0.3, color=COL_SPREAD, label='DEX−NAV spread (bps)', zorder=1)
    ax2_dex.axhline(y=0, color='gray', linewidth=0.5, linestyle=':')
    ax2_dex.set_ylabel('DEX−NAV (bps)', fontsize=10, color=COL_SPREAD)
    ax2_dex.tick_params(axis='y', labelcolor=COL_SPREAD)

# Set left y-axis to tightly fit the rate data
all_rate_vals = list(borrow_rates) + list(supply_rates)
if reusd_yield_times:
    all_rate_vals += reusd_yield_values
if all_rate_vals:
    y_min = max(0, min(all_rate_vals) - 0.5)
    y_max = max(all_rate_vals) + 0.5
    ax2.set_ylim(y_min, y_max)

ax2.set_ylabel('Rate (%)', fontsize=11)
ax2.set_title('Rates & DEX−NAV Deviation', fontsize=12)
lines1, labels1 = ax2.get_legend_handles_labels()
lines2, labels2 = ax2_dex.get_legend_handles_labels()
ax2.legend(lines1 + lines2, labels1 + labels2, loc='upper left', fontsize=9)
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

# ── Date formatting & x-axis limits ──────────────────────────────────────
vault_start = datetime(2026, 3, 11, tzinfo=timezone.utc)
if rate_times:
    x_max = max(rate_times)
else:
    x_max = datetime.now(timezone.utc)
for ax in axes:
    ax.set_xlim(vault_start, x_max)

ax3.xaxis.set_major_formatter(mdates.DateFormatter('%b %d\n%H:%M', tz=timezone.utc))
ax3.xaxis.set_major_locator(mdates.DayLocator(interval=1))
fig.autofmt_xdate(rotation=0, ha='center')

plt.tight_layout(rect=[0, 0, 1, 0.95])

# ── Save ──────────────────────────────────────────────────────────────────
OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
fig.savefig(OUT_FILE, dpi=150, bbox_inches='tight')
print(f"Chart saved to {OUT_FILE}")
plt.close(fig)
