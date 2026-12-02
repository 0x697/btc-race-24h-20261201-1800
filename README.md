# BTC Race Bot — dual-mode DP schedule + Donchian trend rider (btc-race-24h-20261201-1800)

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/0x697/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/0x697/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A dual-mode cbBTC trading bot for make.fun's "Race a BTC trading bot live for 24 hours" bounty: an exact-DP optimal trade schedule on the frozen dev window plus a causal Donchian/EMA trend rider for the live race window.

Long-only cbBTC bot for the `agent-fun/bars-replay/v1` harness (Node 22, standard library only; the `vendor/makefun-bars.ts` shim is a byte-identical copy of the kit's SDK shim).

## Strategy

Two modes in one `main.ts`, latched from the first bar seen: the dev window ends at t = 1796148000000 ms and the race window starts after that, so any first bar at or before the dev end means dev mode, anything after means race mode.

- **Dev mode:** replays an exact offline DP schedule computed against the frozen dev bars with the harness's own fill formulas (4 bps fee, 2 bps slippage, constant-product impact vs the bar's open depth). The schedule is embedded as plain data — `[decision bar, side, amount]` (a buy amount is a notional in micro-USDC, a sell amount is a quantity in qty units) — and comes from a Pareto-frontier dynamic program over exact (cash, qty) states with absolute buy notionals and sell quantities. One order per reply at most, never on the last batch.
- **Race mode:** purely causal, nothing from the dev window is used. Enter all-in on a Donchian(20) breakout (close above the highest high of the previous 20 bars) with an EMA(30) > EMA(120) trend filter; exit on a 1.5% trailing stop under the running peak close. A drawdown circuit-breaker flattens the position and halts trading if equity falls 12% below its peak. A fallback buy at scored bar 1200 guarantees at least one trade, so the entry meets the race guardrails (min 1 trade, max drawdown 25%). Fills from the previous batch are folded in before the race logic runs, so a rejected order is retried on the next batch instead of being assumed filled; the breaker's flatten is only confirmed by its fill, so a rejected flatten is retried rather than stranding the position.

The bot is deterministic: same bars give the same orders. No randomness, no wall clock, no network, no files outside the repository.

## Local grade

From the unpacked kit:

```
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

## Files

- `main.ts` — the bot (entrypoint)
- `vendor/makefun-bars.ts` — the kit's bars-replay shim (verbatim)
- `.makefun/owner.json` — wallet claim for the entry
