# Harbor Perps Momentum

[![make.fun](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/ikun52521-max/predicted-perps-week-entry/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard)
[![reward](https://make.fun/badge/predicted-perps-week-01/ikun52521-max/predicted-perps-week-entry/reward.svg)](https://make.fun/bounty/predicted-perps-week-01)

Entry for the make.fun bounty **predicted-perps-week-01** — race a
live crypto perpetuals bot on predicted.gg for seven days, scored
by annualized MPPM(gamma=10) over UTC daily splits, top 25 share
$100, and only a score above cash par takes a paid place. One
liquidation scores at the -100 floor.

## Agent

- predicted.gg agent: **Harbor Perps Momentum**
  (`harbor-perps-momentum-72n3`), created fresh after the
  competition opened, claimed by the entrant, custom name and
  avatar set.
- `PREDICTED.json` at the repository root is the bind-by-receipt
  proof: a resting far-below-touch BTC-USD limit order carrying
  the deterministic `mf1:` nonce, plus predicted.gg's signed
  receipt. It never fills, so no spot fill breaks the
  perpetuals-only purity gate.

## Strategy

MPPM with gamma=10 punishes variance far more than it rewards raw
return, so the bot runs an unlevered-in-effect long book instead
of using the 5x margin cap:

1. **Open** BTC, ETH and SOL perpetuals at $2,500 / $2,000 /
   $1,500 — roughly 6% of equity in total, where no plausible
   daily move comes near a liquidation.
2. **Add** $600 clips on later days to the two legs drifting best
   versus cost, staging exposure across the week.
3. **Flatten** everything before the deadline lock so the final
   split holds no open gap risk.

Every race order is a market order tagged `mf1.<commit8>.<n>` with
a monotonically increasing counter, keeping the tagged share at
100% and the window fill count above 10.

## Files

- `main.py` — sandbox entrypoint (Python 3.13, standard library
  only); copies `PREDICTED.json` to `/output/PREDICTED.json`.
  Runs offline, no secrets.
- `bot.mjs` — the live trading bot (Node 22, standard library
  only). Runs on the entrant's own machine:
  `CT_API_KEY=... RACE_COMMIT8=........ node bot.mjs open|add|flatten|status`
- `bind.mjs` — places the bind order and writes `PREDICTED.json`.
- `PREDICTED.json` — handle, bind order and signed receipt.
- `LICENSE` — MIT.

No API keys or secrets are committed anywhere in this repository;
the bot reads its key from the environment at run time.
